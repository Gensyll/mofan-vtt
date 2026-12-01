/**
 * Pack / unpack system compendia via the Foundry CLI API.
 * Usage: node tools/packs.mjs pack|unpack
 */
import { compilePack, extractPack } from '@foundryvtt/foundryvtt-cli';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackFreshness, formatReport } from './check-pack-freshness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKS = ['disciplines', 'features', 'species'];

function packDirs(name) {
  return {
    source: path.join(ROOT, 'packs', name, '_source'),
    compiled: path.join(ROOT, 'packs', name),
  };
}

async function packAll() {
  // `compilePack` reconciles: it deletes every record absent from `_source/` and
  // rewrites every record present. Refuse before touching a pack if that would
  // lose work — unless the operator has explicitly accepted that category of loss.
  const freshness = await checkPackFreshness();
  if (!freshness.ok) {
    const blocked = freshness.packs.some(
      (p) => (p.deleted.length && !ACCEPT_DELETIONS) || (p.drifted.length && !ACCEPT_DRIFT),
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

  for (const name of PACKS) {
    const { source, compiled } = packDirs(name);
    await mkdir(source, { recursive: true });
    console.log(`Packing ${name}…`);
    await compilePack(source, compiled, { log: true });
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
  console.error('  pack --verbose                show the differing field values in the report');
  process.exit(1);
}
