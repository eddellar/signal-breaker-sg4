import type { SoftUsSpellingWarning, UkUsVariantsData, VocabItem } from '../types';

export function normalizeSpellInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/\s+/g, ' ');
}

/**
 * Algorithmic fallback converting common American English suffixes/stems
 * to Standard British / Singapore English so Stage 3 triggers a gentle nudge
 * rather than falsely penalising memory recall.
 */
function convertUsToUkHeuristic(word: string): string[] {
  const candidates = new Set<string>();
  const add = (s: string) => {
    if (s !== word) candidates.add(s);
  };

  if (word.includes('skeptic')) add(word.replace(/skeptic/g, 'sceptic'));
  if (word.includes('program') && !word.includes('programme')) {
    add(word.replace(/program\b/g, 'programme').replace(/programs\b/g, 'programmes'));
  }
  if (word.includes('defense')) add(word.replace(/defense/g, 'defence'));
  if (word.includes('offense')) add(word.replace(/offense/g, 'offence'));
  if (word.includes('behavior')) add(word.replace(/behavior/g, 'behaviour'));
  if (word.includes('endeavor')) add(word.replace(/endeavor/g, 'endeavour'));
  if (word.includes('harbor')) add(word.replace(/harbor/g, 'harbour'));
  if (word.includes('favor')) add(word.replace(/favor/g, 'favour'));
  if (word.includes('labor')) add(word.replace(/labor/g, 'labour'));
  if (word.includes('vigor')) add(word.replace(/vigor/g, 'vigour'));
  if (word.includes('rigor')) add(word.replace(/rigor/g, 'rigour'));
  if (word.includes('center')) add(word.replace(/center/g, 'centre'));
  if (word.includes('maneuver')) add(word.replace(/maneuver/g, 'manoeuvre'));
  if (word.includes('judgment')) add(word.replace(/judgment/g, 'judgement'));

  if (/ize(s|d)?$/.test(word)) add(word.replace(/ize(s|d)?$/, 'ise$1'));
  if (/izing$/.test(word)) add(word.replace(/izing$/, 'ising'));
  if (/ization(s)?$/.test(word)) add(word.replace(/ization(s)?$/, 'isation$1'));
  if (/yze(s|d)?$/.test(word)) add(word.replace(/yze(s|d)?$/, 'yse$1'));
  if (/yzing$/.test(word)) add(word.replace(/yzing$/, 'ysing'));
  if (/eled$/.test(word)) add(word.replace(/eled$/, 'elled'));
  if (/eling$/.test(word)) add(word.replace(/eling$/, 'elling'));

  return Array.from(candidates);
}

export interface SpellingCheckResult {
  exactMatch: boolean;
  softUsWarning?: SoftUsSpellingWarning;
  canonicalAnswer: string;
}

export function checkSpellingAttempt(
  rawInput: string,
  item: VocabItem,
  expectedAnswer: string,
  acceptedForms: string[],
  ukUsData?: UkUsVariantsData,
): SpellingCheckResult {
  const input = normalizeSpellInput(rawInput);
  const canonical = normalizeSpellInput(expectedAnswer);
  const validSet = new Set<string>([
    canonical,
    normalizeSpellInput(item.headword),
    ...acceptedForms.map(normalizeSpellInput),
  ]);

  if (validSet.has(input)) {
    return { exactMatch: true, canonicalAnswer: expectedAnswer };
  }

  // Check explicit uk-us-variants.json map first (word-level or multi-word token replacement)
  const usMap = ukUsData?.usToUk ?? {};
  const directMapped = usMap[input];
  if (directMapped && validSet.has(normalizeSpellInput(directMapped))) {
    return {
      exactMatch: false,
      canonicalAnswer: expectedAnswer,
      softUsWarning: {
        entered: rawInput.trim(),
        expectedUk: expectedAnswer,
        note:
          item.uk_spelling_note ??
          `SG/O-Level UK standard: "${expectedAnswer}" (US "${rawInput.trim()}" only accepted if 100% consistent across a script).`,
      },
    };
  }

  // Token-by-token replacement for multi-word expressions + algorithmic BrE heuristic
  const tokens = input.split(' ');
  const mappedTokens = tokens.map((tok) => usMap[tok] ?? convertUsToUkHeuristic(tok)[0] ?? tok);
  const tokenConverted = mappedTokens.join(' ');
  if (tokenConverted !== input && validSet.has(tokenConverted)) {
    return {
      exactMatch: false,
      canonicalAnswer: expectedAnswer,
      softUsWarning: {
        entered: rawInput.trim(),
        expectedUk: expectedAnswer,
        note:
          item.uk_spelling_note ??
          `SG/O-Level UK standard: "${expectedAnswer}" — avoid mixing US/UK spelling in Paper 1.`,
      },
    };
  }

  for (const h of convertUsToUkHeuristic(input)) {
    if (validSet.has(h)) {
      return {
        exactMatch: false,
        canonicalAnswer: expectedAnswer,
        softUsWarning: {
          entered: rawInput.trim(),
          expectedUk: expectedAnswer,
          note:
            item.uk_spelling_note ??
            `SG/O-Level UK standard: "${expectedAnswer}" — avoid mixing US/UK spelling in Paper 1.`,
        },
      };
    }
  }

  return { exactMatch: false, canonicalAnswer: expectedAnswer };
}

