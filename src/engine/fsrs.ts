import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  Rating,
  State,
  type Card,
  type Grade,
} from 'ts-fsrs';
import { GAME_CONFIG } from '../config';
import type {
  FsrsRatingNum,
  LearnerCard,
  LearnerProfile,
  MasteryStage,
  PromptFormat,
  SerializedFsrsCard,
  SprintMode,
} from '../types';

export function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function serializeFsrsCard(card: Card): SerializedFsrsCard {
  return {
    due: card.due instanceof Date ? card.due.toISOString() : new Date(card.due).toISOString(),
    stability: Number(card.stability.toFixed(4)),
    difficulty: Number(card.difficulty.toFixed(4)),
    elapsed_days: card.elapsed_days,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps ?? 0,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state as 0 | 1 | 2 | 3,
    last_review: card.last_review
      ? (card.last_review instanceof Date ? card.last_review.toISOString() : new Date(card.last_review).toISOString())
      : undefined,
  };
}

export function deserializeFsrsCard(raw: SerializedFsrsCard): Card {
  return {
    due: new Date(raw.due),
    stability: raw.stability,
    difficulty: raw.difficulty,
    elapsed_days: raw.elapsed_days,
    scheduled_days: raw.scheduled_days,
    learning_steps: raw.learning_steps ?? 0,
    reps: raw.reps,
    lapses: raw.lapses,
    state: raw.state as State,
    last_review: raw.last_review ? new Date(raw.last_review) : undefined,
  };
}

export function createInitialLearnerCard(wordId: string, now: Date = new Date()): LearnerCard {
  const empty = createEmptyCard(now);
  return {
    wordId,
    stage: 1,
    stageStreak: 0,
    stage2FormatsCleared: [],
    status: 'new',
    fsrs: serializeFsrsCard(empty),
    avgRtMs: 0,
    reviewCount: 0,
    isLeech: false,
    confusedWith: {},
  };
}

