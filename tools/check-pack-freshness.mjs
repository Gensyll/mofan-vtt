#!/usr/bin/env node
/**
 * check-pack-freshness.mjs — refuse to pack a stale `_source`.
 *
 * `compilePack` treats `_source/` as the *complete desired state* of a pack:
 * `compileClassicLevel` deletes every key in the target database that is not
 * present in the source files, and rewrites every key that is. Packing is a
 * reconciliation, not an append.
 *
 * So a stale `_source/` loses work in two distinct ways:
 *
 *   DELETION  a record exists in the compiled pack but not in `_source`, so
 *             packing removes it outright
 *   DRIFT     a record exists in both, but the content differs, so packing
 *             overwrites the compiled copy with the `_source` one
 *
 * The usual cause of both is a Foundry authoring session that was never unpacked
 * before committing. This guard detects both, names the fields that differ, and
 * refuses to pack unless the operator explicitly accepts the loss.
 *
 * Drift is found by hashing each document with volatile bookkeeping removed, then
 * diffing structurally to report which fields differ.
 *
 * The compiled database is never opened in place: it is copied to a temporary
 * directory first, because opening a LevelDB rotates its MANIFEST and appends WAL
 * files. Checking must not mutate what it is checking.
 *
 * Usage:
 *   node tools/check-pack-freshness.mjs                check the repo's packs
 *   node tools/check-pack-freshness.mjs --verbose      show field values side by side
 *   node tools/check-pack-freshness.mjs --root <dir>   check a different tree
 *
 * Exit codes: 0 fresh (safe to pack), 1 work would be lost, 2 error.
 */

import { readFileSync, readdirSync, existsSync, cpSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPack } from '@foundryvtt/foundryvtt-cli';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PACKS = ['disciplines', 'features', 'species'];

/**
 * Fields excluded from comparison. `_stats` is rewritten on every import/export
 * (createdTime, modifiedTime, lastModifiedBy, systemVersion, coreVersion …) and
 * `_key` is the storage key, already used for matching. Neither is content.
 */
const VOLATILE_FIELDS = ['_stats', '_key'];

/** Stop reporting after this many differing fields per record. */
const MAX_FIELDS = 25;

/** Value preview lengths. Verbose is bounded too — never dump unbounded HTML. */
const PREVIEW_DEFAULT = 48;
const PREVIEW_VERBOSE = 400;

/* -------------------------------------------- */
/*  Comparison                                  */
/* -------------------------------------------- */

/** Deterministic JSON: sorted keys at every level, so key order never matters. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Content hash of a document, ignoring volatile bookkeeping. */
function hashDoc(doc) {
  const clone = structuredClone(doc);
  for (const field of VOLATILE_FIELDS) delete clone[field];
  return createHash('sha256').update(canonical(clone)).digest('hex').slice(0, 16);
}

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Collect the leaf paths where two documents differ.
 * Bounded by MAX_FIELDS so a wholesale rewrite cannot flood the terminal.
 */
function deepDiff(a, b, prefix, out) {
  if (out.length >= MAX_FIELDS) return;

  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb) {
    out.push({ path: prefix || '(root)', source: a, pack: b });
    return;
  }

  if (ta === 'object') {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const key of keys) {
      if (prefix === '' && VOLATILE_FIELDS.includes(key)) continue;
      deepDiff(a[key], b[key], prefix ? `${prefix}.${key}` : key, out);
      if (out.length >= MAX_FIELDS) return;
    }
    return;
  }

  if (ta === 'array') {
    if (a.length !== b.length) {
      out.push({ path: `${prefix}.length`, source: a.length, pack: b.length });
      return;
    }
    for (let i = 0; i < a.length; i++) {
      deepDiff(a[i], b[i], `${prefix}[${i}]`, out);
      if (out.length >= MAX_FIELDS) return;
    }
    return;
  }

  if (a !== b) out.push({ path: prefix || '(root)', source: a, pack: b });
}