/**
 * Produces a clean prefix-scaffolded mask for Stage 3 active recall.
 * Example: "mitigate" -> "m i _ _ _ _ _ e", "stems from" -> "s t _ _ _   f _ _ _"
 */
export function buildPrefixMask(answer: string): string {
  const words = answer.trim().split(/\s+/);
  return words
    .map((word) => {
      const chars = Array.from(word);
      const len = chars.length;
      if (len <= 2) {
        return chars.map((c, idx) => (idx === 0 ? c : '_')).join(' ');
      }
      const revealPrefix = len >= 6 ? 2 : 1;
      const revealSuffix = len >= 8 ? 1 : 0;
      return chars
        .map((c, idx) => {
          if (c === '-' || c === "'") return c;
          if (idx < revealPrefix) return c;
          if (revealSuffix > 0 && idx >= len - revealSuffix) return c;
          return '_';
        })
        .join(' ');
    })
    .join('   ');
}

const DISTRACTOR_SYLLABLES = [
  'ti', 're', 'al', 'en', 'in', 'ex', 'de', 'co', 'pro', 'pre', 'sub', 'con',
  'ly', 'ed', 'ing', 'ous', 'ive', 'ate', 'ise', 'ment', 'tion', 'ance', 'ent',
  'ver', 'per', 'dis', 'mis', 'un', 'il', 'im', 'ac', 'ad', 'ob', 'tra',
];

/**
 * Splits a target answer into 3-6 rapid tap tiles (preserving spaces on multi-word chunks)
 * plus 2 plausible syllable distractors for one-handed mobile Stage 3 recall.
 */
export function generateLetterTiles(answer: string): string[] {
  const clean = answer.trim().toLowerCase();
  const chunks: string[] = [];
  const words = clean.split(/\s+/);

  for (let wIdx = 0; wIdx < words.length; wIdx++) {
    const word = words[wIdx];
    const prefixSpace = wIdx > 0 ? ' ' : '';

    if (word.length <= 4) {
      chunks.push(prefixSpace + word);
      continue;
    }

    const targetParts = word.length >= 10 ? 4 : word.length >= 7 ? 3 : 2;
    const baseSize = Math.floor(word.length / targetParts);
    let cursor = 0;
    for (let p = 0; p < targetParts; p++) {
      const isLast = p === targetParts - 1;
      const size = isLast ? word.length - cursor : baseSize + (p === 0 && word.length % targetParts > 0 ? 1 : 0);
      const slice = word.slice(cursor, cursor + size);
      chunks.push((p === 0 ? prefixSpace : '') + slice);
      cursor += size;
    }
  }

  // Add 2 plausible non-duplicate distractor tiles
  const used = new Set(chunks.map((c) => c.trim()));
  const distractorPool = DISTRACTOR_SYLLABLES.filter((s) => !used.has(s));
  const pickedDistractors: string[] = [];
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = (hash * 31 + clean.charCodeAt(i)) >>> 0;

  for (let k = 0; k < 2 && distractorPool.length > 0; k++) {
    const idx = (hash + k * 7) % distractorPool.length;
    const tile = distractorPool.splice(idx, 1)[0];
    pickedDistractors.push(tile);
  }

  const combined = [...chunks, ...pickedDistractors];
  for (let i = combined.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined;
}
