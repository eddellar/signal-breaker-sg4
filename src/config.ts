// Single central tuning object for Signal-Breaker SG4
// Follows OpenGame single-config ergonomics and vocab-game-mechanics.md latency budgets

import type { MasteryStage, PriorityTier, PromptFormat, SprintMode, SprintTrack } from './types';

export const GAME_CONFIG = {
  version: '0.3.0',
  appVersion: '0.3.0',
  fixedPort: 4175,

  // Micro-feedback timing budgets (ms) — 80/20 cognitive bandwidth law
  timing: {
    hitAdvanceMs: 260,
    missPauseMs: 850,
    missEarlySkipGuardMs: 450,
    leechCardMinMs: 2000,
    relicDraftTimeoutMs: 5000,
    antiMashFloorMs: 450,
    velocityFastTrackStage1Ms: 1800,
    velocityFastTrackStage2Ms: 3000,
  },

  // Per-prompt time budgets (ms)
  promptBudgetsMs: {
    '1A_recog': 5000,
    '1B_audio': 5500,
    '2A_cloze': 8500,
    '2B_iyow': 8500,
    '2C_collocation': 7500,
    '3A_typing': 12500,
    '3B_nuance': 9000,
    '3C_summary': 12000,
  } as Record<PromptFormat, number>,

  // Implicit telemetry-to-FSRS rating thresholds (fraction of prompt timeBudgetMs)
  implicitGrading: {
    easyRatio: 0.35,
    goodRatio: 0.70,
  },

  // FSRS-5 sprint scheduler parameters
  fsrs: {
    retentionByMode: {
      '14d': 0.92,
      '30d': 0.90,
    } as Record<SprintMode, number>,
    defaultExamDaysByMode: {
      '14d': 14,
      '30d': 30,
    } as Record<SprintMode, number>,
    minMaxIntervalDays: 5,
    absoluteMaxIntervalDays: 30,
    examHorizonFactor: 0.7,
    examLockedStabilityDays: 14,
    stage2MinStabilityDays: 3,
    stage1InterSessionGapMs: 4 * 60 * 60 * 1000, // 4 hours
    fastTrackInitialStabilityDays: 8,
    verifiedSkipStabilityDays: 21,
  },

  // Daily sprint pacing & overload throttle (reconciled in integration-blueprint.md §3.2)
  sprint: {
    dailyNewTargetByMode: {
      '14d': 45,
      '30d': 47,
    } as Record<SprintMode, number>,
    softThrottleDueThreshold: 150,
    hardThrottleDueThreshold: 180,
    softThrottleMinNew: 15,
    hardThrottleMinNew: 10,
    runMix: {
      dueRatio: 0.70,
      newRatio: 0.25,
      probeRatio: 0.05,
    },
    tierOrderByTrack: {
      A: ['Bridge', 'P0', 'P1', 'P2'],
      B: ['P0', 'P1', 'P2'],
      C: ['P1', 'P2', 'P0'],
    } as Record<SprintTrack, PriorityTier[]>,
  },

  // 4-Wave Signal-Breaker run structure (~40-48 retrievals in ~3.5-4.5 min -> 10-13 ARPM)
  waves: {
    wave1SignalSweepCount: 13,
    wave2ContextShieldCount: 10,
    wave3MixedOverdriveCount: 10,
    wave4BossStrikesCount: 4,
    audioOnlyRatioInWave1: 0.2,
  },

  // Intra-session Quarantine expanding micro-spacing
  quarantine: {
    step1MinPrompts: 3,
    step1MaxPrompts: 4,
    step1DelayMs: 28_000,
    step2MinPrompts: 12,
    step2MaxPrompts: 15,
    step2DelayMs: 105_000,
    leechRunMissThreshold: 3,
    leechLifetimeLapseThreshold: 5,
  },

  // Diagnostic triage thresholds (42 items: 38 real + 4 pseudowords)
  diagnostic: {
    skipAccuracyThreshold: 0.85,
    skipAvgRtThresholdMs: 3500,
    maxAllowedPseudowordBluffs: 1,
    itemTimeBudgetMs: 6500,
  },

  // Scoring & combo multipliers
  scoring: {
    baseByStage: {
      1: 100,
      2: 160,
      3: 240,
    } as Record<MasteryStage, number>,
    critBonusMultiplier: 1.5,
    maxComboMultiplier: 8,
    overclockPerHit: 12,
    overclockPerCrit: 18,
  },

  // Storage identifiers
  storage: {
    idbName: 'sg4_signal_breaker_v1',
    idbVersion: 1,
    localStorageKey: 'sg4_signal_breaker_state_v1',
    maxSessionLogs: 120,
  },
} as const;
