#!/usr/bin/env node
/**
 * Merges all 4 curriculum packs for Signal-Breaker SG4 (1,650 unique items):
 *   - public/data/p0-bridge.json            (150 Bridge)
 *   - public/data/p0-core.json              (500 P0 — untouched)
 *   - scripts/batches/p1-batch-{a,b,c}.json -> public/data/p1-distinction.json (600 P1)
 *   - scripts/batches/p2-batch-{a,b}.json   -> public/data/p2-polish.json      (400 P2)
 *
 * Enforces global uniqueness across ALL 1,692 items (42 diagnostic + 1,650 packs),
 * normalises minor distractor trap_type aliases if any, regenerates
 * public/data/distractor-index.json, expands public/data/uk-us-variants.json,
 * and updates public/data/manifest.json.
 *
 * Usage:
 *   node scripts/merge-all-packs.mjs              # full merge (requires all batches)
 *   node scripts/merge-all-packs.mjs --check-only # audit existing batches without writing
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
  // Extended British/Singapore English mappings for Bridge + P1 + P2
  acclimatize: 'acclimatise',
  acclimatized: 'acclimatised',
  acclimatizing: 'acclimatising',
  anemia: 'anaemia',
  anemic: 'anaemic',
  archeology: 'archaeology',
  archeological: 'archaeological',
  archeologist: 'archaeologist',
  arbor: 'arbour',
  baptize: 'baptise',
  caliber: 'calibre',
  catalyze: 'catalyse',
  catalyzed: 'catalysed',
  centralize: 'centralise',
  centralized: 'centralised',
  civilization: 'civilisation',
  colonize: 'colonise',
  colonized: 'colonised',
  colonization: 'colonisation',
  conceptualize: 'conceptualise',
  councilor: 'councillor',
  crystalize: 'crystallise',
  crystallize: 'crystallise',
  crystallized: 'crystallised',
  decentralize: 'decentralise',
  dehumanize: 'dehumanise',
  dehumanized: 'dehumanised',
  dehumanizing: 'dehumanising',
  demoralize: 'demoralise',
  demoralized: 'demoralised',
  demoralizing: 'demoralising',
  diarrhea: 'diarrhoea',
  discolor: 'discolour',
  discolored: 'discoloured',
  disfavor: 'disfavour',
  dishonor: 'dishonour',
  dishonorable: 'dishonourable',
  disorganize: 'disorganise',
  disorganized: 'disorganised',
  enamored: 'enamoured',
  endeavor: 'endeavour',
  equalized: 'equalised',
  esthetic: 'aesthetic',
  esthetics: 'aesthetics',
  eulogize: 'eulogise',
  fantasize: 'fantasise',
  favoritism: 'favouritism',
  fertilize: 'fertilise',
  fertilizer: 'fertiliser',
  finalise: 'finalise',
  finalize: 'finalise',
  finalized: 'finalised',
  formalize: 'formalise',
  formalized: 'formalised',
  fossilize: 'fossilise',
  fraternize: 'fraternise',
  fulfill: 'fulfil',
  fulfilled: 'fulfilled',
  fulfilling: 'fulfilling',
  fulfillment: 'fulfilment',
  glamorous: 'glamorous',
  glamorize: 'glamorise',
  glamorized: 'glamorised',
  hemorrhaging: 'haemorrhaging',
  hospitalize: 'hospitalise',
  hospitalized: 'hospitalised',
  humanize: 'humanise',
  humorous: 'humorous',
  idolize: 'idolise',
  idolized: 'idolised',
  immunize: 'immunise',
  immunization: 'immunisation',
  immortalize: 'immortalise',
  improvised: 'improvised',
  individualize: 'individualise',
  industrialization: 'industrialisation',
  initialize: 'initialise',
  jealousy: 'jealousy',
  jeopardize: 'jeopardise',
  jewelry: 'jewellery',
  judgment: 'judgement',
  laborious: 'laborious',
  legalize: 'legalise',
  legalized: 'legalised',
  liberalize: 'liberalise',
  liter: 'litre',
  liters: 'litres',
  maneuver: 'manoeuvre',
  maneuvered: 'manoeuvred',
  maneuvering: 'manoeuvring',
  maneuvers: 'manoeuvres',
  marveling: 'marvelling',
  marveled: 'marvelled',
  mechanize: 'mechanise',
  mechanized: 'mechanised',
  mediocre: 'mediocre',
  memorialize: 'memorialise',
  mesmerize: 'mesmerise',
  mesmerized: 'mesmerised',
  mesmerizing: 'mesmerising',
  metabolize: 'metabolise',
  minimization: 'minimisation',
  mobilization: 'mobilisation',
  modernization: 'modernisation',
  molder: 'moulder',
  moldy: 'mouldy',
  monolog: 'monologue',
  mollify: 'mollify',
  nationalize: 'nationalise',
  naturalize: 'naturalise',
  neighborly: 'neighbourly',
  neighboring: 'neighbouring',
  ostracized: 'ostracised',
  outmaneuvered: 'outmanoeuvred',
  overemphasize: 'overemphasise',
  overemphasized: 'overemphasised',
  panelist: 'panellist',
  panelists: 'panellists',
  paralyzing: 'paralysing',
  patronize: 'patronise',
  patronizing: 'patronising',
  peddler: 'pedlar',
  pediatrics: 'paediatrics',
  pediatrician: 'paediatrician',
  penalizing: 'penalising',
  personalize: 'personalise',
  personalized: 'personalised',
  philosophize: 'philosophise',
  plagiarize: 'plagiarise',
  plagiarized: 'plagiarised',
  plagiarizing: 'plagiarising',
  plow: 'plough',
  plowing: 'ploughing',
  prolog: 'prologue',
  publicized: 'publicised',
  publicizing: 'publicising',
  pulled: 'pulled',
  quarreled: 'quarrelled',
  quarreling: 'quarrelling',
  rancor: 'rancour',
  realization: 'realisation',
  reorganize: 'reorganise',
  reorganized: 'reorganised',
  revitalization: 'revitalisation',
  rivalry: 'rivalry',
  romanticize: 'romanticise',
  romanticized: 'romanticised',
  sanitized: 'sanitised',
  sanitize: 'sanitise',
  satirize: 'satirise',
  satirized: 'satirised',
  savior: 'saviour',
  scandalize: 'scandalise',
  scandalized: 'scandalised',
  sensitize: 'sensitise',
  sensitized: 'sensitised',
  signalize: 'signalise',
  skeptic: 'sceptic',
  skeptical: 'sceptical',
  skepticism: 'scepticism',
  smolder: 'smoulder',
  smoldering: 'smouldering',
  smoldered: 'smouldered',
  socialization: 'socialisation',
  solemnize: 'solemnise',
  specialization: 'specialisation',
  spiral: 'spiral',
  spiraled: 'spiralled',
  spiraling: 'spiralling',
  stabilization: 'stabilisation',
  standardization: 'standardisation',
  sterilize: 'sterilise',
  stigmatization: 'stigmatisation',
  storys: 'storeys',
  subsidizing: 'subsidising',
  summarizing: 'summarising',
  symbolize: 'symbolise',
  symbolized: 'symbolised',
  symbolizes: 'symbolises',
  symbolizing: 'symbolising',
  sympathizing: 'sympathising',
  synthesized: 'synthesised',
  synthesizing: 'synthesising',
  systematize: 'systematise',
  tantalize: 'tantalise',
  tantalizing: 'tantalising',
  theorize: 'theorise',
  theorized: 'theorised',
  tire: 'tyre',
  tires: 'tyres',
  totaled: 'totalled',
  totaling: 'totalling',
  tranquilizer: 'tranquilliser',
  tranquility: 'tranquillity',
  traumatize: 'traumatise',
  traumatized: 'traumatised',
  traumatizing: 'traumatising',
  trivializing: 'trivialising',
  tyrannize: 'tyrannise',
  unauthorized: 'unauthorised',
  unorganized: 'unorganised',
  unrecognized: 'unrecognised',
  unrivaled: 'unrivalled',
  urbanize: 'urbanise',
  utilization: 'utilisation',
  valorize: 'valorise',
  vaporize: 'vaporise',
  verbalize: 'verbalise',
  victimizing: 'victimising',
  visualization: 'visualisation',
  visualizing: 'visualising',
  vocalize: 'vocalise',
  vulgarize: 'vulgarise',
  weaponize: 'weaponise',
  weaponized: 'weaponised',
  willfully: 'wilfully',
  woolen: 'woollen',
  worshiped: 'worshipped',
  worshiping: 'worshipping',
};

function normaliseItem(item, expectedTier) {
  const copy = structuredClone(item);
  if (expectedTier) copy.tier = expectedTier;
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

const SOURCES = [
  { packId: 'p0-bridge', tier: 'Bridge', file: path.join(DATA_DIR, 'p0-bridge.json'), expected: 150 },
  { packId: 'p0-core', tier: 'P0', file: path.join(DATA_DIR, 'p0-core.json'), expected: 500 },
  { packId: 'p1-distinction', tier: 'P1', file: path.join(BATCH_DIR, 'p1-batch-a.json'), expected: 200 },
  { packId: 'p1-distinction', tier: 'P1', file: path.join(BATCH_DIR, 'p1-batch-b.json'), expected: 200 },
  { packId: 'p1-distinction', tier: 'P1', file: path.join(BATCH_DIR, 'p1-batch-c.json'), expected: 200 },
  { packId: 'p2-polish', tier: 'P2', file: path.join(BATCH_DIR, 'p2-batch-a.json'), expected: 200 },
  { packId: 'p2-polish', tier: 'P2', file: path.join(BATCH_DIR, 'p2-batch-b.json'), expected: 200 },
];

const diagnosticItems = JSON.parse(
  fs.readFileSync(path.join(DATA_DIR, 'diagnostic.json'), 'utf8'),
).items;
const diagHeadwords = new Set(diagnosticItems.map((d) => d.headword.trim().toLowerCase()));

const loaded = [];
const missing = [];

for (const src of SOURCES) {
  const rel = path.relative(ROOT, src.file);
  if (!fs.existsSync(src.file)) {
    missing.push(rel);
    continue;
  }
  const arr = JSON.parse(fs.readFileSync(src.file, 'utf8'));
  if (!Array.isArray(arr)) {
    console.error(`[ERROR] ${rel} is not a JSON array`);
    process.exit(1);
  }
  loaded.push({ ...src, rel, items: arr.map((it) => normaliseItem(it, src.tier)) });
}

console.log(`Loaded ${loaded.length}/${SOURCES.length} source files:`);
for (const s of loaded) {
  console.log(`  - ${s.rel}: ${s.items.length} items (expected ${s.expected})`);
}
if (missing.length > 0) {
  console.log(`Missing sources (${missing.length}): ${missing.join(', ')}`);
  if (!CHECK_ONLY) {
    console.error('[ABORT] Cannot perform full 1,650 merge until all source files exist.');
    process.exit(1);
  }
}

const seenIds = new Map();
const seenHeadwords = new Map();
const dupIds = [];
const dupHeadwords = [];
const diagOverlaps = [];

const packBuckets = {
  'p0-bridge': [],
  'p0-core': [],
  'p1-distinction': [],
  'p2-polish': [],
};

for (const s of loaded) {
  for (let i = 0; i < s.items.length; i += 1) {
    const it = s.items[i];
    const id = it.id;
    const hw = it.headword.trim().toLowerCase();
    const loc = `${s.rel}[${i}]`;

    if (diagHeadwords.has(hw)) {
      diagOverlaps.push({ loc, id, headword: it.headword, packId: s.packId });
    }
    if (seenIds.has(id)) {
      dupIds.push({ id, first: seenIds.get(id), second: loc });
      continue;
    }
    if (seenHeadwords.has(hw)) {
      dupHeadwords.push({ headword: it.headword, first: seenHeadwords.get(hw), second: `${loc} (${id})` });
      continue;
    }
    seenIds.set(id, loc);
    seenHeadwords.set(hw, `${loc} (${id})`);
    packBuckets[s.packId].push(it);
  }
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

const totalUnique = Object.values(packBuckets).reduce((acc, arr) => acc + arr.length, 0);

if (CHECK_ONLY) {
  console.log(`\nCheck-only complete. Unique across loaded sources: ${totalUnique}`);
  process.exit(dupIds.length || dupHeadwords.length || diagOverlaps.length ? 1 : 0);
}

if (dupIds.length || dupHeadwords.length || diagOverlaps.length) {
  console.error('\n[ABORT] Resolve all duplicates/overlaps before writing merged packs.');
  process.exit(1);
}

const EXPECTED_PACKS = {
  'p0-bridge': 150,
  'p0-core': 500,
  'p1-distinction': 600,
  'p2-polish': 400,
};

for (const [packId, exp] of Object.entries(EXPECTED_PACKS)) {
  if (packBuckets[packId].length !== exp) {
    console.error(`[ABORT] Pack "${packId}" has ${packBuckets[packId].length} items, expected ${exp}.`);
    process.exit(1);
  }
}

// Write P1 and P2 merged packs (leave p0-core.json untouched; p0-bridge.json already written cleanly)
fs.writeFileSync(
  path.join(DATA_DIR, 'p1-distinction.json'),
  `${JSON.stringify(packBuckets['p1-distinction'], null, 2)}\n`,
  'utf8',
);
fs.writeFileSync(
  path.join(DATA_DIR, 'p2-polish.json'),
  `${JSON.stringify(packBuckets['p2-polish'], null, 2)}\n`,
  'utf8',
);

const allItems = [
  ...packBuckets['p0-bridge'],
  ...packBuckets['p0-core'],
  ...packBuckets['p1-distinction'],
  ...packBuckets['p2-polish'],
];

// Regenerate distractor-index.json across all 1,650 items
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

// Expand uk-us-variants.json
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

for (const it of allItems) {
  if (typeof it.uk_spelling_note === 'string') {
    const hw = it.headword.trim().toLowerCase();
    const matches = it.uk_spelling_note.matchAll(/US(?:\s+variant|\s+spelling)?\s*:\s*['"]?([a-z-]+)['"]?/gi);
    for (const m of matches) {
      if (m[1]) {
        const us = m[1].trim().toLowerCase();
        if (us && hw && us !== hw && !hw.includes(' ')) {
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

// Update manifest.json with all 4 packs
const manifestPath = path.join(DATA_DIR, 'manifest.json');
const manifest = {
  version: 1,
  schema: 'sg4-vocab-2020-12',
  license: 'CC BY-SA 4.0',
  packs: [
    { id: 'p0-bridge', tier: 'Bridge', file: './data/p0-bridge.json', count: 150 },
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

console.log(`\n[OK] Merged all 4 packs (1,650 unique items)!`);
console.log(`  p0-bridge.json:        ${packBuckets['p0-bridge'].length} items (Bridge)`);
console.log(`  p0-core.json:          ${packBuckets['p0-core'].length} items (P0, untouched)`);
console.log(`  p1-distinction.json:   ${packBuckets['p1-distinction'].length} items (P1)`);
console.log(`  p2-polish.json:        ${packBuckets['p2-polish'].length} items (P2)`);
console.log(`  distractor-index.json: ${allItems.length} IDs indexed (${Object.keys(byPos).length} POS, ${Object.keys(byCategory).length} categories, ${Object.keys(byTier).length} tiers)`);
console.log(`  uk-us-variants.json:   ${Object.keys(sortedUsToUk).length} AmE -> BrE mappings`);
console.log(`  manifest.json:         4 packs (total 1,650)`);