/** Single-line, length-capped rendering of a value. */
function renderValue(value, max) {
  if (value === undefined) return '(absent)';
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  const oneLine = text.replace(/\s+/g, ' ');
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max)}… (${text.length} chars)`;
}

/* -------------------------------------------- */
/*  Reading packs                               */
/* -------------------------------------------- */

/**
 * Read `<dir>/*.json` into a Map of storage key -> { name, hash, doc, file }.
 * Folders are included: `compilePack` reconciles those too.
 */
function readDocs(dir) {
  const docs = new Map();
  if (!existsSync(dir)) return docs;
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
    if (key) docs.set(key, { name: doc.name ?? '(unnamed)', hash: hashDoc(doc), doc, file });
  }
  return docs;
}

/**
 * Documents currently stored in a compiled LevelDB pack, read from a throwaway copy.
 * Returns null when the pack has no database yet (nothing to lose).
 */
async function readCompiledDocs(packDir, name) {
  if (!existsSync(path.join(packDir, 'CURRENT'))) return null;

  const work = mkdtempSync(path.join(tmpdir(), `mofan-packcheck-${name}-`));
  try {
    const copy = path.join(work, 'pack');
    const out = path.join(work, 'out');
    cpSync(packDir, copy, { recursive: true });
    mkdirSync(out, { recursive: true });
    await extractPack(copy, out, { log: false, omitVolatile: true });
    return readDocs(out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/* -------------------------------------------- */
/*  Check                                       */
/* -------------------------------------------- */

/**
 * Open a compiled pack directory in a throwaway copy and report whether it can be
 * read at all. Used to vet an archive before restoring it over a live pack.
 * @returns {Promise<{ok: boolean, count?: number, error?: string}>}
 */
export async function probeCompiledPack(dir, name = 'probe') {
  try {
    const docs = await readCompiledDocs(dir, name);
    if (!docs) return { ok: false, error: 'no database (CURRENT is missing)' };
    return { ok: true, count: docs.size };
  } catch (err) {
    return { ok: false, error: err?.message ?? String(err) };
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
      results.push({ name, status: 'no-source', deleted: [], drifted: [] });
      continue;
    }

    const sourceDocs = readDocs(sourceDir);
    let compiledDocs = null;
    let openError = null;
    try {
      compiledDocs = await readCompiledDocs(packDir, name);
    } catch (err) {
      openError = err?.message ?? String(err);
    }

    if (openError) {
      // The database exists but cannot be read: a table missing from the manifest,
      // an interrupted compaction, or a lock held by a running Foundry. Nothing in
      // it is recoverable, but it also cannot be compared, so this refuses by
      // default rather than silently rebuilding over something that might be fine.
      results.push({
        name,
        status: 'unreadable',
        error: openError,
        sourceCount: sourceDocs.size,
        deleted: [],
        drifted: [],
      });
      continue;
    }

    if (!compiledDocs) {
      results.push({ name, status: 'no-database', sourceCount: sourceDocs.size, deleted: [], drifted: [] });
      continue;
    }

    // In the compiled pack, absent from _source: packing would delete these.
    const deleted = [...compiledDocs]
      .filter(([key]) => !sourceDocs.has(key))
      .map(([key, d]) => ({ key, label: d.name }));

    // In both, different content: packing overwrites the compiled copy.
    const drifted = [...compiledDocs]
      .filter(([key, d]) => sourceDocs.has(key) && sourceDocs.get(key).hash !== d.hash)
      .map(([key, d]) => {
        const source = sourceDocs.get(key);
        const fields = [];
        deepDiff(source.doc, d.doc, '', fields);
        return { key, label: d.name, file: source.file, fields };
      });

    // In _source, absent from the pack: an addition, which packing handles correctly.
    const pending = [...sourceDocs].filter(([key]) => !compiledDocs.has(key)).length;

    results.push({
      name,
      status: deleted.length || drifted.length ? 'stale' : 'fresh',
      sourceCount: sourceDocs.size,
      packCount: compiledDocs.size,
      pending,
      deleted,
      drifted,
    });
  }

  return {
    ok: results.every(
      (r) => r.deleted.length === 0 && r.drifted.length === 0 && r.status !== 'unreadable',
    ),
    packs: results,
  };
}

/* -------------------------------------------- */
/*  Reporting                                   */
/* -------------------------------------------- */

/**
 * Human-readable report.
 * @param {object} report                 result of checkPackFreshness()
 * @param {object} [options]
 * @param {boolean} [options.override]    true when the loss has been accepted
 * @param {boolean} [options.verbose]     show field values, not just paths
 */
export function formatReport(report, { override = false, verbose = false, accepted = {} } = {}) {
  const lines = [
    override
      ? '⚠ accepted — packing anyway. The following work will be DISCARDED:'
      : '✖ pack freshness check failed — refusing to pack',
    '',
  ];
  const max = verbose ? PREVIEW_VERBOSE : PREVIEW_DEFAULT;
  let any = false;

  for (const p of report.packs) {
    if (!p.deleted.length && !p.drifted.length && p.status !== 'unreadable') continue;
    any = true;
    lines.push(`  ${p.name}/`);
    lines.push(`    _source has ${p.sourceCount} record(s); the compiled pack has ${p.packCount ?? '?'}`);

    if (p.status === 'unreadable') {
      lines.push(`    the compiled pack cannot be opened: ${p.error}`);
      lines.push('    Nothing in it can be read, so it cannot be compared against _source.');
      lines.push('    Rebuilding it from _source replaces it: npm run pack -- --rebuild');
    }

    if (p.deleted.length) {
      lines.push(`    ${accepted.deletions ? 'accepted — will DROP' : 'packing would DELETE'} ${p.deleted.length} record(s):`);
      for (const r of p.deleted) lines.push(`      ${r.key}  "${r.label}"`);
    }

    if (p.drifted.length) {
      if (accepted.drift) {
        lines.push(`    accepted — ${p.drifted.length} record(s) will be overwritten with the _source copy:`);
      } else {
        lines.push(`    content differs for ${p.drifted.length} record(s)`);
        lines.push('    (packing overwrites the compiled copy with the _source copy):');
      }
      for (const r of p.drifted) {
        lines.push('');
        lines.push(`      ${r.key}  "${r.label}"`);
        if (r.file) lines.push(`        packs/${p.name}/_source/${r.file}`);
        for (const f of r.fields) {
          if (verbose) {
            lines.push(`        ${f.path}`);
            lines.push(`          _source  ${renderValue(f.source, max)}`);
            lines.push(`          pack     ${renderValue(f.pack, max)}`);
          } else {
            lines.push(
              `        ${f.path.padEnd(28)}  _source ${renderValue(f.source, max)}` +
              `  |  pack ${renderValue(f.pack, max)}`,
            );
          }
        }
        if (r.fields.length >= MAX_FIELDS) {
          lines.push(`        … further differences not listed (limit ${MAX_FIELDS})`);
        }
      }
    }

    lines.push('');
  }

  if (!any) lines.push('  (no packs reported a risk)');

  if (!override) {
    lines.push('  Resolve by doing one of:');
    lines.push("    npm run unpack                             take the compiled pack's version");
    lines.push('    npm run pack -- --accept-drift             keep _source, overwrite compiled copies');
    lines.push('    npm run pack -- --accept-deletions         keep _source, drop compiled-only records');
    lines.push('    npm run pack -- --rebuild                  discard an unreadable compiled pack and rebuild it');
    if (!verbose && report.packs.some((p) => p.drifted.length)) {
      lines.push('  Re-run with --verbose to see the differing field values.');
    }
  } else {
    lines.push('  Packing `_source` as written. The compiled copies listed above are gone once this completes.');
  }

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
  const argv = process.argv.slice(2);
  const verbose = argv.includes('--verbose');
  const rootFlag = argv.indexOf('--root');
  const root = rootFlag === -1 ? ROOT : path.resolve(argv[rootFlag + 1] ?? '');

  try {
    const report = await checkPackFreshness({ root });
    if (report.ok) {
      console.log(formatSummary(report));
      process.exitCode = 0;
    } else {
      console.log(formatReport(report, { verbose }));
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`check-pack-freshness: ${err.message}`);
    process.exitCode = 2;
  }
}
