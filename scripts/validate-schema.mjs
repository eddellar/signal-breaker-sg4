#!/usr/bin/env node
/**
 * Zero-dependency schema and data-integrity validator for Signal-Breaker SG4.
 * Validates all curriculum packs declared in public/data/manifest.json (supporting
 * the complete 4-pack v3.0 2,150-word bank: 650 Bridge + 500 P0 + 600 P1 + 400 P2),
 * plus diagnostic.json (42 items), distractor-index.json, uk-us-variants.json,
 * audio-manifest.json, and DATA_LICENSE.md.
 *
 * Flags:
 *   --require-audio   Enforces all expected sprites (22 sprites for v3.0 4 packs:
 *                     bridge-01..07, p0-01..05, p1-01..06, p2-01..04)
 *                     and 100% clip mapping across every vocabulary item (2,150/2,150).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');

const ENUMS = {
  item_type: new Set(['word', 'phrasal_verb', 'collocation', 'discourse_marker']),
  tier: new Set(['Bridge', 'P0', 'P1', 'P2']),
  cefr: new Set(['B1', 'B2', 'C1', 'C2']),
  category: new Set([
    'expository_academic',
    'narrative_descriptive',
    'tone_attitude',
    'summary_paraphrase',
    'phrasal_verb',
    'collocation',
    'confusable_editing',
    'uk_convention',
  ]),
  paper_tags: new Set([
    'P1_Editing',
    'P1_Situational',
    'P1_Continuous',
    'P2_Visual',
    'P2_Narrative',
    'P2_Summary_IYOW',
    'P3_Listening',
    'P4_Oral',
  ]),
  themes: new Set([
    'digital_ai',
    'environment',
    'ageing_health',
    'heritage_society',
    'education_resilience',
    'civic_community',
    'narrative_general',
  ]),
  pos: new Set(['verb', 'noun', 'adj', 'adv', 'phrasal_verb', 'phrase', 'conj']),
  trap_type: new Set([
    'morphological',
    'phonetic',
    'semantic_near',
    'collocation_mismatch',
    'register_mismatch',
    'antonym',
  ]),
  register: new Set([
    'formal_academic',
    'neutral_standard',
    'literary_descriptive',
    'semi_formal_spoken',
  ]),
};

const ALLOWED_ROOT_KEYS = new Set([
  'id',
  'headword',
  'item_type',
  'tier',
  'cefr',
  'category',
  'paper_tags',
  'themes',
  'uk_ipa',
  'pos',
  'word_family',
  'en_definition',
  'cn_gloss',
  'olevel_cloze',
  'collocations',
  'confusable_distractors',
  'synonym_register_notes',
  'uk_spelling_note',
  'audio',
  'license_attribution',
]);

const REQUIRED_ROOT_KEYS = [
  'id',
  'headword',
  'item_type',
  'tier',
  'cefr',
  'category',
  'paper_tags',
  'uk_ipa',
  'pos',
  'en_definition',
  'cn_gloss',
  'olevel_cloze',
  'collocations',
  'confusable_distractors',
  'synonym_register_notes',
  'license_attribution',
];

const ALLOWED_CLOZE_KEYS = new Set(['sentence', 'answer', 'accepted_forms', 'hint_rationale']);
const ALLOWED_DISTRACTOR_KEYS = new Set(['word', 'trap_type', 'why_wrong']);
const ALLOWED_NOTES_KEYS = new Set([
  'synonyms',
  'antonyms',
  'register',
  'paraphrase_bridge',
  'usage_note',
]);
const ALLOWED_AUDIO_KEYS = new Set(['uk_asset', 'tts_fallback_lang']);

const FORBIDDEN_SOURCES = ['oxford', 'evp', 'pearson', 'acl', 'collins', 'ipa-dict', 'cmudict'];
const ID_RE = /^sg4_[a-z0-9_]+$/;
const URL_RE = /https?:\/\//i;

const PACK_SPRITE_PREFIX = {
  'p0-bridge': 'bridge',
  'p0-core': 'p0',
  'p1-distinction': 'p1',
  'p2-polish': 'p2',
};

const errors = [];

function fail(msg) {
  errors.push(msg);
}

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) {
    fail(`Missing required file: ${label} (${filePath})`);
    return null;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  if (URL_RE.test(raw)) {
    fail(`${label}: contains external URL (http:// or https://), forbidden for OpenGame CSP compliance`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    fail(`${label}: invalid JSON — ${err.message}`);
    return null;
  }
}

function checkAllowedKeys(obj, allowed, context) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      fail(`${context}: unexpected property "${key}" (additionalProperties: false)`);
    }
  }
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// 1. Check DATA_LICENSE.md exists
const licenseDocPath = path.join(DATA_DIR, 'DATA_LICENSE.md');
if (!fs.existsSync(licenseDocPath)) {
  fail('Missing required file: public/data/DATA_LICENSE.md');
}

// 2. Validate manifest.json
const manifest = readJson(path.join(DATA_DIR, 'manifest.json'), 'manifest.json');
if (manifest) {
  if (manifest.version !== 1) fail('manifest.json: version must be 1');
  if (manifest.schema !== 'sg4-vocab-2020-12') fail('manifest.json: schema must be "sg4-vocab-2020-12"');
  if (manifest.license !== 'CC BY-SA 4.0') fail('manifest.json: license must be "CC BY-SA 4.0"');
  if (!Array.isArray(manifest.packs) || manifest.packs.length < 1) {
    fail('manifest.json: packs must be a non-empty array');
  } else {
    for (const pack of manifest.packs) {
      if (!ENUMS.tier.has(pack.tier)) fail(`manifest.json: invalid pack tier "${pack.tier}"`);
      const packPath = path.resolve(PUBLIC_DIR, pack.file);
      if (!fs.existsSync(packPath)) {
        fail(`manifest.json: referenced pack file missing: ${pack.file}`);
      }
    }
  }
  for (const key of ['diagnostic', 'distractorIndex', 'ukUsVariants', 'audioManifest']) {
    if (typeof manifest[key] !== 'string' || !fs.existsSync(path.resolve(PUBLIC_DIR, manifest[key]))) {
      fail(`manifest.json: missing or invalid path for "${key}"`);
    }
  }
}

// 3. Validate all vocabulary packs declared in manifest.json
const allItems = [];
const packSummary = [];
const posCounts = {};
const categoryCounts = {};
const cefrCounts = {};
const tierCounts = {};
let ukSpellingNoteCount = 0;

const seenIds = new Set();
const seenHeadwords = new Set();

if (Array.isArray(manifest?.packs)) {
  // If expanded beyond single P0 pack, enforce exact 4-pack v3.0 2,150 totals
  if (manifest.packs.length > 1) {
    const expectedV3 = {
      'p0-bridge': { tier: 'Bridge', count: 650 },
      'p0-core': { tier: 'P0', count: 500 },
      'p1-distinction': { tier: 'P1', count: 600 },
      'p2-polish': { tier: 'P2', count: 400 },
    };
    const packIds = new Set(manifest.packs.map((p) => p.id));
    for (const [id, spec] of Object.entries(expectedV3)) {
      if (!packIds.has(id)) fail(`manifest.json: missing required v3.0 pack "${id}"`);
      const found = manifest.packs.find((p) => p.id === id);
      if (found && (found.tier !== spec.tier || found.count !== spec.count)) {
        fail(`manifest.json: pack "${id}" expected tier=${spec.tier} count=${spec.count}, got tier=${found.tier} count=${found.count}`);
      }
    }
  }

  for (const pack of manifest.packs) {
    const packPath = path.resolve(PUBLIC_DIR, pack.file);
    const label = path.basename(pack.file);
    const packItems = readJson(packPath, label);

    if (!Array.isArray(packItems)) {
      fail(`${label}: root must be a JSON array`);
      continue;
    }
    if (packItems.length !== pack.count) {
      fail(`${label}: length (${packItems.length}) !== manifest pack count (${pack.count})`);
    }
    packSummary.push(`${pack.id}=${packItems.length} (${pack.tier})`);

    packItems.forEach((item, idx) => {
      const ctx = `${label}[${idx}] (${item?.id ?? 'no-id'})`;
      if (!isPlainObject(item)) {
        fail(`${ctx}: item must be an object`);
        return;
      }

      checkAllowedKeys(item, ALLOWED_ROOT_KEYS, ctx);
      for (const req of REQUIRED_ROOT_KEYS) {
        if (!(req in item)) fail(`${ctx}: missing required key "${req}"`);
      }

      // ID & headword (globally unique across all packs!)
      if (typeof item.id !== 'string' || !ID_RE.test(item.id)) {
        fail(`${ctx}: id must match ${ID_RE}`);
      } else if (seenIds.has(item.id)) {
        fail(`${ctx}: duplicate global id "${item.id}"`);
      } else {
        seenIds.add(item.id);
      }

      if (typeof item.headword !== 'string' || item.headword.trim().length === 0) {
        fail(`${ctx}: headword must be a non-empty string`);
      } else {
        const hwNorm = item.headword.trim().toLowerCase();
        if (seenHeadwords.has(hwNorm)) {
          fail(`${ctx}: duplicate global headword "${item.headword}"`);
        }
        seenHeadwords.add(hwNorm);
      }

      // Enums & tier consistency with pack
      if (!ENUMS.item_type.has(item.item_type)) fail(`${ctx}: invalid item_type "${item.item_type}"`);
      if (!ENUMS.tier.has(item.tier)) fail(`${ctx}: invalid tier "${item.tier}"`);
      if (item.tier !== pack.tier) {
        fail(`${ctx}: item tier "${item.tier}" does not match pack tier "${pack.tier}"`);
      }
      if (!ENUMS.cefr.has(item.cefr)) fail(`${ctx}: invalid cefr "${item.cefr}"`);
      if (!ENUMS.category.has(item.category)) fail(`${ctx}: invalid category "${item.category}"`);
      if (!ENUMS.pos.has(item.pos)) fail(`${ctx}: invalid pos "${item.pos}"`);

      // Arrays
      if (!Array.isArray(item.paper_tags) || item.paper_tags.length < 1) {
        fail(`${ctx}: paper_tags must be a non-empty array`);
      } else {
        for (const tag of item.paper_tags) {
          if (!ENUMS.paper_tags.has(tag)) fail(`${ctx}: invalid paper_tag "${tag}"`);
        }
      }

      if ('themes' in item) {
        if (!Array.isArray(item.themes) || item.themes.length < 1) {
          fail(`${ctx}: themes must be a non-empty array when present`);
        } else {
          for (const t of item.themes) {
            if (!ENUMS.themes.has(t)) fail(`${ctx}: invalid theme "${t}"`);
          }
        }
      }

      // IPA & gloss lengths
      if (typeof item.uk_ipa !== 'string' || !/^\/.+\/$/.test(item.uk_ipa.trim())) {
        fail(`${ctx}: uk_ipa must be wrapped in slashes (e.g. /ˈmɪt.ɪ.ɡeɪt/), got "${item.uk_ipa}"`);
      }
      if (typeof item.en_definition !== 'string' || item.en_definition.trim().length === 0) {
        fail(`${ctx}: en_definition must be non-empty string`);
      } else if (item.en_definition.length > 140) {
        fail(`${ctx}: en_definition exceeds 140 chars (${item.en_definition.length})`);
      }
      if (typeof item.cn_gloss !== 'string' || item.cn_gloss.trim().length === 0) {
        fail(`${ctx}: cn_gloss must be non-empty string`);
      } else if (item.cn_gloss.length > 30) {
        fail(`${ctx}: cn_gloss exceeds 30 chars (${item.cn_gloss.length})`);
      }

      if ('word_family' in item) {
        if (!Array.isArray(item.word_family) || item.word_family.some((w) => typeof w !== 'string' || !w.trim())) {
          fail(`${ctx}: word_family must be an array of non-empty strings`);
        }
      }

      // olevel_cloze
      if (!isPlainObject(item.olevel_cloze)) {
        fail(`${ctx}: olevel_cloze must be an object`);
      } else {
        checkAllowedKeys(item.olevel_cloze, ALLOWED_CLOZE_KEYS, `${ctx}.olevel_cloze`);
        for (const req of ['sentence', 'answer', 'accepted_forms', 'hint_rationale']) {
          if (!(req in item.olevel_cloze)) fail(`${ctx}.olevel_cloze: missing "${req}"`);
        }
        const { sentence, answer, accepted_forms, hint_rationale } = item.olevel_cloze;
        if (typeof sentence !== 'string' || !sentence.includes('____')) {
          fail(`${ctx}.olevel_cloze.sentence: must include "____" blank`);
        }
        if (typeof answer !== 'string' || !answer.trim()) {
          fail(`${ctx}.olevel_cloze.answer: must be non-empty string`);
        }
        if (!Array.isArray(accepted_forms) || accepted_forms.length < 1 || !accepted_forms.includes(answer)) {
          fail(`${ctx}.olevel_cloze.accepted_forms: must be an array containing answer "${answer}"`);
        }
        if (typeof hint_rationale !== 'string' || !hint_rationale.trim()) {
          fail(`${ctx}.olevel_cloze.hint_rationale: must be non-empty string`);
        }
      }

      // collocations
      if (
        !Array.isArray(item.collocations) ||
        item.collocations.length < 2 ||
        item.collocations.length > 5 ||
        item.collocations.some((c) => typeof c !== 'string' || !c.trim())
      ) {
        fail(`${ctx}: collocations must have 2..5 non-empty strings`);
      }

      // confusable_distractors
      if (
        !Array.isArray(item.confusable_distractors) ||
        item.confusable_distractors.length < 3 ||
        item.confusable_distractors.length > 4
      ) {
        fail(`${ctx}: confusable_distractors must have 3..4 items`);
      } else {
        const seenDist = new Set();
        item.confusable_distractors.forEach((d, dIdx) => {
          const dCtx = `${ctx}.confusable_distractors[${dIdx}]`;
          if (!isPlainObject(d)) {
            fail(`${dCtx}: must be an object`);
            return;
          }
          checkAllowedKeys(d, ALLOWED_DISTRACTOR_KEYS, dCtx);
          if (typeof d.word !== 'string' || !d.word.trim()) fail(`${dCtx}: word required`);
          else {
            const dw = d.word.trim().toLowerCase();
            if (dw === item.headword?.trim().toLowerCase() || dw === item.olevel_cloze?.answer?.trim().toLowerCase()) {
              fail(`${dCtx}: distractor "${d.word}" matches headword/answer`);
            }
            if (seenDist.has(dw)) fail(`${dCtx}: duplicate distractor "${d.word}"`);
            seenDist.add(dw);
          }
          if (!ENUMS.trap_type.has(d.trap_type)) fail(`${dCtx}: invalid trap_type "${d.trap_type}"`);
          if (typeof d.why_wrong !== 'string' || !d.why_wrong.trim()) {
            fail(`${dCtx}: why_wrong must be non-empty string`);
          } else if (d.why_wrong.length > 120) {
            fail(`${dCtx}: why_wrong exceeds 120 chars (${d.why_wrong.length})`);
          }
        });
      }

      // synonym_register_notes
      if (!isPlainObject(item.synonym_register_notes)) {
        fail(`${ctx}: synonym_register_notes must be an object`);
      } else {
        const notes = item.synonym_register_notes;
        checkAllowedKeys(notes, ALLOWED_NOTES_KEYS, `${ctx}.synonym_register_notes`);
        if (!Array.isArray(notes.synonyms) || notes.synonyms.length < 1) {
          fail(`${ctx}.synonym_register_notes.synonyms: must be non-empty string array`);
        }
        if ('antonyms' in notes && !Array.isArray(notes.antonyms)) {
          fail(`${ctx}.synonym_register_notes.antonyms: must be an array`);
        }
        if (!ENUMS.register.has(notes.register)) {
          fail(`${ctx}.synonym_register_notes.register: invalid register "${notes.register}"`);
        }
        if (typeof notes.usage_note !== 'string' || !notes.usage_note.trim()) {
          fail(`${ctx}.synonym_register_notes.usage_note: must be non-empty string`);
        }
        const hasSummaryTag = Array.isArray(item.paper_tags) && item.paper_tags.includes('P2_Summary_IYOW');
        if (hasSummaryTag && (typeof notes.paraphrase_bridge !== 'string' || !notes.paraphrase_bridge.trim())) {
          fail(`${ctx}: item tagged P2_Summary_IYOW MUST have a non-empty paraphrase_bridge`);
        }
      }

      // uk_spelling_note
      if ('uk_spelling_note' in item) {
        if (item.uk_spelling_note !== null && (typeof item.uk_spelling_note !== 'string' || !item.uk_spelling_note.trim())) {
          fail(`${ctx}: uk_spelling_note must be null or non-empty string`);
        }
        if (typeof item.uk_spelling_note === 'string') ukSpellingNoteCount += 1;
      }
      if (item.category === 'uk_convention' && typeof item.uk_spelling_note !== 'string') {
        fail(`${ctx}: uk_convention item MUST have a non-null uk_spelling_note`);
      }

      // audio
      if ('audio' in item) {
        if (!isPlainObject(item.audio)) {
          fail(`${ctx}: audio must be an object`);
        } else {
          checkAllowedKeys(item.audio, ALLOWED_AUDIO_KEYS, `${ctx}.audio`);
          if (item.audio.uk_asset !== null && typeof item.audio.uk_asset !== 'string') {
            fail(`${ctx}.audio.uk_asset: must be string or null`);
          }
          if (item.audio.tts_fallback_lang !== 'en-GB') {
            fail(`${ctx}.audio.tts_fallback_lang: must be "en-GB"`);
          }
        }
      }

      // license_attribution
      if (!Array.isArray(item.license_attribution) || item.license_attribution.length < 1) {
        fail(`${ctx}: license_attribution must be a non-empty array`);
      } else {
        for (const src of item.license_attribution) {
          if (typeof src !== 'string' || !src.trim()) fail(`${ctx}: empty license_attribution entry`);
          const lower = String(src).toLowerCase();
          for (const bad of FORBIDDEN_SOURCES) {
            if (lower.includes(bad)) {
              fail(`${ctx}: forbidden proprietary/copyleft source "${src}" in license_attribution`);
            }
          }
        }
      }

      // Tally global stats
      posCounts[item.pos] = (posCounts[item.pos] ?? 0) + 1;
      categoryCounts[item.category] = (categoryCounts[item.category] ?? 0) + 1;
      cefrCounts[item.cefr] = (cefrCounts[item.cefr] ?? 0) + 1;
      tierCounts[item.tier] = (tierCounts[item.tier] ?? 0) + 1;
      allItems.push(item);
    });
  }

  // Check >= 4 per present POS
  for (const [pos, count] of Object.entries(posCounts)) {
    if (count < 4) {
      fail(`All packs: POS "${pos}" has only ${count} items (minimum 4 required for same-POS distractors)`);
    }
  }

  // Check all 8 categories covered
  for (const cat of ENUMS.category) {
    if (!categoryCounts[cat]) {
      fail(`All packs: category "${cat}" has 0 items`);
    }
  }
}

// 4. Validate diagnostic.json
const diagnostic = readJson(path.join(DATA_DIR, 'diagnostic.json'), 'diagnostic.json');
const diagBands = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0 };
if (diagnostic) {
  if (diagnostic.version !== 1) fail('diagnostic.json: version must be 1');
  if (!Array.isArray(diagnostic.items) || diagnostic.items.length !== 42) {
    fail(`diagnostic.json: expected 42 items, found ${diagnostic.items?.length ?? 0}`);
  } else {
    const diagIds = new Set();
    const diagWords = new Set();
    const ALLOWED_DIAG_KEYS = new Set([
      'id',
      'band',
      'is_pseudoword',
      'headword',
      'uk_ipa',
      'pos',
      'correct_en',
      'correct_cn',
      'distractors_en',
      'distractors_cn',
    ]);

    diagnostic.items.forEach((d, idx) => {
      const ctx = `diagnostic.json.items[${idx}] (${d?.id ?? 'no-id'})`;
      if (!isPlainObject(d)) {
        fail(`${ctx}: must be an object`);
        return;
      }
      checkAllowedKeys(d, ALLOWED_DIAG_KEYS, ctx);
      for (const req of ALLOWED_DIAG_KEYS) {
        if (!(req in d)) fail(`${ctx}: missing required key "${req}"`);
      }
      if (typeof d.id !== 'string' || !d.id.trim()) fail(`${ctx}: id required`);
      else if (diagIds.has(d.id)) fail(`${ctx}: duplicate id "${d.id}"`);
      else diagIds.add(d.id);

      if (typeof d.headword !== 'string' || !d.headword.trim()) fail(`${ctx}: headword required`);
      else {
        const hw = d.headword.trim().toLowerCase();
        if (diagWords.has(hw)) fail(`${ctx}: duplicate headword "${d.headword}"`);
        diagWords.add(hw);
      }

      if (![0, 1, 2, 3, 4].includes(d.band)) fail(`${ctx}: invalid band "${d.band}"`);
      else diagBands[d.band] += 1;

      if (typeof d.is_pseudoword !== 'boolean') fail(`${ctx}: is_pseudoword must be boolean`);
      if (d.band === 0 && !d.is_pseudoword) fail(`${ctx}: band 0 must have is_pseudoword: true`);
      if (d.band !== 0 && d.is_pseudoword) fail(`${ctx}: band ${d.band} must have is_pseudoword: false`);

      if (typeof d.uk_ipa !== 'string' || !/^\/.+\/$/.test(d.uk_ipa.trim())) {
        fail(`${ctx}: uk_ipa must be wrapped in slashes`);
      }
      if (!ENUMS.pos.has(d.pos)) fail(`${ctx}: invalid pos "${d.pos}"`);
      if (typeof d.correct_en !== 'string' || !d.correct_en.trim()) fail(`${ctx}: correct_en required`);
      if (typeof d.correct_cn !== 'string' || !d.correct_cn.trim()) fail(`${ctx}: correct_cn required`);
      if (!Array.isArray(d.distractors_en) || d.distractors_en.length !== 3) {
        fail(`${ctx}: distractors_en must have exactly 3 items`);
      }
      if (!Array.isArray(d.distractors_cn) || d.distractors_cn.length !== 3) {
        fail(`${ctx}: distractors_cn must have exactly 3 items`);
      }
    });

    const expectedBands = { 0: 4, 1: 8, 2: 12, 3: 10, 4: 8 };
    for (const [b, exp] of Object.entries(expectedBands)) {
      if (diagBands[b] !== exp) {
        fail(`diagnostic.json: band ${b} expected ${exp} items, found ${diagBands[b]}`);
      }
    }
  }
}

// 5. Validate distractor-index.json matches ALL packs
const distIndex = readJson(path.join(DATA_DIR, 'distractor-index.json'), 'distractor-index.json');
if (distIndex && allItems.length > 0) {
  if (distIndex.version !== 1) fail('distractor-index.json: version must be 1');
  const expectedByPos = {};
  const expectedByCategory = {};
  const expectedByTier = {};
  for (const item of allItems) {
    (expectedByPos[item.pos] ??= []).push(item.id);
    (expectedByCategory[item.category] ??= []).push(item.id);
    (expectedByTier[item.tier] ??= []).push(item.id);
  }
  const compareMap = (actual, expected, name) => {
    if (!isPlainObject(actual)) {
      fail(`distractor-index.json.${name}: must be an object`);
      return;
    }
    const aKeys = Object.keys(actual).sort();
    const eKeys = Object.keys(expected).sort();
    if (JSON.stringify(aKeys) !== JSON.stringify(eKeys)) {
      fail(`distractor-index.json.${name}: keys mismatch (got ${aKeys.join(',')}, expected ${eKeys.join(',')})`);
      return;
    }
    for (const k of eKeys) {
      const aSorted = [...actual[k]].sort();
      const eSorted = [...expected[k]].sort();
      if (JSON.stringify(aSorted) !== JSON.stringify(eSorted)) {
        fail(`distractor-index.json.${name}.${k}: IDs mismatch with loaded packs`);
      }
    }
  };
  compareMap(distIndex.byPos, expectedByPos, 'byPos');
  compareMap(distIndex.byCategory, expectedByCategory, 'byCategory');
  compareMap(distIndex.byTier, expectedByTier, 'byTier');
}

// 6. Validate uk-us-variants.json
const variants = readJson(path.join(DATA_DIR, 'uk-us-variants.json'), 'uk-us-variants.json');
let variantCount = 0;
if (variants) {
  if (variants.version !== 1) fail('uk-us-variants.json: version must be 1');
  if (!isPlainObject(variants.usToUk) || Object.keys(variants.usToUk).length < 40) {
    fail('uk-us-variants.json: usToUk must be an object with at least 40 variant mappings');
  } else {
    for (const [us, uk] of Object.entries(variants.usToUk)) {
      variantCount += 1;
      if (us !== us.toLowerCase() || typeof uk !== 'string' || uk !== uk.toLowerCase()) {
        fail(`uk-us-variants.json: entry "${us}" -> "${uk}" must be lowercase strings`);
      }
      if (us === uk) {
        fail(`uk-us-variants.json: redundant identity mapping "${us}" -> "${uk}"`);
      }
    }
  }
}

// 7. Validate audio-manifest.json
const REQUIRE_AUDIO = process.argv.includes('--require-audio');
const audioManifest = readJson(path.join(DATA_DIR, 'audio-manifest.json'), 'audio-manifest.json');
let spriteCount = 0;
let clipCount = 0;
if (audioManifest) {
  if (audioManifest.version !== 1) fail('audio-manifest.json: version must be 1');
  if (!isPlainObject(audioManifest.sprites)) {
    fail('audio-manifest.json: sprites must be an object');
  } else {
    for (const [key, relPath] of Object.entries(audioManifest.sprites)) {
      spriteCount += 1;
      if (typeof relPath !== 'string' || !relPath.trim()) {
        fail(`audio-manifest.json.sprites.${key}: must be a non-empty relative path`);
        continue;
      }
      if (URL_RE.test(relPath)) {
        fail(`audio-manifest.json.sprites.${key}: external URL forbidden`);
      }
      const absSprite = path.resolve(PUBLIC_DIR, relPath);
      if (!fs.existsSync(absSprite)) {
        fail(`audio-manifest.json.sprites.${key}: missing file on disk (${relPath})`);
      }
    }
  }
  if (!isPlainObject(audioManifest.clips)) {
    fail('audio-manifest.json: clips must be an object');
  } else {
    const spriteKeys = new Set(Object.keys(audioManifest.sprites ?? {}));
    for (const [wordId, ref] of Object.entries(audioManifest.clips)) {
      clipCount += 1;
      if (!isPlainObject(ref)) {
        fail(`audio-manifest.json.clips.${wordId}: must be an object`);
        continue;
      }
      if (!spriteKeys.has(ref.sprite)) {
        fail(`audio-manifest.json.clips.${wordId}: references unknown sprite "${ref.sprite}"`);
      }
      if (typeof ref.start !== 'number' || ref.start < 0) {
        fail(`audio-manifest.json.clips.${wordId}: invalid start "${ref.start}"`);
      }
      if (typeof ref.dur !== 'number' || ref.dur <= 0) {
        fail(`audio-manifest.json.clips.${wordId}: invalid dur "${ref.dur}"`);
      }
    }
  }

  if (REQUIRE_AUDIO && Array.isArray(manifest?.packs)) {
    const expectedSprites = [];
    for (const pack of manifest.packs) {
      const prefix = PACK_SPRITE_PREFIX[pack.id] ?? pack.id;
      const chunks = Math.ceil(pack.count / 100);
      for (let i = 1; i <= chunks; i += 1) {
        expectedSprites.push(`${prefix}-${String(i).padStart(2, '0')}`);
      }
    }
    for (const sp of expectedSprites) {
      if (!audioManifest.sprites?.[sp]) {
        fail(`audio-manifest.json (--require-audio): missing required sprite "${sp}"`);
      }
    }
    for (const item of allItems) {
      if (!audioManifest.clips?.[item.id]) {
        fail(`audio-manifest.json (--require-audio): missing clip mapping for "${item.id}"`);
      }
    }
  }
}

// 8. Cross-check zero overlap between all packs and diagnostic.json headwords
if (allItems.length > 0 && Array.isArray(diagnostic?.items)) {
  const diagSet = new Set(diagnostic.items.map((d) => d.headword.trim().toLowerCase()));
  for (const item of allItems) {
    const hw = item.headword.trim().toLowerCase();
    if (diagSet.has(hw)) {
      fail(`Cross-file overlap: "${item.headword}" (${item.id}) appears in both packs and diagnostic.json`);
    }
  }
}

if (errors.length > 0) {
  console.error(`\n[FAIL] Schema validation failed with ${errors.length} error(s):\n`);
  for (const err of errors.slice(0, 60)) {
    console.error(`  - ${err}`);
  }
  if (errors.length > 60) {
    console.error(`  ... and ${errors.length - 60} more error(s).`);
  }
  process.exit(1);
}

console.log('\n[PASS] All Signal-Breaker SG4 data contracts validated successfully!\n');
console.log(`  Total Vocabulary:      ${allItems.length} unique items (${ukSpellingNoteCount} with UK spelling notes)`);
console.log(`  Loaded Packs:          ${packSummary.join(', ')}`);
console.log(`  Tiers:                 ${JSON.stringify(tierCounts)}`);
console.log(`  Categories:            ${JSON.stringify(categoryCounts)}`);
console.log(`  Parts of Speech:       ${JSON.stringify(posCounts)}`);
console.log(`  CEFR Distribution:     ${JSON.stringify(cefrCounts)}`);
console.log(`  diagnostic.json:       42 items (Band0=${diagBands[0]}, Band1=${diagBands[1]}, Band2=${diagBands[2]}, Band3=${diagBands[3]}, Band4=${diagBands[4]})`);
console.log(`  uk-us-variants.json:   ${variantCount} AmE -> BrE mappings`);
console.log(`  audio-manifest.json:   ${spriteCount} sprite(s), ${clipCount} clip(s)${REQUIRE_AUDIO ? ' [audio required]' : ''}`);
console.log(`  distractor-index.json: synchronized across all ${allItems.length} items\n`);
process.exit(0);
