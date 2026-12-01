#!/usr/bin/env node
/**
 * validate-packs.mjs — static cross-reference validator for compendium sources.
 *
 * Every cross-reference stored *inside* a compendium document must be a fully
 * qualified UUID:
 *
 *     Compendium.<systemId>.<packName>.<DocumentType>.<documentId>
 *
 * A bare `Item.<id>` only resolves inside the world it was authored in. On any
 * other install `fromUuid` returns null, and the consuming code drops the
 * reference with nothing louder than a console.warn — so the failure is invisible
 * to the user. This script turns that class of defect into a non-zero exit.
 *
 * Read-only by design: it reads `packs/<name>/_source/*.json`, never a compiled
 * LevelDB, so running it cannot rotate a MANIFEST or otherwise touch a pack.
 *
 * Usage:
 *   node tools/validate-packs.mjs                 report errors and warnings
 *   node tools/validate-packs.mjs --verbose       also list every reference
 *   node tools/validate-packs.mjs --quiet         errors only
 *   node tools/validate-packs.mjs --packs <dir>   validate a different packs dir
 *
 * Exit codes: 0 clean, 1 problems found, 2 could not scan.
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* -------------------------------------------- */
/*  Reference rules                             */
/* -------------------------------------------- */

/**
 * Each rule describes one cross-reference field.
 *
 *   field      key under `system`
 *   kind       'array' of {uuid, name?} objects, or a single uuid 'string'
 *   types      document types the target is allowed to be
 *   packHint   the pack the reference conventionally lives in (warning only —
 *              a legitimate reorganisation should not fail the build)
 */
const RULES = [
  {
    field: 'innateFeatures',
    kind: 'array',
    types: ['innateFeature'],
    packHint: 'features',
  },
  {
    field: 'prerequisites',
    kind: 'array',
    types: ['discipline'],
    packHint: 'disciplines',
  },
  {
    field: 'parentDiscipline',
    kind: 'string',
    types: ['discipline'],
    packHint: 'disciplines',
  },
  {
    field: 'wieldingRequirements',
    kind: 'array',
    types: ['discipline', 'feature', 'innateFeature'],
    packHint: null,
  },
];

/* -------------------------------------------- */
/*  Arguments                                   */
/* -------------------------------------------- */

const argv = process.argv.slice(2);
const verbose = argv.includes('--verbose');
const quiet = argv.includes('--quiet');
const packsFlag = argv.indexOf('--packs');
const packsDir = packsFlag === -1
  ? path.join(ROOT, 'packs')
  : path.resolve(argv[packsFlag + 1] ?? '');

/* -------------------------------------------- */
/*  Load the system id and the pack sources     */
/* -------------------------------------------- */

let systemId = 'mofan-vtt';
try {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'system.json'), 'utf8'));
  if (manifest.id) systemId = manifest.id;
} catch {
  // No manifest to read: fall back to the hardcoded id. Not fatal — the id only
  // affects the "wrong package" message.
}

if (!existsSync(packsDir)) {
  console.error(`validate-packs: no packs directory at ${packsDir}`);
  process.exit(2);
}

/** @type {Map<string, Map<string, {id: string, type: string, name: string, file: string}>>} */
const byPack = new Map();
/** @type {Array<{pack: string, file: string, doc: object}>} */
const documents = [];

for (const packName of readdirSync(packsDir).sort()) {
  const sourceDir = path.join(packsDir, packName, '_source');
  if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) continue;

  const entries = new Map();
  for (const file of readdirSync(sourceDir).sort()) {
    if (!file.endsWith('.json')) continue;
    const full = path.join(sourceDir, file);
    let doc;
    try {
      doc = JSON.parse(readFileSync(full, 'utf8'));
    } catch (err) {
      console.error(`validate-packs: ${packName}/${file} is not valid JSON — ${err.message}`);
      process.exit(2);
    }
    // Folder nodes are structural, not documents.
    if (typeof doc._key === 'string' && doc._key.startsWith('!folders!')) continue;
    if (!doc._id) continue;
    entries.set(doc._id, {
      id: doc._id,
      type: doc.type ?? '(no type)',
      name: doc.name ?? '(unnamed)',
      file,
    });
    documents.push({ pack: packName, file, doc });
  }
  byPack.set(packName, entries);
}

if (documents.length === 0) {
  console.error(`validate-packs: no documents found under ${packsDir}/*/_source`);
  process.exit(2);
}

/* -------------------------------------------- */
/*  Validation                                  */
/* -------------------------------------------- */

const problems = [];   // { level: 'error'|'warn', pack, file, where, message }
let refCount = 0;

const rel = (p) => path.relative(ROOT, p) || p;

function add(level, pack, file, where, message) {
  problems.push({ level, pack, file, where, message });
}

