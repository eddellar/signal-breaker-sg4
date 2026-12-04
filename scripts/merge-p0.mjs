#!/usr/bin/env node
/**
 * Merges scripts/batches/p0-batch-1.json .. p0-batch-5.json into
 * public/data/p0-core.json (500 unique items), regenerates
 * public/data/distractor-index.json, expands public/data/uk-us-variants.json,
 * and updates public/data/manifest.json (count: 500).
 *
 * Usage:
 *   node scripts/merge-p0.mjs              # full 5-batch merge (requires all 5 batches)
 *   node scripts/merge-p0.mjs --check-only # audit existing batch files without writing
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
const BATCH_FILES = [
  'p0-batch-1.json',
  'p0-batch-2.json',
  'p0-batch-3.json',
  'p0-batch-4.json',
  'p0-batch-5.json',
];

const TRAP_TYPE_NORMALISE = {
  semantic: 'semantic_near',
  collocational: 'collocation_mismatch',
  register: 'register_mismatch',
};

// Known additional AmE -> BrE pairs covering expanded 500-word UK/SG items
const EXTRA_US_TO_UK = {
  acknowledgment: 'acknowledgement',
  analogous: 'analogous', // skipped automatically if identical
  anesthetic: 'anaesthetic',
  appall: 'appal',
  appalled: 'appalled',
  ardor: 'ardour',
  armor: 'armour',
  armored: 'armoured',
  candor: 'candour',
  categorized: 'categorised',
  categorizing: 'categorising',
  channeling: 'channelling',
  channeled: 'channelled',
  checkbook: 'chequebook',
  civilize: 'civilise',
  civilized: 'civilised',
  clamor: 'clamour',
  clamored: 'clamoured',
  clamoring: 'clamouring',
  commercialization: 'commercialisation',
  commercialize: 'commercialise',
  commercialized: 'commercialised',
  counselling: 'counselling',
  counseling: 'counselling',
  counseled: 'counselled',
  defense: 'defence',
  defenses: 'defences',
  demeanor: 'demeanour',
  deprioritize: 'deprioritise',
  deprioritized: 'deprioritised',
  desensitize: 'desensitise',
  desensitized: 'desensitised',
  destabilize: 'destabilise',
  destabilized: 'destabilised',
  dramatize: 'dramatise',
  dramatized: 'dramatised',
  economize: 'economise',
  empathize: 'empathise',
  empathized: 'empathised',
  enamor: 'enamour',
  enamored: 'enamoured',
  encyclopedia: 'encyclopaedia',
  energize: 'energise',
  energized: 'energised',
  equalize: 'equalise',
  fervor: 'fervour',
  fetus: 'foetus',
  flavour: 'flavour',
  flavor: 'flavour',
  flavored: 'flavoured',
  flavors: 'flavours',
  focused: 'focused',
  fueled: 'fuelled',
  fueling: 'fuelling',
  galvanize: 'galvanise',
  galvanized: 'galvanised',
  galvanizing: 'galvanising',
  generalization: 'generalisation',
  generalizations: 'generalisations',
  generalize: 'generalise',
  generalized: 'generalised',
  glamor: 'glamour',
  harmonized: 'harmonised',
  hemorrhage: 'haemorrhage',
  hypothesize: 'hypothesise',
  immobilize: 'immobilise',
  incentivize: 'incentivise',
  incentivized: 'incentivised',
  incentivizing: 'incentivising',
  institutionalize: 'institutionalise',
  institutionalized: 'institutionalised',
  internalize: 'internalise',
  internalized: 'internalised',
  legitimize: 'legitimise',
  legitimized: 'legitimised',
  leveled: 'levelled',
  leveling: 'levelling',
  localize: 'localise',
  localized: 'localised',
  luster: 'lustre',
  maneuvers: 'manoeuvres',
  maneuvered: 'manoeuvred',
  maneuvering: 'manoeuvring',
  marvelous: 'marvellous',
  materialize: 'materialise',
  materialized: 'materialised',
  meager: 'meagre',
  medieval: 'medieval',
  memorization: 'memorisation',
  mobilize: 'mobilise',
  mobilized: 'mobilised',
  mold: 'mould',
  molded: 'moulded',
  molding: 'moulding',
  monetization: 'monetisation',
  monetize: 'monetise',
  neutralized: 'neutralised',
  normalize: 'normalise',
  normalized: 'normalised',
  normalizing: 'normalising',
  odor: 'odour',
  odors: 'odours',
  offenses: 'offences',
  ostracize: 'ostracise',
  ostracized: 'ostracised',
  outmaneuver: 'outmanoeuvre',
  parlor: 'parlour',
  patronize: 'patronise',
  patronized: 'patronised',
  patronizing: 'patronising',
  plow: 'plough',
  plowed: 'ploughed',
  polarization: 'polarisation',
  popularize: 'popularise',
  pressurize: 'pressurise',
  pressurized: 'pressurised',
  prioritization: 'prioritisation',
  privatization: 'privatisation',
  privatize: 'privatise',
  privatized: 'privatised',
  quarreled: 'quarrelled',
  quarreling: 'quarrelling',
  rationalize: 'rationalise',
  rationalized: 'rationalised',
  realization: 'realisation',
  revolutionize: 'revolutionise',
  revolutionized: 'revolutionised',
  rigor: 'rigour',
  rigors: 'rigours',
  saber: 'sabre',
  savor: 'savour',
  savored: 'savoured',
  savoring: 'savouring',
  sensationalize: 'sensationalise',
  sensationalized: 'sensationalised',
  signaled: 'signalled',
  signaling: 'signalling',
  socialize: 'socialise',
  socialized: 'socialised',
  specialized: 'specialised',
  specializing: 'specialising',
  specter: 'spectre',
  splendor: 'splendour',
  stabilized: 'stabilised',
  standardized: 'standardised',
  story: 'story',
  succor: 'succour',
  sympathized: 'sympathised',
  synchronise: 'synchronise',
  synchronize: 'synchronise',
  synchronized: 'synchronised',
  terrorize: 'terrorise',
  tranquilize: 'tranquillise',
  trivialize: 'trivialise',
  trivialized: 'trivialised',
  tumor: 'tumour',
  unraveled: 'unravelled',
  unraveling: 'unravelling',
  valor: 'valour',
  vapor: 'vapour',
  vandalize: 'vandalise',
  vandalized: 'vandalised',
  victimize: 'victimise',
  victimized: 'victimised',
  visualize: 'visualise',
  visualized: 'visualised',
  woolen: 'woollen',
};

function normaliseItem(item) {
  const copy = structuredClone(item);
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

const diagnosticPath = path.join(DATA_DIR, 'diagnostic.json');
const diagnosticItems = JSON.parse(fs.readFileSync(diagnosticPath, 'utf8')).items;
const diagHeadwords = new Set(diagnosticItems.map((d) => d.headword.trim().toLowerCase()));

const loadedBatches = [];
const missingBatches = [];

for (const file of BATCH_FILES) {
  const fullPath = path.join(BATCH_DIR, file);
  if (!fs.existsSync(fullPath)) {
    missingBatches.push(file);
    continue;
  }
  const arr = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  if (!Array.isArray(arr)) {
    console.error(`[ERROR] ${file} is not a JSON array`);
    process.exit(1);
  }
  loadedBatches.push({ file, items: arr.map(normaliseItem) });
}

console.log(`Loaded ${loadedBatches.length}/${BATCH_FILES.length} batches.`);
for (const b of loadedBatches) {
  console.log(`  - ${b.file}: ${b.items.length} items`);
}
if (missingBatches.length > 0) {
  console.log(`Missing batches: ${missingBatches.join(', ')}`);
  if (!CHECK_ONLY) {
    console.error('[ABORT] Cannot merge until all 5 batches exist.');
    process.exit(1);
  }
}

const seenIds = new Map();
const seenHeadwords = new Map();
const dupIds = [];
const dupHeadwords = [];
const diagOverlaps = [];
const merged = [];

for (const b of loadedBatches) {
  for (let i = 0; i < b.items.length; i += 1) {
    const it = b.items[i];
    const id = it.id;
    const hw = it.headword.trim().toLowerCase();

    if (diagHeadwords.has(hw)) {
      diagOverlaps.push({ batch: b.file, index: i, id, headword: it.headword });
    }
    if (seenIds.has(id)) {
      dupIds.push({ id, first: seenIds.get(id), second: `${b.file}[${i}]` });
      continue;
    }
    if (seenHeadwords.has(hw)) {
      dupHeadwords.push({ headword: it.headword, first: seenHeadwords.get(hw), second: `${b.file}[${i}] (${id})` });
      continue;
    }
    seenIds.set(id, `${b.file}[${i}]`);
    seenHeadwords.set(hw, `${b.file}[${i}] (${id})`);
    merged.push(it);
  }
}

if (dupIds.length > 0) {
  console.error(`\n[DUP IDS] ${dupIds.length}:`);
  for (const d of dupIds) console.error(`  - ${d.id}: ${d.first} vs ${d.second}`);
}
if (dupHeadwords.length > 0) {
  console.error(`\n[DUP HEADWORDS] ${dupHeadwords.length}:`);
  for (const d of dupHeadwords) console.error(`  - "${d.headword}": ${d.first} vs ${d.second}`);
}
if (diagOverlaps.length > 0) {
  console.error(`\n[DIAGNOSTIC OVERLAPS] ${diagOverlaps.length}:`);
  for (const d of diagOverlaps) console.error(`  - "${d.headword}" (${d.id}) in ${d.batch}[${d.index}]`);
}

if (CHECK_ONLY) {
  console.log(`\nCheck-only complete. Unique merged so far: ${merged.length}`);
  process.exit(dupIds.length || dupHeadwords.length || diagOverlaps.length ? 1 : 0);
}

if (dupIds.length || dupHeadwords.length || diagOverlaps.length) {
  console.error('\n[ABORT] Fix duplicate/overlap items before final merge so p0-core.json has exactly 500 unique items.');
  process.exit(1);
}

if (merged.length !== 500) {
  console.error(`\n[ABORT] Expected exactly 500 unique items, got ${merged.length}.`);
  process.exit(1);
}

// Write public/data/p0-core.json
fs.writeFileSync(path.join(DATA_DIR, 'p0-core.json'), `${JSON.stringify(merged, null, 2)}\n`, 'utf8');

// Regenerate public/data/distractor-index.json
const byPos = {};
const byCategory = {};
const byTier = {};
for (const it of merged) {
  (byPos[it.pos] ??= []).push(it.id);
  (byCategory[it.category] ??= []).push(it.id);
  (byTier[it.tier] ??= []).push(it.id);
}
fs.writeFileSync(
  path.join(DATA_DIR, 'distractor-index.json'),
  `${JSON.stringify({ version: 1, byPos, byCategory, byTier }, null, 2)}\n`,
  'utf8',
);

// Expand public/data/uk-us-variants.json cleanly (extract any US variants noted in uk_spelling_note + curated extras)
const variantsPath = path.join(DATA_DIR, 'uk-us-variants.json');
const existingVariants = JSON.parse(fs.readFileSync(variantsPath, 'utf8'));
const mergedUsToUk = { ...existingVariants.usToUk };

for (const [us, uk] of Object.entries(EXTRA_US_TO_UK)) {
  const u = us.trim().toLowerCase();
  const b = uk.trim().toLowerCase();
  if (u && b && u !== b) {
    mergedUsToUk[u] = b;
  }
}

// Auto-extract simple single-word US variants mentioned inside uk_spelling_note ("US variant: X" / "US: X")
for (const it of merged) {
  if (typeof it.uk_spelling_note === 'string') {
    const hw = it.headword.trim().toLowerCase();
    const m = it.uk_spelling_note.match(/US(?:\s+variant|\s+spelling)?\s*:\s*['"]?([a-z-]+)['"]?/i);
    if (m && m[1]) {
      const us = m[1].trim().toLowerCase();
      if (us && hw && us !== hw && !hw.includes(' ')) {
        mergedUsToUk[us] = hw;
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

// Update public/data/manifest.json
const manifestPath = path.join(DATA_DIR, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
manifest.packs = manifest.packs.map((p) => (p.id === 'p0-core' ? { ...p, count: merged.length } : p));
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

console.log(`\n[OK] Merged 500 unique P0 items into public/data/p0-core.json!`);
console.log(`  distractor-index.json: updated (${Object.keys(byPos).length} POS, ${Object.keys(byCategory).length} categories)`);
console.log(`  uk-us-variants.json:   ${Object.keys(sortedUsToUk).length} AmE -> BrE mappings`);
console.log(`  manifest.json:         p0-core count = ${merged.length}`);
