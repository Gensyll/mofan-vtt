/**
 * Pack / unpack system compendia via the Foundry CLI API.
 * Usage: node tools/packs.mjs pack|unpack
 */
import { compilePack, extractPack } from '@foundryvtt/foundryvtt-cli';
import { mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackFreshness, formatReport } from './check-pack-freshness.mjs';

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
  if (REBUILD) {
    for (const p of freshness.packs) {
      if (p.status !== 'unreadable') continue;
      const { dest, moved } = await archiveCompiled(p.name);
      console.log(`Archived ${moved} compiled file(s) from ${p.name} → ${path.relative(ROOT, dest)}`);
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

if (command === 'pack') await packAll();
else if (command === 'unpack') await unpackAll();
else {
  console.error('Usage: node tools/packs.mjs pack [options] | unpack');
  console.error('');
  console.error('  pack                          pack _source into the compiled packs');
  console.error('  unpack                        write the compiled packs back into _source');
  console.error('');
  console.error('  pack --accept-drift           pack even though record contents differ');
  console.error('  pack --accept-deletions       pack even though compiled-only records would be dropped');
  console.error('  pack --rebuild                move an unopenable compiled pack to .pack-backups/ and rebuild');
  console.error('  pack --verbose                show the differing field values in the report');
  process.exit(1);
}
