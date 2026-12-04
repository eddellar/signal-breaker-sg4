import { GAME_CONFIG } from '../config';
import type {
  BandDiagnosticSummary,
  DiagnosticDataset,
  DiagnosticItem,
  DiagnosticResponse,
  DiagnosticResult,
  LearnerCard,
  PromptChoice,
  SprintTrack,
  VocabItem,
} from '../types';
import { applyAssumedKnown, createInitialLearnerCard } from './fsrs';

export const DIAGNOSTIC_UNKNOWN_CHOICE_ID = '__unknown__';

function shuffleArray<T>(items: T[], seedOffset = 0): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(((Math.random() + seedOffset) % 1) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Orders the 42 diagnostic items smoothly across Bands 1 -> 4 while interleaving
 * the 4 LexTALE anti-bluff pseudowords evenly throughout the session.
 */
export function buildDiagnosticQueue(dataset: DiagnosticDataset): DiagnosticItem[] {
  const realByBand: Record<1 | 2 | 3 | 4, DiagnosticItem[]> = {
    1: [],
    2: [],
    3: [],
    4: [],
  };
  const pseudowords: DiagnosticItem[] = [];

  for (const item of dataset.items) {
    if (item.is_pseudoword || item.band === 0) {
      pseudowords.push(item);
    } else if (item.band === 1 || item.band === 2 || item.band === 3 || item.band === 4) {
      realByBand[item.band].push(item);
    }
  }

  const orderedReal: DiagnosticItem[] = [
    ...shuffleArray(realByBand[1]),
    ...shuffleArray(realByBand[2]),
    ...shuffleArray(realByBand[3]),
    ...shuffleArray(realByBand[4]),
  ];

  const shuffledPseudo = shuffleArray(pseudowords);
  const queue = [...orderedReal];
  const insertSlots = [5, 15, 26, 35];

  shuffledPseudo.forEach((pw, idx) => {
    const pos = Math.min(queue.length, insertSlots[idx] ?? queue.length);
    queue.splice(pos, 0, pw);
  });

  return queue;
}

/**
 * Generates 4 meaning choices (shuffled) + 5th "Not a real word / Don't know" option.
 * For pseudowords, picking DIAGNOSTIC_UNKNOWN_CHOICE_ID is the honest/correct choice.
 */
export function buildDiagnosticChoices(item: DiagnosticItem): PromptChoice[] {
  const meaningChoices: PromptChoice[] = [
    {
      id: 'correct',
      label: item.correct_en,
      subLabel: item.correct_cn,
      isCorrect: !item.is_pseudoword,
    },
  ];

  const distCount = Math.min(3, item.distractors_en.length);
  for (let i = 0; i < distCount; i++) {
    meaningChoices.push({
      id: `dist_${i}`,
      label: item.distractors_en[i],
      subLabel: item.distractors_cn[i] ?? '',
      isCorrect: false,
    });
  }

  const shuffledMeanings = shuffleArray(meaningChoices);
  shuffledMeanings.push({
    id: DIAGNOSTIC_UNKNOWN_CHOICE_ID,
    label: "Not a real word / Don't know",
    subLabel: '生词 / 非真实单词',
    isCorrect: item.is_pseudoword,
  });

  return shuffledMeanings;
}

export function gradeDiagnosticAnswer(
  item: DiagnosticItem,
  chosenId: string,
  rtMs: number,
): DiagnosticResponse {
  const choseUnknown = chosenId === DIAGNOSTIC_UNKNOWN_CHOICE_ID;
  if (item.is_pseudoword) {
    return {
      itemId: item.id,
      band: 0,
      isPseudoword: true,
      correct: choseUnknown,
      bluffedPseudoword: !choseUnknown,
      rtMs,
    };
  }
  return {
    itemId: item.id,
    band: item.band,
    isPseudoword: false,
    correct: chosenId === 'correct',
    bluffedPseudoword: false,
    rtMs,
  };
}

export function evaluateDiagnostic(
  responses: DiagnosticResponse[],
  now: Date = new Date(),
): DiagnosticResult {
  const buckets: Record<1 | 2 | 3 | 4, DiagnosticResponse[]> = {
    1: [],
    2: [],
    3: [],
    4: [],
  };

  let pseudowordBluffs = 0;
  let pseudowordTotal = 0;

  for (const r of responses) {
    if (r.isPseudoword || r.band === 0) {
      pseudowordTotal += 1;
      if (r.bluffedPseudoword) pseudowordBluffs += 1;
    } else {
      buckets[r.band].push(r);
    }
  }

  const highBluffPenalty = pseudowordBluffs > GAME_CONFIG.diagnostic.maxAllowedPseudowordBluffs;
  const bandScores = {} as Record<1 | 2 | 3 | 4, BandDiagnosticSummary>;
  const assumedKnownBands: (1 | 2 | 3 | 4)[] = [];

  ([1, 2, 3, 4] as const).forEach((band) => {
    const list = buckets[band];
    const total = list.length;
    const correct = list.filter((x) => x.correct).length;
    const accuracy = total > 0 ? correct / total : 0;
    const avgRtMs =
      total > 0 ? Math.round(list.reduce((acc, x) => acc + x.rtMs, 0) / total) : 0;

    // Honesty guard: if learner bluffed >1 pseudoword, only allow Band 1 skip at >=92% accuracy
    const skipped = highBluffPenalty
      ? band === 1 && accuracy >= 0.92 && avgRtMs < GAME_CONFIG.diagnostic.skipAvgRtThresholdMs
      : accuracy >= GAME_CONFIG.diagnostic.skipAccuracyThreshold &&
        avgRtMs < GAME_CONFIG.diagnostic.skipAvgRtThresholdMs;

    bandScores[band] = {
      correct,
      total,
      accuracy: Number(accuracy.toFixed(3)),
      avgRtMs,
      skipped,
    };

    if (skipped) {
      assumedKnownBands.push(band);
    }
  });

  // Track A / B / C placement routing
  let track: SprintTrack = 'B';
  let estimatedCefr: 'B1' | 'B2' | 'C1' = 'B2';

  if (bandScores[1].accuracy < 0.70 || (bandScores[1].accuracy < 0.80 && bandScores[2].accuracy < 0.50)) {
    track = 'A';
    estimatedCefr = 'B1';
  } else if (
    !highBluffPenalty &&
    bandScores[2].accuracy >= 0.80 &&
    bandScores[3].accuracy >= 0.75 &&
    bandScores[4].accuracy >= 0.65
  ) {
    track = 'C';
    estimatedCefr = 'C1';
  } else {
    track = 'B';
    estimatedCefr = 'B2';
  }

  const bluffNote = highBluffPenalty
    ? ` Calibrated conservatively (${pseudowordBluffs}/${pseudowordTotal} bluff traps triggered).`
    : ` Clean honesty check (${pseudowordBluffs}/${pseudowordTotal} bluff traps).`;

  const trackLabel: Record<SprintTrack, string> = {
    A: 'Track A — Foundation Rescue (Focus on core B1/B2 bridges + P0 survival)',
    B: 'Track B — Standard O-Level Sprint (Skip NGSL basics; dive straight into P0 → P1)',
    C: 'Track C — Distinction Polish (Fast-track known basics; prioritise C1 nuance, tone & traps)',
  };

  return {
    completedAt: now.toISOString(),
    track,
    bandScores,
    pseudowordBluffs,
    pseudowordTotal,
    assumedKnownBands,
    estimatedCefr,
    summaryText: `${trackLabel[track]}.${bluffNote}`,
  };
}

/**
 * Applies diagnostic band results onto the learner card map while guaranteeing
 * enough active items remain in the current bank for immediate high-value play.
 */
export function applyDiagnosticToCards(
  result: DiagnosticResult,
  bank: VocabItem[],
  cards: Record<string, LearnerCard>,
  now: Date = new Date(),
): Record<string, LearnerCard> {
  const nextCards: Record<string, LearnerCard> = { ...cards };
  const skipBand1 = result.assumedKnownBands.includes(1);
  const skipBand2 = result.assumedKnownBands.includes(2);

  // Never mark more than 30% of the active bank assumed_known so learners always have rich P0 drills
  const maxAutoSkip = Math.floor(bank.length * 0.30);
  let skippedCount = 0;

  for (const item of bank) {
    const existing = nextCards[item.id];
    if (existing && existing.reviewCount > 0) {
      continue; // Never overwrite words the learner has already actively reviewed
    }

    const isConfusableTrap = item.category === 'confusable_editing' || item.category === 'uk_convention';
    const eligibleForB1Skip = skipBand1 && item.cefr === 'B1' && !isConfusableTrap;
    const eligibleForB2Skip =
      skipBand2 &&
      result.track === 'C' &&
      item.cefr === 'B2' &&
      !isConfusableTrap &&
      item.category !== 'tone_attitude';

    if ((eligibleForB1Skip || eligibleForB2Skip) && skippedCount < maxAutoSkip) {
      const base = existing ?? createInitialLearnerCard(item.id, now);
      nextCards[item.id] = applyAssumedKnown(base, now);
      skippedCount += 1;
    }
  }

  return nextCards;
}

export class DiagnosticSession {
  readonly queue: DiagnosticItem[];
  private index = 0;
  private readonly responses: DiagnosticResponse[] = [];
  private currentStartedAtMs = 0;

  constructor(dataset: DiagnosticDataset) {
    this.queue = buildDiagnosticQueue(dataset);
  }

  get total(): number {
    return this.queue.length;
  }

  get currentIndex(): number {
    return this.index;
  }

  get isComplete(): boolean {
    return this.index >= this.queue.length;
  }

  currentItem(nowMs: number = performance.now()): { item: DiagnosticItem; choices: PromptChoice[] } | null {
    if (this.isComplete) return null;
    this.currentStartedAtMs = nowMs;
    const item = this.queue[this.index];
    return {
      item,
      choices: buildDiagnosticChoices(item),
    };
  }

  submit(chosenId: string, nowMs: number = performance.now()): {
    response: DiagnosticResponse;
    completed: boolean;
    result?: DiagnosticResult;
  } {
    const item = this.queue[this.index];
    const rtMs = Math.max(200, Math.round(nowMs - (this.currentStartedAtMs || nowMs)));
    const response = gradeDiagnosticAnswer(item, chosenId, rtMs);
    this.responses.push(response);
    this.index += 1;

    if (this.isComplete) {
      return {
        response,
        completed: true,
        result: evaluateDiagnostic(this.responses),
      };
    }
    return { response, completed: false };
  }
}
