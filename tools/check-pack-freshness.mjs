#!/usr/bin/env node
/**
 * check-pack-freshness.mjs — refuse to pack a stale `_source`.
 *
 * `compilePack` treats `_source/` as the *complete desired state* of a pack:
 * `compileClassicLevel` deletes every key in the target database that is not
 * present in the source files. Packing is a reconciliation, not an append.
 *
 * So if `_source/` is stale — the usual cause being a Foundry authoring session
 * that was never unpacked before committing — `npm run pack` silently destroys
 * every record that exists only in the compiled pack.
 *
 * This guard compares the two before packing and refuses when work would be lost.
 *
 * The compiled database is never opened in place: it is copied to a temporary
 * directory first, because opening a LevelDB rotates its MANIFEST and appends WAL
 * files. Checking must not mutate what it is checking.
 *
 * Usage:
 *   node tools/check-pack-freshness.mjs                check the repo's packs
 *   node tools/check-pack-freshness.mjs --root <dir>   check a different tree
 *
 * Exit codes: 0 fresh (safe to pack), 1 stale (packing would delete records), 2 error.
 */

import { readFileSync, readdirSync, existsSync, cpSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPack } from '@foundryvtt/foundryvtt-cli';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PACKS = ['disciplines', 'features', 'species'];

/** Read `<dir>/*.json` into a Map of storage key -> display name. */
function readKeys(dir) {
  const keys = new Map();
  if (!existsSync(dir)) return keys;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    let doc;
    try {
      doc = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue; // unparseable source is a different problem; don't fail the guard
    }
    const key = typeof doc._key === 'string' && doc._key
      ? doc._key
      : (doc._id ? `!items!${doc._id}` : null);
    if (key) keys.set(key, doc.name ?? '(unnamed)');
  }
  return keys;
}

/**
 * Keys currently stored in a compiled LevelDB pack, read from a throwaway copy.
 * Returns null when the pack has no database yet (nothing to lose).
 */
async function readCompiledKeys(packDir, name) {
  if (!existsSync(path.join(packDir, 'CURRENT'))) return null;

  const work = mkdtempSync(path.join(tmpdir(), `mofan-packcheck-${name}-`));
  try {
    const copy = path.join(work, 'pack');
    const out = path.join(work, 'out');
    cpSync(packDir, copy, { recursive: true });
    mkdirSync(out, { recursive: true });
    await extractPack(copy, out, { log: false, omitVolatile: true });
    return readKeys(out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Compare `_source/` against the compiled pack for every pack.
 * @returns {Promise<{ok: boolean, packs: Array<object>}>}
 */
export async function checkPackFreshness({ root = ROOT, packs = DEFAULT_PACKS } = {}) {
  const results = [];

  for (const name of packs) {
    const packDir = path.join(root, 'packs', name);
    const sourceDir = path.join(packDir, '_source');

    if (!existsSync(sourceDir)) {
      results.push({ name, status: 'no-source', atRisk: [] });
      continue;
    }

    const sourceKeys = readKeys(sourceDir);
    const compiledKeys = await readCompiledKeys(packDir, name);

    if (!compiledKeys) {
      results.push({ name, status: 'no-database', sourceCount: sourceKeys.size, atRisk: [] });
      continue;
    }

    // Records present in the compiled pack but absent from _source: packing
    // would delete these.
    const atRisk = [...compiledKeys]
      .filter(([key]) => !sourceKeys.has(key))
      .map(([key, label]) => ({ key, label }));

    // Records in _source with no counterpart in the pack: these are additions,
    // which packing handles correctly. Informational only.
    const pending = [...sourceKeys].filter(([key]) => !compiledKeys.has(key)).length;

    results.push({
      name,
      status: atRisk.length ? 'stale' : 'fresh',
      sourceCount: sourceKeys.size,
      packCount: compiledKeys.size,
      pending,
      atRisk,
    });
  }

  return { ok: results.every((r) => r.atRisk.length === 0), packs: results };
}

/** Human-readable report for a failed check. */
export function formatReport(report) {
  const lines = ['✖ pack freshness check failed — refusing to pack', ''];
  let any = false;

  for (const p of report.packs) {
    if (!p.atRisk.length) continue;
    any = true;
    lines.push(`  ${p.name}/`);
    lines.push(`    _source has ${p.sourceCount} record(s); the compiled pack has ${p.packCount}`);
    lines.push(`    packing would DELETE ${p.atRisk.length} record(s):`);
    for (const r of p.atRisk) lines.push(`      ${r.key}  "${r.label}"`);
    lines.push('');
  }

  if (!any) lines.push('  (no packs reported a risk)');

  lines.push('  Run `npm run unpack` first, then pack.');
  return lines.join('\n');
}

/** One-line summary for a passing check. */
export function formatSummary(report) {
  const parts = report.packs.map((p) => {
    if (p.status === 'no-database') return `${p.name} (new, ${p.sourceCount} to add)`;
    return `${p.name} (${p.packCount} record(s)${p.pending ? `, ${p.pending} pending` : ''})`;
  });
  return `✔ pack freshness OK — ${parts.join(', ')}`;
}

/* CLI entry point */
if (import.meta.url === `file://${process.argv[1]}`) {
  const rootFlag = process.argv.indexOf('--root');
  const root = rootFlag === -1 ? ROOT : path.resolve(process.argv[rootFlag + 1] ?? '');

  try {
    const report = await checkPackFreshness({ root });
    if (report.ok) {
      console.log(formatSummary(report));
      process.exitCode = 0;
    } else {
      console.log(formatReport(report));
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`check-pack-freshness: ${err.message}`);
    process.exitCode = 2;
  }
}
