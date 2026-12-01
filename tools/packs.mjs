/**
 * Pack / unpack system compendia via the Foundry CLI API.
 * Usage: node tools/packs.mjs pack|unpack
 */
import { compilePack, extractPack } from '@foundryvtt/foundryvtt-cli';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackFreshness, formatReport, probeCompiledPack } from './check-pack-freshness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = ['disciplines', 'features', 'species'];
const BACKUP_ROOT = path.join(ROOT, '.pack-backups');

function packDirs(name) {
  return {
    source: path.join(ROOT, 'packs', name, '_source'),
    compiled: path.join(ROOT, 'packs', name),
  };
}

/** True when a pack could not be opened because another process holds its lock. */
function isLockError(err) {
  const chain = [err, err?.cause];
  if (chain.some((e) => e?.code === 'LEVEL_LOCKED')) return true;
  return /lock .*: resource temporarily unavailable|resource temporarily unavailable/i.test(
    err?.message ?? '',
  );
}

/**
 * Move a pack's compiled LevelDB out of the way, keeping `_source/`.
 *
 * `compilePack` opens the existing database rather than replacing it, so a database
 * that cannot be opened (missing table, interrupted compaction) fails with
 * LEVEL_CORRUPTION and has to be moved aside before it can be rebuilt.
 *
 * Moved, not deleted: an unreadable pack is usually genuine damage, but it can also
 * be a snapshot taken while Foundry was writing. Archiving keeps that case
 * recoverable instead of irreversible.
 */
async function archiveCompiled(name) {
  const { compiled } = packDirs(name);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_ROOT, `${name}-${stamp}`);
  await mkdir(dest, { recursive: true });

  let moved = 0;
  for (const entry of await readdir(compiled)) {
    if (entry === '_source') continue;
    await rename(path.join(compiled, entry), path.join(dest, entry));
    moved++;
  }
  return { dest, moved };
}

/** Delete a pack's compiled artifacts, keeping `_source/`. */
async function clearCompiled(name) {
  const { compiled } = packDirs(name);
  for (const entry of await readdir(compiled)) {
    if (entry === '_source') continue;
    await rm(path.join(compiled, entry), { recursive: true, force: true });
  }
}

/** Every archived compiled pack under .pack-backups/, newest first. */
async function listBackups() {
  let entries;
  try {
    entries = await readdir(BACKUP_ROOT, { withFileTypes: true });
  } catch {
    return [];
  }

  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = PACKS.find((p) => entry.name.startsWith(`${p}-`));
    if (!name) continue;
    found.push({ name, stamp: entry.name.slice(name.length + 1), entry: entry.name });
  }
  return found.sort((a, b) => b.stamp.localeCompare(a.stamp));
}

async function listBackupsCommand() {
  const all = await listBackups();
  if (!all.length) {
    console.log('No archived compiled packs.');
    return;
  }
  console.log('Archived compiled packs (newest first):');
  for (const b of all) console.log(`  ${b.name.padEnd(12)} ${b.stamp}`);
  console.log('');
  console.log('Restore one with: node tools/packs.mjs restore <pack> [--from <stamp>]');
}

/**
 * Put an archived compiled pack back in place of the current one.
 * Used to undo a `--rebuild` that was run on a pack which was not actually
 * damaged — for example a snapshot taken while Foundry was writing.
 */