/** Nearest pack name, for a typo in the pack segment of a uuid. */
function suggestPack(name) {
  const names = [...byPack.keys()];
  let best = null;
  let bestScore = Infinity;
  for (const candidate of names) {
    const score = editDistance(name, candidate);
    if (score < bestScore) { bestScore = score; best = candidate; }
  }
  return bestScore <= 3 ? best : null;
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n];
}

/**
 * Validate one reference.
 * @param {string} pack        owning pack
 * @param {string} file        owning file
 * @param {string} where       human path, e.g. system.prerequisites[0]
 * @param {object} rule
 * @param {string} uuid
 * @param {string} [declaredName]
 */
function validateRef(pack, file, where, rule, uuid, declaredName) {
  refCount++;

  if (typeof uuid !== 'string' || uuid.trim() === '') {
    add('error', pack, file, where, 'reference is empty');
    return;
  }

  const parts = uuid.split('.');

  if (!uuid.startsWith('Compendium.')) {
    add('error', pack, file, where,
      `${uuid} is a bare world uuid — must be Compendium.${systemId}.<pack>.Item.<id>`);
    return;
  }

  if (parts.length !== 5) {
    add('error', pack, file, where,
      `${uuid} has ${parts.length} segments, expected 5 (Compendium.<id>.<pack>.<Type>.<doc>)`);
    return;
  }

  const [, pkg, targetPack, docType, docId] = parts;

  if (pkg !== systemId) {
    add('error', pack, file, where, `wrong package "${pkg}", expected "${systemId}"`);
    return;
  }

  if (docType !== 'Item') {
    add('error', pack, file, where, `wrong document type "${docType}", expected "Item"`);
    return;
  }

  const targetEntries = byPack.get(targetPack);
  if (!targetEntries) {
    const guess = suggestPack(targetPack);
    add('error', pack, file, where,
      `pack "${targetPack}" does not exist${guess ? ` — did you mean "${guess}"?` : ''}`);
    return;
  }

  const target = targetEntries.get(docId);
  if (!target) {
    add('error', pack, file, where,
      `${docId} does not exist in pack "${targetPack}" (dangling reference)`);
    return;
  }

  if (!rule.types.includes(target.type)) {
    add('error', pack, file, where,
      `points at a "${target.type}" but this field expects ${rule.types.join(' | ')}`);
  }

  if (declaredName && declaredName !== target.name) {
    add('warn', pack, file, where,
      `stored name "${declaredName}" does not match target "${target.name}"`);
  }

  if (rule.packHint && targetPack !== rule.packHint) {
    add('warn', pack, file, where,
      `resolves in "${targetPack}"; this field conventionally uses "${rule.packHint}"`);
  }
}

/* Walk every document and every reference field. */
for (const { pack, file, doc } of documents) {
  const system = doc.system ?? {};
  for (const rule of RULES) {
    const value = system[rule.field];
    if (value === undefined || value === null) continue;

    if (rule.kind === 'string') {
      if (typeof value !== 'string' || value === '') continue;
      const where = `system.${rule.field}`;
      if (verbose && !quiet) console.log(`  · [${pack}] ${doc.name} ${where} → ${value}`);
      validateRef(pack, file, where, rule, value);
      continue;
    }

    if (!Array.isArray(value)) {
      add('error', pack, file, `system.${rule.field}`, 'expected an array');
      continue;
    }

    value.forEach((entry, index) => {
      const where = `system.${rule.field}[${index}]`;
      const uuid = entry?.uuid;
      if (verbose && !quiet) console.log(`  · [${pack}] ${doc.name} ${where} → ${uuid ?? '(missing)'}`);
      validateRef(pack, file, where, rule, uuid, entry?.name);
    });
  }
}

/* -------------------------------------------- */
/*  Report                                      */
/* -------------------------------------------- */

const errors = problems.filter((p) => p.level === 'error');
const warnings = problems.filter((p) => p.level === 'warn');
const shown = quiet ? errors : problems;

if (shown.length) {
  console.log('');
  for (const p of shown) {
    const icon = p.level === 'error' ? '✖' : '⚠';
    console.log(`${icon} ${p.pack}/${p.file}`);
    console.log(`    ${p.where}: ${p.message}`);
  }
  console.log('');
}

const packsCount = byPack.size;
const summary =
  `${documents.length} document(s), ${refCount} reference(s), ${packsCount} pack(s)`;

if (errors.length === 0) {
  console.log(`✔ pack references valid — ${summary}${warnings.length ? `, ${warnings.length} warning(s)` : ''}`);
  process.exitCode = 0;
} else {
  console.log(`✖ ${errors.length} error(s), ${warnings.length} warning(s) — ${summary}`);
  process.exitCode = 1;
}
