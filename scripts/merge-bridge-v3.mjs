#!/usr/bin/env node
/**
 * Merges scripts/batches/bridge-batch-1.json (150) + bridge-batch-2.json (170)
 * + bridge-batch-3.json (165) + bridge-batch-4.json (165) into
 * public/data/p0-bridge.json (EXACTLY 650 unique Bridge items, strictly
 * preserving items 0..149 first so bridge-01.mp3 and cached WAVs stay intact!).
 *
 * Leaves p0-core.json (500), p1-distinction.json (600), and p2-polish.json (400)
 * completely untouched, enforces GLOBAL uniqueness across all 2,192 items
 * (650 Bridge + 500 P0 + 600 P1 + 400 P2 + 42 Diagnostic), updates manifest.json,
 * regenerates distractor-index.json (2,150 items), and expands uk-us-variants.json.
 *
 * Usage:
 *   node scripts/merge-bridge-v3.mjs              # full v3.0 650-Bridge merge
 *   node scripts/merge-bridge-v3.mjs --check-only # audit existing batches without writing
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const BATCH_DIR = path.join(ROOT, 'scripts', 'batches');
const DATA_DIR = path.join(ROOT, 'public', 'data');

const CHECK_ONLY = process.argv.includes('--check-only');

const TRAP_TYPE_NORMALISE = {
  semantic: 'semantic_near',
  collocational: 'collocation_mismatch',
  register: 'register_mismatch',
};

const EXTRA_US_TO_UK = {
  // Extra everyday B1/B2 China G9 -> SG4 AmE -> BrE mappings
  airplane: 'aeroplane',
  airplanes: 'aeroplanes',
  aluminum: 'aluminium',
  armor: 'armour',
  ax: 'axe',
  bandaid: 'plaster',
  check: 'cheque',
  checks: 'cheques',
  cozy: 'cosy',
  defense: 'defence',
  donut: 'doughnut',
  drafty: 'draughty',
  enrollment: 'enrolment',
  favorite: 'favourite',
  favorites: 'favourites',
  flavor: 'flavour',
  flavorful: 'flavourful',
  flavoring: 'flavouring',
  flavors: 'flavours',
  fulfillment: 'fulfilment',
  gray: 'grey',
  graying: 'greying',
  harbor: 'harbour',
  harbored: 'harboured',
  harboring: 'harbouring',
  honor: 'honour',
  honors: 'honours',
  humor: 'humour',
  kilometer: 'kilometre',
  kilometers: 'kilometres',
  kneeled: 'knelt',
  labor: 'labour',
  laborer: 'labourer',
  laborers: 'labourers',
  liter: 'litre',
  liters: 'litres',
  marvelous: 'marvellous',
  memorization: 'memorisation',
  memorize: 'memorise',
  memorized: 'memorised',
  memorizing: 'memorising',
  meter: 'metre',
  meters: 'metres',
  millimeter: 'millimetre',
  millimeters: 'millimetres',
  modeling: 'modelling',
  neighbor: 'neighbour',
  neighborhood: 'neighbourhood',
  neighbors: 'neighbours',
  odor: 'odour',
  offense: 'offence',
  organize: 'organise',
  pajamas: 'pyjamas',
  plow: 'plough',
  practice: 'practise',
  program: 'programme',
  realize: 'realise',
  rumor: 'rumour',
  rumors: 'rumours',
  savior: 'saviour',
  skeptical: 'sceptical',
  skillful: 'skilful',
  theater: 'theatre',
  theaters: 'theatres',
  tire: 'tyre',
  tires: 'tyres',
  traveled: 'travelled',
  traveler: 'traveller',
  travelers: 'travellers',
  traveling: 'travelling',
  woolen: 'woollen',
};

function normaliseItem(item) {
  const copy = structuredClone(item);
  copy.tier = 'Bridge';
  if (Array.isArray(copy.confusable_distractors)) {
    copy.confusable_distractors = copy.confusable_distractors.map((d) => {
      if (d && typeof d.trap_type === 'string' && TRAP_TYPE_NORMALISE[d.trap_type]) {
        return { ...d, trap_type: TRAP_TYPE_NORMALISE[d.trap_type] };
      }
      return d;
    });
  }
  if (!copy.audio) {
    copy.audio = { uk_asset: null, tts_fallback_lang: 'en-GB' };
  }
  if (!('uk_spelling_note' in copy)) {
    copy.uk_spelling_note = null;
  }
  return copy;
}

const BRIDGE_BATCHES = [
  { file: 'bridge-batch-1.json', expected: 150 },
  { file: 'bridge-batch-2.json', expected: 170 },
  { file: 'bridge-batch-3.json', expected: 165 },
  { file: 'bridge-batch-4.json', expected: 165 },
];

// Load locked existing non-Bridge packs (untouched!) + diagnostic
const p0Core = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'p0-core.json'), 'utf8'));
const p1Dist = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'p1-distinction.json'), 'utf8'));
const p2Pol = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'p2-polish.json'), 'utf8'));
const diagItems = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'diagnostic.json'), 'utf8')).items;

const seenIds = new Map();
const seenHeadwords = new Map();

for (const [label, arr] of [
  ['p0-core.json', p0Core],
  ['p1-distinction.json', p1Dist],
  ['p2-polish.json', p2Pol],
]) {
  arr.forEach((it, idx) => {
    seenIds.set(it.id, `${label}[${idx}]`);
    seenHeadwords.set(it.headword.trim().toLowerCase(), `${label}[${idx}] (${it.id})`);
  });
}

const diagHeadwords = new Set(diagItems.map((d) => d.headword.trim().toLowerCase()));

const loaded = [];
const missing = [];
for (const b of BRIDGE_BATCHES) {
  const fullPath = path.join(BATCH_DIR, b.file);
  if (!fs.existsSync(fullPath)) {
    missing.push(b.file);
    continue;
  }
  const arr = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  if (!Array.isArray(arr)) {
    console.error(`[ERROR] ${b.file} is not a JSON array`);
    process.exit(1);
  }
  loaded.push({ ...b, items: arr.map(normaliseItem) });
}

console.log(`Loaded ${loaded.length}/${BRIDGE_BATCHES.length} Bridge batches:`);
for (const b of loaded) {
  console.log(`  - ${b.file}: ${b.items.length} items (expected ${b.expected})`);
}
if (missing.length) {
  console.log(`Missing Bridge batches (${missing.length}): ${missing.join(', ')}`);
  if (!CHECK_ONLY) {
    console.error('[ABORT] Cannot merge until all 4 Bridge batches exist.');
    process.exit(1);
  }
}

const dupIds = [];
const dupHeadwords = [];
const diagOverlaps = [];
const mergedBridge = [];

for (const b of loaded) {
  b.items.forEach((it, i) => {
    const loc = `${b.file}[${i}]`;
    const id = it.id;
    const hw = it.headword.trim().toLowerCase();

    if (diagHeadwords.has(hw)) {
      diagOverlaps.push({ loc, id, headword: it.headword });
    }
    if (seenIds.has(id)) {
      dupIds.push({ id, first: seenIds.get(id), second: loc });
      return;
    }
    if (seenHeadwords.has(hw)) {
      dupHeadwords.push({ headword: it.headword, first: seenHeadwords.get(hw), second: `${loc} (${id})` });
      return;
    }
    seenIds.set(id, loc);
    seenHeadwords.set(hw, `${loc} (${id})`);
    mergedBridge.push(it);
  });
}

if (dupIds.length) {
  console.error(`\n[DUP IDS] (${dupIds.length}):`);
  for (const d of dupIds) console.error(`  - ${d.id}: ${d.first} vs ${d.second}`);
}
if (dupHeadwords.length) {
  console.error(`\n[DUP HEADWORDS] (${dupHeadwords.length}):`);
  for (const d of dupHeadwords) console.error(`  - "${d.headword}": ${d.first} vs ${d.second}`);
}
if (diagOverlaps.length) {
  console.error(`\n[DIAGNOSTIC OVERLAPS] (${diagOverlaps.length}):`);
  for (const d of diagOverlaps) console.error(`  - "${d.headword}" (${d.id}) in ${d.loc}`);
}

if (CHECK_ONLY) {
  console.log(`\nCheck-only complete. Unique Bridge items so far: ${mergedBridge.length} (Global unique w/ P0+P1+P2: ${mergedBridge.length + p0Core.length + p1Dist.length + p2Pol.length})`);
  process.exit(dupIds.length || dupHeadwords.length || diagOverlaps.length ? 1 : 0);
}

if (dupIds.length || dupHeadwords.length || diagOverlaps.length) {
  console.error('\n[ABORT] Fix all duplicates/overlaps before final v3.0 merge.');
  process.exit(1);
}

if (mergedBridge.length !== 650) {
  console.error(`[ABORT] Expected exactly 650 unique Bridge items, got ${mergedBridge.length}.`);
  process.exit(1);
}

// Verify indices 0..149 preserve bridge-batch-1 exact ID order (audio cache safety!)
const batch1 = loaded[0].items;
for (let i = 0; i < 150; i += 1) {
  if (mergedBridge[i].id !== batch1[i].id) {
    console.error(`[ABORT] Index ${i} order drifted from bridge-batch-1 (${mergedBridge[i].id} !== ${batch1[i].id})`);
    process.exit(1);
  }
}

// Write public/data/p0-bridge.json (650 items)
fs.writeFileSync(
  path.join(DATA_DIR, 'p0-bridge.json'),
  `${JSON.stringify(mergedBridge, null, 2)}\n`,
  'utf8',
);

const allItems = [...mergedBridge, ...p0Core, ...p1Dist, ...p2Pol];

// Regenerate distractor-index.json across all 2,150 items
const byPos = {};
const byCategory = {};
const byTier = {};
for (const it of allItems) {
  (byPos[it.pos] ??= []).push(it.id);
  (byCategory[it.category] ??= []).push(it.id);
  (byTier[it.tier] ??= []).push(it.id);
}
fs.writeFileSync(
  path.join(DATA_DIR, 'distractor-index.json'),
  `${JSON.stringify({ version: 1, byPos, byCategory, byTier }, null, 2)}\n`,
  'utf8',
);

// Expand uk-us-variants.json cleanly (skip 'check' -> 'cheque' false-positive & clean legacy artifacts)
const variantsPath = path.join(DATA_DIR, 'uk-us-variants.json');
const existingVariants = JSON.parse(fs.readFileSync(variantsPath, 'utf8'));
const mergedUsToUk = { ...existingVariants.usToUk };
delete mergedUsToUk['-ize'];
delete mergedUsToUk['z'];
if (mergedUsToUk.antagonize === 'antagonistic') mergedUsToUk.antagonize = 'antagonise';
if (mergedUsToUk.counseled === 'counsel') mergedUsToUk.counseled = 'counselled';

for (const [us, uk] of Object.entries(EXTRA_US_TO_UK)) {
  if (us === 'check' || us === 'checks') continue;
  const u = us.trim().toLowerCase();
  const b = uk.trim().toLowerCase();
  if (u && b && u !== b) {
    mergedUsToUk[u] = b;
  }
}

for (const it of mergedBridge) {
  if (typeof it.uk_spelling_note === 'string') {
    const hw = it.headword.trim().toLowerCase();
    const matches = it.uk_spelling_note.matchAll(/US(?:\s+variant|\s+spelling)?\s*:\s*['"]?([a-z-]+)['"]?/gi);
    for (const m of matches) {
      if (m[1]) {
        const us = m[1].trim().toLowerCase();
        if (us.length >= 3 && /^[a-z]+$/.test(us) && hw && us !== hw && !hw.includes(' ') && us !== 'check') {
          mergedUsToUk[us] = hw;
        }
      }
    }
  }
}

const sortedUsToUk = Object.fromEntries(
  Object.entries(mergedUsToUk).sort(([a], [b]) => a.localeCompare(b)),
);
fs.writeFileSync(
  variantsPath,
  `${JSON.stringify({ version: 1, usToUk: sortedUsToUk }, null, 2)}\n`,
  'utf8',
);

// Update manifest.json (p0-bridge count -> 650)
const manifestPath = path.join(DATA_DIR, 'manifest.json');
const manifest = {
  version: 1,
  schema: 'sg4-vocab-2020-12',
  license: 'CC BY-SA 4.0',
  packs: [
    { id: 'p0-bridge', tier: 'Bridge', file: './data/p0-bridge.json', count: 650 },
    { id: 'p0-core', tier: 'P0', file: './data/p0-core.json', count: 500 },
    { id: 'p1-distinction', tier: 'P1', file: './data/p1-distinction.json', count: 600 },
    { id: 'p2-polish', tier: 'P2', file: './data/p2-polish.json', count: 400 },
  ],
  diagnostic: './data/diagnostic.json',
  distractorIndex: './data/distractor-index.json',
  ukUsVariants: './data/uk-us-variants.json',
  audioManifest: './data/audio-manifest.json',
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`\n[OK] Merged v3.0 650-Bridge bank (2,150 total learning items)!`);
console.log(`  p0-bridge.json:        ${mergedBridge.length} items (indices 0..149 preserved byte-exact)`);
console.log(`  p0-core.json:          ${p0Core.length} items (untouched)`);
console.log(`  p1-distinction.json:   ${p1Dist.length} items (untouched)`);
console.log(`  p2-polish.json:        ${p2Pol.length} items (untouched)`);
console.log(`  distractor-index.json: ${allItems.length} IDs indexed`);
console.log(`  uk-us-variants.json:   ${Object.keys(sortedUsToUk).length} AmE -> BrE mappings`);
console.log(`  manifest.json:         4 packs (total 2,150)`);