export function computeDaysUntilExam(profile: LearnerProfile, now: Date = new Date()): number {
  if (profile.examDate) {
    const target = new Date(`${profile.examDate}T09:00:00`);
    const diffDays = Math.ceil((target.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
    if (Number.isFinite(diffDays) && diffDays >= 1) {
      return diffDays;
    }
  }
  const start = new Date(`${profile.sprintStartDate}T00:00:00`);
  const totalDays = GAME_CONFIG.fsrs.defaultExamDaysByMode[profile.sprintMode];
  const elapsed = Math.floor((now.getTime() - start.getTime()) / (24 * 60 * 60 * 1000));
  return Math.max(1, totalDays - Math.max(0, elapsed));
}

export function computeMaxIntervalDays(sprintMode: SprintMode, daysUntilExam: number): number {
  const modeCap = sprintMode === '14d' ? 14 : GAME_CONFIG.fsrs.absoluteMaxIntervalDays;
  const horizonCap = Math.floor(daysUntilExam * GAME_CONFIG.fsrs.examHorizonFactor);
  return Math.min(modeCap, Math.max(GAME_CONFIG.fsrs.minMaxIntervalDays, horizonCap));
}

export function createSprintScheduler(profile: LearnerProfile, now: Date = new Date()) {
  const daysUntilExam = computeDaysUntilExam(profile, now);
  const maxInterval = computeMaxIntervalDays(profile.sprintMode, daysUntilExam);
  const requestRetention = GAME_CONFIG.fsrs.retentionByMode[profile.sprintMode];

  const params = generatorParameters({
    request_retention: requestRetention,
    maximum_interval: maxInterval,
    enable_fuzz: true,
    enable_short_term: true,
    learning_steps: ['10m'],
    relearning_steps: ['15m'],
  });

  return {
    scheduler: fsrs(params),
    maxInterval,
    requestRetention,
    daysUntilExam,
  };
}

export interface TelemetryRatingInput {
  correct: boolean;
  rtMs: number;
  timeBudgetMs: number;
  usedHint?: boolean;
  recoveredFromMissInRun?: boolean;
  softUsSpelling?: boolean;
}

export function mapTelemetryToRating(input: TelemetryRatingInput): FsrsRatingNum {
  if (!input.correct) {
    return 1; // Again
  }
  if (input.usedHint || input.recoveredFromMissInRun || input.softUsSpelling) {
    return 2; // Hard
  }
  const ratio = input.rtMs / Math.max(1000, input.timeBudgetMs);
  if (ratio > GAME_CONFIG.implicitGrading.goodRatio) {
    return 2; // Hard
  }
  if (ratio < GAME_CONFIG.implicitGrading.easyRatio && input.rtMs > GAME_CONFIG.timing.antiMashFloorMs) {
    return 4; // Easy
  }
  return 3; // Good
}

export function getCardRetrievability(
  card: LearnerCard,
  profile: LearnerProfile,
  now: Date = new Date(),
): number {
  if (card.status === 'new' || card.fsrs.reps === 0) {
    return 0;
  }
  const { scheduler } = createSprintScheduler(profile, now);
  const raw = deserializeFsrsCard(card.fsrs);
  const r = scheduler.get_retrievability(raw, now, false);
  return typeof r === 'number' && Number.isFinite(r) ? r : 0;
}

export function isCardDue(card: LearnerCard, now: Date = new Date()): boolean {
  if (card.status === 'new' || card.status === 'assumed_known') {
    return false;
  }
  if (card.status === 'skip_pending_verify') {
    return true;
  }
  return new Date(card.fsrs.due).getTime() <= now.getTime();
}

export interface ReviewUpdateOptions {
  profile: LearnerProfile;
  rating: FsrsRatingNum;
  rtMs: number;
  format: PromptFormat;
  now?: Date;
  velocityFastTrack?: boolean;
}

export interface ReviewUpdateResult {
  card: LearnerCard;
  stagePromotedTo?: MasteryStage;
  examLockedNow: boolean;
}

export function reviewLearnerCard(
  existing: LearnerCard,
  options: ReviewUpdateOptions,
): ReviewUpdateResult {
  const now = options.now ?? new Date();
  const { scheduler, maxInterval } = createSprintScheduler(options.profile, now);
  const gradeMap: Record<FsrsRatingNum, Grade> = {
    1: Rating.Again,
    2: Rating.Hard,
    3: Rating.Good,
    4: Rating.Easy,
  };

  const fsrsInput = deserializeFsrsCard(existing.fsrs);
  const nextResult = scheduler.next(fsrsInput, now, gradeMap[options.rating]);
  const updatedFsrs = serializeFsrsCard(nextResult.card);

  const prevCount = existing.reviewCount;
  const avgRtMs =
    prevCount === 0
      ? Math.round(options.rtMs)
      : Math.round((existing.avgRtMs * prevCount + options.rtMs) / (prevCount + 1));

  const nextCard: LearnerCard = {
    ...existing,
    fsrs: updatedFsrs,
    avgRtMs,
    reviewCount: prevCount + 1,
    firstSeenDate: existing.firstSeenDate ?? toIsoDate(now),
    lastReviewedAt: now.toISOString(),
    stage2FormatsCleared: [...existing.stage2FormatsCleared],
    confusedWith: { ...existing.confusedWith },
  };

  if (nextCard.fsrs.lapses >= GAME_CONFIG.quarantine.leechLifetimeLapseThreshold) {
    nextCard.isLeech = true;
  }

  let stagePromotedTo: MasteryStage | undefined;
  let examLockedNow = false;

  // Handle inline-skip verification result first
  if (existing.status === 'skip_pending_verify') {
    if (options.rating >= 3) {
      return {
        card: applyVerifiedSkipPass(nextCard, now),
        examLockedNow: false,
      };
    }
    nextCard.stage = 1;
    nextCard.stageStreak = 0;
    nextCard.status = 'learning';
    return { card: nextCard, examLockedNow: false };
  }

  // Handle lapses / Again
  if (options.rating === 1) {
    nextCard.stageStreak = 0;
    nextCard.status = 'learning';
    return { card: nextCard, examLockedNow: false };
  }

  // Velocity Fast-Track on brand-new Stage 1 word (<1.8s, first contact)
  if (options.velocityFastTrack && existing.stage === 1 && existing.reviewCount === 0) {
    nextCard.stage = 2;
    nextCard.stageStreak = 0;
    nextCard.status = 'review';
    const minS = Math.min(maxInterval, GAME_CONFIG.fsrs.fastTrackInitialStabilityDays);
    if (nextCard.fsrs.stability < minS) {
      nextCard.fsrs.stability = minS;
      const dueDate = new Date(now.getTime() + Math.max(1, Math.round(minS * 0.5)) * 86400_000);
      nextCard.fsrs.due = dueDate.toISOString();
    }
    return { card: nextCard, stagePromotedTo: 2, examLockedNow: false };
  }

  // Stage progression logic (requires Good=3 or Easy=4 to advance streak)
  if (options.rating >= 3) {
    nextCard.stageStreak = existing.stageStreak + 1;

    if (existing.stage === 1) {
      const prevGoodMs = existing.lastStage1GoodAt ? new Date(existing.lastStage1GoodAt).getTime() : 0;
      const hasInterSessionGap =
        prevGoodMs > 0 && now.getTime() - prevGoodMs >= GAME_CONFIG.fsrs.stage1InterSessionGapMs;
      const isReflexiveDouble = options.rating === 4 && nextCard.stageStreak >= 2;

      if (nextCard.stageStreak >= 2 && (hasInterSessionGap || isReflexiveDouble || nextCard.reviewCount >= 3)) {
        nextCard.stage = 2;
        nextCard.stageStreak = 0;
        stagePromotedTo = 2;
      }
      nextCard.lastStage1GoodAt = now.toISOString();
    } else if (existing.stage === 2) {
      const subCode = options.format.slice(0, 2); // '2A', '2B', '2C'
      if (subCode.startsWith('2') && !nextCard.stage2FormatsCleared.includes(subCode)) {
        nextCard.stage2FormatsCleared.push(subCode);
      }
      const stabilityReady = nextCard.fsrs.stability >= GAME_CONFIG.fsrs.stage2MinStabilityDays;
      if (
        nextCard.stageStreak >= 2 &&
        (nextCard.stage2FormatsCleared.length >= 2 || nextCard.stageStreak >= 3) &&
        (stabilityReady || options.rating === 4)
      ) {
        nextCard.stage = 3;
        nextCard.stageStreak = 0;
        stagePromotedTo = 3;
      }
    } else if (existing.stage === 3) {
      const examLockThreshold = Math.min(GAME_CONFIG.fsrs.examLockedStabilityDays, maxInterval);
      if (
        nextCard.fsrs.stability >= examLockThreshold ||
        (nextCard.stageStreak >= 2 && nextCard.fsrs.stability >= Math.min(7, maxInterval))
      ) {
        if (existing.status !== 'exam_locked') {
          examLockedNow = true;
        }
        nextCard.status = 'exam_locked';
      }
    }
  } else {
    // Hard keeps stage stable without advancing promotion streak
    nextCard.stageStreak = Math.max(0, existing.stageStreak);
  }

  if (nextCard.status !== 'exam_locked') {
    nextCard.status = nextCard.fsrs.state === State.Review ? 'review' : 'learning';
  }

  return { card: nextCard, stagePromotedTo, examLockedNow };
}

export function applySkipPendingVerify(card: LearnerCard, now: Date = new Date()): LearnerCard {
  return {
    ...card,
    stage: 2,
    status: 'skip_pending_verify',
    lastReviewedAt: now.toISOString(),
    fsrs: {
      ...card.fsrs,
      due: now.toISOString(),
    },
  };
}

export function applyVerifiedSkipPass(card: LearnerCard, now: Date = new Date()): LearnerCard {
  const days = GAME_CONFIG.fsrs.verifiedSkipStabilityDays;
  const due = new Date(now.getTime() + days * 86400_000);
  return {
    ...card,
    stage: 3,
    status: 'assumed_known',
    lastReviewedAt: now.toISOString(),
    fsrs: {
      ...card.fsrs,
      stability: Math.max(card.fsrs.stability, days),
      scheduled_days: days,
      state: State.Review as 2,
      due: due.toISOString(),
      last_review: now.toISOString(),
    },
  };
}

export function applyAssumedKnown(card: LearnerCard, now: Date = new Date()): LearnerCard {
  const days = 14;
  const due = new Date(now.getTime() + days * 86400_000);
  return {
    ...card,
    stage: 2,
    status: 'assumed_known',
    fsrs: {
      ...card.fsrs,
      stability: Math.max(card.fsrs.stability, days),
      scheduled_days: days,
      state: State.Review as 2,
      due: due.toISOString(),
    },
  };
}

export function computeDailyNewAllowance(profile: LearnerProfile, dueNowCount: number): number {
  const base = profile.dailyNewTarget || GAME_CONFIG.sprint.dailyNewTargetByMode[profile.sprintMode];
  if (dueNowCount > GAME_CONFIG.sprint.hardThrottleDueThreshold) {
    return GAME_CONFIG.sprint.hardThrottleMinNew;
  }
  if (dueNowCount > GAME_CONFIG.sprint.softThrottleDueThreshold) {
    const excess = dueNowCount - GAME_CONFIG.sprint.softThrottleDueThreshold;
    return Math.max(GAME_CONFIG.sprint.softThrottleMinNew, Math.floor(base - excess * 0.5));
  }
  return base;
}