async function restorePack(name, { from = null } = {}) {
  if (!name) {
    console.error(`restore: name a pack — one of: ${PACKS.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  if (!PACKS.includes(name)) {
    console.error(`restore: unknown pack "${name}" — one of: ${PACKS.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const candidates = (await listBackups()).filter((b) => b.name === name);
  if (!candidates.length) {
    console.error(`restore: nothing archived for ${name}.`);
    process.exitCode = 1;
    return;
  }

  const pick = from ? candidates.find((b) => b.stamp === from) : candidates[0];
  if (!pick) {
    console.error(`restore: no archive "${from}" for ${name}. Available:`);
    for (const b of candidates) console.error(`  ${b.stamp}`);
    process.exitCode = 1;
    return;
  }

  const archiveDir = path.join(BACKUP_ROOT, pick.entry);
  const { compiled } = packDirs(name);

  // Vet the archive before disturbing anything: a damaged archive is not worth
  // restoring, and moving files out of it would destroy the evidence.
  const probe = await probeCompiledPack(archiveDir, `${name}-archive`);
  if (!probe.ok) {
    console.error(`restore: the archived copy of ${name} cannot be opened — ${probe.error}`);
    console.error('  It was already damaged when archived; the live pack is untouched.');
    process.exitCode = 1;
    return;
  }

  // The pack being replaced is derived from _source, so nothing is lost that
  // `npm run pack` could not rebuild.
  await clearCompiled(name);

  let moved = 0;
  for (const entry of await readdir(archiveDir)) {
    if (entry === '_source') continue; // archives hold compiled data only
    await rename(path.join(archiveDir, entry), path.join(compiled, entry));
    moved++;
  }
  await rm(archiveDir, { recursive: true, force: true });

  console.log(
    `Restored ${name} from .pack-backups/${pick.entry} — ${moved} file(s), ${probe.count} record(s)`,
  );
  console.log('  Run `npm run unpack` to write what it holds back into _source.');
}

async function packAll() {
  // `compilePack` reconciles: it deletes every record absent from `_source/` and
  // rewrites every record present. Refuse before touching a pack if that would
  // lose work — unless the operator has explicitly accepted that category of loss.
  const freshness = await checkPackFreshness();
  if (!freshness.ok) {
    const blocked = freshness.packs.some(
      (p) => (p.deleted.length && !ACCEPT_DELETIONS)
        || (p.drifted.length && !ACCEPT_DRIFT)
        || (p.status === 'unreadable' && !REBUILD),
    );
    if (blocked) {
      console.error(formatReport(freshness, {
        verbose: VERBOSE,
        accepted: { drift: ACCEPT_DRIFT, deletions: ACCEPT_DELETIONS },
      }));
      process.exitCode = 1;
      return;
    }
    console.warn(formatReport(freshness, { override: true, verbose: VERBOSE }));
  }

  // An unreadable pack cannot be reconciled — it has to be moved aside and rebuilt.
  const archived = [];
  if (REBUILD) {
    for (const p of freshness.packs) {
      if (p.status !== 'unreadable') continue;
      const { dest, moved } = await archiveCompiled(p.name);
      archived.push(p.name);
      console.log(`Archived ${moved} compiled file(s) from ${p.name} → ${path.relative(ROOT, dest)}`);
      console.log(`  undo with: node tools/packs.mjs restore ${p.name}`);
    }
  }

  for (const name of PACKS) {
    const { source, compiled } = packDirs(name);
    await mkdir(source, { recursive: true });
    console.log(`Packing ${name}…`);
    try {
      await compilePack(source, compiled, { log: true });
    } catch (err) {
      if (isLockError(err)) {
        console.error(
          `\n✖ ${name} is open in another process — close Foundry (or release the pack lock), then re-run.`,
        );
        process.exitCode = 1;
        return;
      }
      throw err;
    }
  }

  if (archived.length) {
    const where = path.relative(ROOT, BACKUP_ROOT);
    console.log(`\nOld compiled cop${archived.length > 1 ? 'ies' : 'y'} kept in ${where}/ —`);
    console.log('delete it once you are satisfied with the rebuild.');
  }
}

async function unpackAll() {
  for (const name of PACKS) {
    const { source, compiled } = packDirs(name);
    await mkdir(source, { recursive: true });
    console.log(`Unpacking ${name}…`);
    await extractPack(compiled, source, { log: true, omitVolatile: true });
  }
}

const args = process.argv.slice(2);
const command = args[0];
const ACCEPT_DRIFT = args.includes('--accept-drift');
const ACCEPT_DELETIONS = args.includes('--accept-deletions');
const REBUILD = args.includes('--rebuild');
const VERBOSE = args.includes('--verbose');
const LIST = args.includes('--list');
const FROM = (() => {
  const i = args.indexOf('--from');
  return i === -1 ? null : (args[i + 1] ?? null);
})();

// Positional arguments, skipping flags and the value that follows --from.
const positional = [];
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--from') { i++; continue; }
  if (args[i].startsWith('--')) continue;
  positional.push(args[i]);
}

if (command === 'pack') await packAll();
else if (command === 'unpack') await unpackAll();
else if (command === 'restore') {
  if (LIST) await listBackupsCommand();
  else await restorePack(positional[0], { from: FROM });
} else {
  console.error('Usage: node tools/packs.mjs pack [options] | unpack | restore <pack> [--from <stamp>] | restore --list');
  console.error('');
  console.error('  pack                          pack _source into the compiled packs');
  console.error('  unpack                        write the compiled packs back into _source');
  console.error('  restore --list                list archived compiled packs, newest first');
  console.error('  restore <pack>                put the newest archived copy of <pack> back');
  console.error('  restore <pack> --from <stamp> put a specific archived copy back');
  console.error('');
  console.error('  pack --accept-drift           pack even though record contents differ');
  console.error('  pack --accept-deletions       pack even though compiled-only records would be dropped');
  console.error('  pack --rebuild                move an unopenable compiled pack to .pack-backups/ and rebuild');
  console.error('  pack --verbose                show the differing field values in the report');
  process.exit(1);
}
