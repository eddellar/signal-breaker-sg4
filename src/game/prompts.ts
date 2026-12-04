import { GAME_CONFIG } from '../config';
import { buildPrefixMask, generateLetterTiles } from '../engine/bre-spelling';
import type { DistractorEngine } from '../engine/distractor';
import type {
  ActiveRelicState,
  GamePrompt,
  LearnerCard,
  MasteryStage,
  PromptFormat,
  VocabItem,
  WaveKind,
} from '../types';
import { getRelicBonusTimerMs, tryConsumeRootLens } from './relics';

let promptCounter = 0;

function nextPromptUid(wordId: string): string {
  promptCounter += 1;
  return `p_${promptCounter}_${wordId}`;
}

export interface ParaphraseBridgeParts {
  plainPhrase: string;
  targetPhrase: string;
}

export function parseParaphraseBridge(bridge?: string): ParaphraseBridgeParts | null {
  if (!bridge) return null;
  const parts = bridge.split(/→|->/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  return {
    plainPhrase: parts[0],
    targetPhrase: parts[1],
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildCollocationBlank(item: VocabItem): { blanked: string; expected: string } | null {
  if (!item.collocations || item.collocations.length === 0) return null;

  const headLower = item.headword.toLowerCase();
  const baseStem = headLower.length >= 6 ? headLower.slice(0, headLower.length - 1) : headLower;

  for (const col of item.collocations) {
    const exactRe = new RegExp(`\\b${escapeRegExp(item.headword)}\\b`, 'i');
    const exactMatch = col.match(exactRe);
    if (exactMatch) {
      return {
        blanked: col.replace(exactRe, '____'),
        expected: exactMatch[0],
      };
    }
    if (baseStem.length >= 4 && !headLower.includes(' ')) {
      const stemRe = new RegExp(`\\b${escapeRegExp(baseStem)}[a-z]*\\b`, 'i');
      const stemMatch = col.match(stemRe);
      if (stemMatch) {
        return {
          blanked: col.replace(stemRe, '____'),
          expected: stemMatch[0],
        };
      }
    }
  }
  return null;
}

export interface PromptBuildOptions {
  item: VocabItem;
  card?: LearnerCard;
  stage: MasteryStage;
  format: PromptFormat;
  wave: WaveKind;
  distractors: DistractorEngine;
  muted: boolean;
  showCnGlossInStage2: boolean;
  activeRelic: ActiveRelicState | null;
  isQuarantineRetry?: boolean;
  quarantineStep?: 1 | 2 | 3;
  isSkipVerification?: boolean;
  isProbe?: boolean;
}

/**
 * Selects an appropriate sub-format for a target stage, rotating variants across
 * reviews and quarantine retries while respecting mute status and optional schema fields.
 */
export function choosePromptFormat(
  item: VocabItem,
  stage: MasteryStage,
  opts: {
    muted: boolean;
    preferAudio?: boolean;
    preferBossFormat?: boolean;
    quarantineStep?: 1 | 2 | 3;
    clearedStage2?: string[];
  },
): PromptFormat {
  if (stage === 1) {
    if (!opts.muted && (opts.preferAudio || opts.quarantineStep === 2)) {
      return '1B_audio';
    }
    return '1A_recog';
  }

  if (stage === 2) {
    const cleared = new Set(opts.clearedStage2 ?? []);
    const hasBridge = Boolean(parseParaphraseBridge(item.synonym_register_notes.paraphrase_bridge));
    const hasCollocation = Boolean(buildCollocationBlank(item));
    const candidates: PromptFormat[] = ['2A_cloze'];
    if (hasBridge || item.synonym_register_notes.synonyms.length > 0) {
      candidates.push('2B_iyow');
    }
    if (hasCollocation) {
      candidates.push('2C_collocation');
    }

    // Prioritize a Stage 2 format the learner hasn't cleared yet
    const uncleared = candidates.filter((c) => !cleared.has(c.slice(0, 2)));
    const pool = uncleared.length > 0 ? uncleared : candidates;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // Stage 3: Boss / Active production & nuance traps
  const hasBridge = Boolean(parseParaphraseBridge(item.synonym_register_notes.paraphrase_bridge));
  const hasRichConfusables = item.confusable_distractors.length >= 3;

  if (opts.preferBossFormat) {
    const roll = Math.random();
    if (roll < 0.45) return '3A_typing';
    if (roll < 0.78 && hasRichConfusables) return '3B_nuance';
    if (hasBridge) return '3C_summary';
    return '3A_typing';
  }

  if (opts.quarantineStep === 3) {
    return hasRichConfusables ? '3B_nuance' : '3A_typing';
  }

  return hasRichConfusables && Math.random() < 0.45 ? '3B_nuance' : '3A_typing';
}

export function buildGamePrompt(opts: PromptBuildOptions): GamePrompt {
  const { item, card, wave, distractors, activeRelic } = opts;

  // Never trap a muted commuter on an audio-only prompt
  let format: PromptFormat = opts.format;
  if (format === '1B_audio' && opts.muted) {
    format = '1A_recog';
  }

  const stage: MasteryStage = format.startsWith('1') ? 1 : format.startsWith('2') ? 2 : 3;
  const baseBudget = GAME_CONFIG.promptBudgetsMs[format];
  const bonusMs = getRelicBonusTimerMs(activeRelic, stage);
  const timeBudgetMs = baseBudget + bonusMs;

  let rootHint: string | undefined;
  if (
    item.word_family &&
    item.word_family.length > 0 &&
    tryConsumeRootLens(activeRelic, stage)
  ) {
    rootHint = `Root Lens: ${item.word_family.slice(0, 3).join(' · ')}`;
  }

  const badgePrefix = opts.isQuarantineRetry
    ? opts.quarantineStep === 3
      ? 'BOSS REDEMPTION'
      : opts.quarantineStep === 2
        ? 'QUARANTINE +2m'
        : 'QUARANTINE +30s'
    : opts.isSkipVerification
      ? 'SKIP VERIFICATION'
      : opts.isProbe
        ? 'RETENTION PROBE'
        : `STAGE ${stage}`;

  // Stage 1A: Visual + UK Audio -> Meaning
  if (format === '1A_recog') {
    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 1,
      format,
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · RECOGNITION`,
      instruction: 'Lock the exact meaning',
      stemPrimary: item.headword,
      stemSecondary: `${item.uk_ipa}  ·  ${item.pos}`,
      audioOnly: false,
      inputMode: 'choice',
      choices: distractors.buildStage1MeaningChoices(item, card),
    };
  }

  // Stage 1B: UK Audio-Only -> Word (Paper 3 Listening)
  if (format === '1B_audio') {
    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 1,
      format,
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · UK LISTENING`,
      instruction: 'Listen to the British pronunciation and lock the word (R to replay)',
      stemPrimary: 'UK Audio Signal Incoming',
      stemSecondary: `${item.pos}  ·  ${item.cn_gloss}`,
      audioOnly: true,
      inputMode: 'choice',
      choices: distractors.buildStage1AudioWordChoices(item, card),
    };
  }

  // Stage 2C: Collocation Lock (fallback safely to 2A_cloze if no matchable collocation)
  if (format === '2C_collocation') {
    const col = buildCollocationBlank(item);
    if (col) {
      return {
        uid: nextPromptUid(item.id),
        wordId: item.id,
        item,
        stage: 2,
        format: '2C_collocation',
        wave,
        isQuarantineRetry: Boolean(opts.isQuarantineRetry),
        quarantineStep: opts.quarantineStep,
        isSkipVerification: opts.isSkipVerification,
        isProbe: opts.isProbe,
        timeBudgetMs,
        badgeText: `${badgePrefix} · COLLOCATION LOCK`,
        instruction: 'Complete the natural O-Level collocation',
        stemPrimary: `"${col.blanked}"`,
        stemSecondary: opts.showCnGlossInStage2
          ? `${item.en_definition} (${item.cn_gloss})`
          : item.en_definition,
        cnCue: opts.showCnGlossInStage2 ? item.cn_gloss : undefined,
        inputMode: 'choice',
        choices: distractors.buildContextualWordChoices(item, col.expected, card, false),
        rootHint,
      };
    }
    format = '2A_cloze';
  }

  // Stage 2B: Paper 2 IYOW Paraphrase
  if (format === '2B_iyow') {
    const bridge = parseParaphraseBridge(item.synonym_register_notes.paraphrase_bridge);
    const stemPrimary = bridge
      ? `"${bridge.plainPhrase}"`
      : item.en_definition;
    const correctLabel = bridge
      ? item.headword
      : (item.synonym_register_notes.synonyms[0] ?? item.headword);
    const instruction = bridge
      ? 'Paper 2 IYOW / Summary — upgrade this phrasing cleanly'
      : `Paper 2 IYOW — pick the closest tone-matched word (${item.synonym_register_notes.register.replace(/_/g, ' ')})`;

    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 2,
      format: '2B_iyow',
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · PAPER 2 IYOW`,
      instruction,
      stemPrimary,
      stemSecondary: opts.showCnGlossInStage2
        ? `${item.cn_gloss}  ·  ${item.pos}`
        : `${item.pos}  ·  ${item.synonym_register_notes.register.replace(/_/g, ' ')}`,
      cnCue: opts.showCnGlossInStage2 ? item.cn_gloss : undefined,
      inputMode: 'choice',
      choices: distractors.buildIyowParaphraseChoices(item, correctLabel, card),
      rootHint,
    };
  }

  // Stage 2A: Contextual Cloze
  if (format === '2A_cloze') {
    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 2,
      format: '2A_cloze',
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · CONTEXT SHIELD`,
      instruction: 'Choose the precise word fitting context & collocation',
      stemPrimary: item.olevel_cloze.sentence,
      stemSecondary: opts.showCnGlossInStage2 ? `${item.cn_gloss}  ·  ${item.pos}` : item.pos,
      cnCue: opts.showCnGlossInStage2 ? item.cn_gloss : undefined,
      inputMode: 'choice',
      choices: distractors.buildContextualWordChoices(item, item.olevel_cloze.answer, card, false),
      rootHint,
    };
  }

  // Stage 3B: Boss Nuance & Register Trap
  if (format === '3B_nuance') {
    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 3,
      format: '3B_nuance',
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · NUANCE TRAP`,
      instruction: 'Examiner Trap — discriminate the exact nuance & register',
      stemPrimary: item.olevel_cloze.sentence,
      stemSecondary: `${item.en_definition}`,
      inputMode: 'choice',
      choices: distractors.buildContextualWordChoices(item, item.olevel_cloze.answer, card, true),
      rootHint,
    };
  }

  // Stage 3C: Paper 2 80-Word Summary Compression (active recall)
  if (format === '3C_summary') {
    const bridge = parseParaphraseBridge(item.synonym_register_notes.paraphrase_bridge);
    const expected = item.headword;
    return {
      uid: nextPromptUid(item.id),
      wordId: item.id,
      item,
      stage: 3,
      format: '3C_summary',
      wave,
      isQuarantineRetry: Boolean(opts.isQuarantineRetry),
      quarantineStep: opts.quarantineStep,
      isSkipVerification: opts.isSkipVerification,
      isProbe: opts.isProbe,
      timeBudgetMs,
      badgeText: `${badgePrefix} · SUMMARY COMPRESS`,
      instruction: 'Compress this phrase into 1 concise O-Level UK-spelled term',
      stemPrimary: bridge ? `"${bridge.plainPhrase}"` : item.en_definition,
      stemSecondary: `${item.cn_gloss}  ·  ${item.pos}`,
      inputMode: 'production',
      expectedAnswer: expected,
      acceptedForms: Array.from(new Set([expected, item.olevel_cloze.answer, ...item.olevel_cloze.accepted_forms])),
      prefixMask: buildPrefixMask(expected),
      letterTiles: generateLetterTiles(expected),
      cnCue: item.cn_gloss,
      rootHint,
    };
  }

  // Stage 3A: Prefix-Scaffolded Active Production (BrE spelling enforced)
  const expected = item.olevel_cloze.answer || item.headword;
  return {
    uid: nextPromptUid(item.id),
    wordId: item.id,
    item,
    stage: 3,
    format: '3A_typing',
    wave,
    isQuarantineRetry: Boolean(opts.isQuarantineRetry),
    quarantineStep: opts.quarantineStep,
    isSkipVerification: opts.isSkipVerification,
    isProbe: opts.isProbe,
    timeBudgetMs,
    badgeText: `${badgePrefix} · ACTIVE PRODUCTION`,
    instruction: 'Type or tap tiles to produce the exact UK-spelled word',
    stemPrimary: item.olevel_cloze.sentence,
    stemSecondary: `${item.en_definition}`,
    inputMode: 'production',
    expectedAnswer: expected,
    acceptedForms: Array.from(new Set([expected, item.headword, ...item.olevel_cloze.accepted_forms])),
    prefixMask: buildPrefixMask(expected),
    letterTiles: generateLetterTiles(expected),
    cnCue: item.cn_gloss,
    rootHint,
  };
}

/**
 * Live-updates Stage 2 Chinese gloss hints on an active GamePrompt when the learner
 * toggles `CN Hints: ON/OFF` mid-run without altering choices, UID, or timer state.
 */
export function refreshPromptCnHint(
  prompt: GamePrompt,
  showCnGlossInStage2: boolean,
): GamePrompt {
  if (prompt.stage !== 2) return prompt;
  const item = prompt.item;
  if (prompt.format === '2C_collocation') {
    return {
      ...prompt,
      stemSecondary: showCnGlossInStage2
        ? `${item.en_definition} (${item.cn_gloss})`
        : item.en_definition,
      cnCue: showCnGlossInStage2 ? item.cn_gloss : undefined,
    };
  }
  if (prompt.format === '2B_iyow') {
    return {
      ...prompt,
      stemSecondary: showCnGlossInStage2
        ? `${item.cn_gloss}  ·  ${item.pos}`
        : `${item.pos}  ·  ${item.synonym_register_notes.register.replace(/_/g, ' ')}`,
      cnCue: showCnGlossInStage2 ? item.cn_gloss : undefined,
    };
  }
  return {
    ...prompt,
    stemSecondary: showCnGlossInStage2 ? `${item.cn_gloss}  ·  ${item.pos}` : item.pos,
    cnCue: showCnGlossInStage2 ? item.cn_gloss : undefined,
  };
}
