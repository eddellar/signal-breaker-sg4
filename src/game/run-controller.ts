import { GAME_CONFIG } from '../config';
import type { AudioEngine } from '../engine/audio';
import { checkSpellingAttempt } from '../engine/bre-spelling';
import { applyDiagnosticToCards } from '../engine/diagnostic';
import { DistractorEngine, recordConfusion, shuffle } from '../engine/distractor';
import {
  applySkipPendingVerify,
  computeDailyNewAllowance,
  computeDaysUntilExam,
  createInitialLearnerCard,
  getCardRetrievability,
  isCardDue,
  mapTelemetryToRating,
  reviewLearnerCard,
  toIsoDate,
} from '../engine/fsrs';
import { QuarantineQueue } from '../engine/quarantine';
import type { StorageService } from '../engine/storage';
import type {
  ActiveRelicState,
  AnswerEvaluation,
  AudioModeKind,
  DashboardMetrics,
  DiagnosticResult,
  DistractorIndex,
  GamePrompt,
  HudSnapshot,
  ImportMergeSummary,
  LearnerCard,
  MasteryStage,
  PersistedState,
  PriorityTier,
  RelicDef,
  RelicId,
  RunSummary,
  SessionLog,
  SprintMode,
  SprintTrack,
  StorageBackendKind,
  TierBreakdownStats,
  UkUsVariantsData,
  VocabItem,
  WaveKind,
} from '../types';
import { buildGamePrompt, choosePromptFormat, refreshPromptCnHint } from './prompts';
import {
  activateRelic,
  draftRelicChoices,
  getRelicScoreMultiplier,
  tryConsumeAegis,
} from './relics';

interface PlannedSlot {
  wordId: string;
  forcedStage?: MasteryStage;
  isSkipVerification?: boolean;
  isProbe?: boolean;
}

const WAVE_META: Record<WaveKind, { num: number; label: string }> = {
  signal_sweep: { num: 1, label: 'WAVE 1 · SIGNAL SWEEP' },
  context_shield: { num: 2, label: 'WAVE 2 · CONTEXT SHIELD' },
  relic_draft: { num: 2, label: 'RELIC DRAFT' },
  mixed_overdrive: { num: 3, label: 'WAVE 3 · MIXED OVERDRIVE' },
  boss_redemption: { num: 4, label: 'WAVE 4 · QUARANTINE REDEMPTION' },
  boss_strike: { num: 4, label: 'WAVE 4 · EXAMINER BOSS' },
  run_complete: { num: 4, label: 'RUN COMPLETE' },
};

export function getEffectiveTierOrder(
  track: SprintTrack,
  includeBridge: boolean,
): PriorityTier[] {
  const base = GAME_CONFIG.sprint.tierOrderByTrack[track].filter((t) => t !== 'Bridge');
  return includeBridge ? ['Bridge', ...base] : base;
}

export interface ControllerDeps {
  bank: VocabItem[];
  distractorIndex: DistractorIndex;
  ukUsVariants: UkUsVariantsData;
  state: PersistedState;
  storage: StorageService;
  audio: AudioEngine;
}

/**
 * Signal-Breaker SG4 Core Game & SRS Controller.
 * Orchestrates the 4-wave Signal-Breaker loop, anti-interference run builder,
 * FSRS-5 scheduling, Quarantine micro re-queue, Relics, and Dashboard metrics.
 */
export class SignalBreakerController {
  readonly bank: VocabItem[];
  readonly bankById = new Map<string, VocabItem>();
  readonly distractors: DistractorEngine;
  private readonly ukUsVariants: UkUsVariantsData;
  private readonly storage: StorageService;
  private readonly audio: AudioEngine;
  private state: PersistedState;

  // Active run state
  private mode: 'dashboard' | 'diagnostic' | 'run' = 'dashboard';
  private wave: WaveKind = 'signal_sweep';
  private readonly quarantine = new QuarantineQueue();
  private waveQueues: Record<'signal_sweep' | 'context_shield' | 'mixed_overdrive' | 'boss_strike', PlannedSlot[]> = {
    signal_sweep: [],
    context_shield: [],
    mixed_overdrive: [],
    boss_strike: [],
  };
  private waveTotals: Record<'signal_sweep' | 'context_shield' | 'mixed_overdrive' | 'boss_strike', number> = {
    signal_sweep: 0,
    context_shield: 0,
    mixed_overdrive: 0,
    boss_strike: 0,
  };
  private waveCompleted = 0;

  private currentPrompt: GamePrompt | null = null;
  private currentPromptShownAtMs = 0;
  private lastWordId?: string;
  private relicOptions: RelicDef[] = [];
  private activeRelic: ActiveRelicState | null = null;

  private runStartedAtMs = 0;
  private runStartedIso = '';
  private totalRetrievals = 0;
  private correctCount = 0;
  private score = 0;
  private combo = 0;
  private maxCombo = 0;
  private overclockPct = 0;
  private bossHp = 0;
  private bossMaxHp = 0;
  private fastTrackedCount = 0;
  private stagePromotions = 0;
  private examLockedCount = 0;
  private leechesTriggered = 0;
  private lastRunSummary: RunSummary | null = null;

  constructor(deps: ControllerDeps) {
    this.bank = deps.bank;
    for (const item of deps.bank) {
      this.bankById.set(item.id, item);
    }
    this.distractors = new DistractorEngine({
      bankById: this.bankById,
      bankList: deps.bank,
      index: deps.distractorIndex,
    });
    this.ukUsVariants = deps.ukUsVariants;
    this.state = deps.state;
    this.storage = deps.storage;
    this.audio = deps.audio;
  }

  getPersistedState(): PersistedState {
    return this.state;
  }

  getMode(): 'dashboard' | 'diagnostic' | 'run' {
    return this.mode;
  }

  setMode(mode: 'dashboard' | 'diagnostic' | 'run'): void {
    this.mode = mode;
  }

  isRunActive(): boolean {
    return this.mode === 'run' && this.wave !== 'run_complete';
  }

  getCurrentPrompt(): GamePrompt | null {
    return this.currentPrompt;
  }

  getRelicDraftOptions(): RelicDef[] {
    return this.relicOptions;
  }

  getLastRunSummary(): RunSummary | null {
    return this.lastRunSummary;
  }

  getStorageBackend(): StorageBackendKind {
    return this.storage.getBackendKind();
  }

  getPortableSavePath(): string | null {
    return this.storage.getPortableSavePath();
  }

  getLastSavedAt(): string | null {
    return this.storage.getLastSavedAt();
  }

  getAudioMode(): AudioModeKind {
    return this.audio.getAudioMode();
  }

  getMappedClipCount(): number {
    return this.audio.getMappedClipCount();
  }

  getShowCnGlossInStage2(): boolean {
    return Boolean(this.state.profile.showCnGlossInStage2);
  }

  getCard(wordId: string, now: Date = new Date()): LearnerCard {
    let card = this.state.cards[wordId];
    if (!card) {
      card = createInitialLearnerCard(wordId, now);
      this.state.cards[wordId] = card;
    }
    return card;
  }

  // ---------- Profile & Settings ----------

  async setSprintMode(sprintMode: SprintMode): Promise<void> {
    this.state.profile.sprintMode = sprintMode;
    this.state.profile.dailyNewTarget = GAME_CONFIG.sprint.dailyNewTargetByMode[sprintMode];
    await this.storage.saveState(this.state);
  }

  async setTrack(track: SprintTrack): Promise<void> {
    this.state.profile.track = track;
    if (track === 'A') {
      this.state.profile.includeBridge = true;
      this.state.profile.showCnGlossInStage2 = true;
      if (this.currentPrompt && this.currentPrompt.stage === 2) {
        this.currentPrompt = refreshPromptCnHint(this.currentPrompt, true);
      }
    }
    await this.storage.saveState(this.state);
  }

  async setIncludeBridge(enabled: boolean): Promise<void> {
    this.state.profile.includeBridge = Boolean(enabled);
    await this.storage.saveState(this.state);
  }

  async setExamDate(examDate?: string): Promise<void> {
    this.state.profile.examDate = examDate && examDate.trim() ? examDate.trim() : undefined;
    await this.storage.saveState(this.state);
  }

  async setMuted(muted: boolean): Promise<void> {
    this.state.profile.muted = muted;
    this.audio.setMuted(muted);
    await this.storage.saveState(this.state);
  }

  async setShowCnGlossInStage2(show: boolean): Promise<void> {
    const enabled = Boolean(show);
    this.state.profile.showCnGlossInStage2 = enabled;
    if (this.currentPrompt && this.currentPrompt.stage === 2) {
      this.currentPrompt = refreshPromptCnHint(this.currentPrompt, enabled);
    }
    await this.storage.saveState(this.state);
  }

  async applyDiagnosticResult(result: DiagnosticResult): Promise<void> {
    const now = new Date();
    this.state.profile.diagnostic = result;
    this.state.profile.track = result.track;
    this.state.profile.includeBridge = result.track === 'A';
    if (result.track === 'A') {
      this.state.profile.showCnGlossInStage2 = true;
    }
    this.state.cards = applyDiagnosticToCards(result, this.bank, this.state.cards, now);
    this.mode = 'dashboard';
    await this.storage.saveState(this.state);
  }

  exportBackupJson(): string {
    return this.storage.exportBackupJson(this.state);
  }

  exportTransferCode(): string {
    return this.storage.exportTransferCode(this.state);
  }

  async importBackup(raw: string): Promise<ImportMergeSummary> {
    const incoming = this.storage.parseBackupPayload(raw);
    const { merged, summary } = this.storage.mergeImportedState(this.state, incoming);
    this.state = merged;
    this.audio.setMuted(this.state.profile.muted);
    await this.storage.saveState(this.state);
    return summary;
  }

  async resetProgress(): Promise<void> {
    this.state = await this.storage.resetAll();
    this.audio.setMuted(this.state.profile.muted);
    this.mode = 'dashboard';
    this.currentPrompt = null;
  }

  // ---------- Dashboard KPIs ----------

  getDashboardMetrics(now: Date = new Date()): DashboardMetrics {
    const today = toIsoDate(now);
    const includeBridge = Boolean(this.state.profile.includeBridge);
    let activePoolTotal = 0;
    let examLockedCount = 0;
    let stage3Count = 0;
    let stage2Count = 0;
    let stage1Count = 0;
    let assumedKnownCount = 0;
    let newRemainingCount = 0;
    let dueNowCount = 0;
    let leechCount = 0;

    const tierBreakdown: Record<PriorityTier, TierBreakdownStats> = {
      Bridge: { total: 0, locked: 0, active: 0, unseen: 0 },
      P0: { total: 0, locked: 0, active: 0, unseen: 0 },
      P1: { total: 0, locked: 0, active: 0, unseen: 0 },
      P2: { total: 0, locked: 0, active: 0, unseen: 0 },
    };

    const paperCoverage: DashboardMetrics['paperCoverage'] = {
      P1: { mastered: 0, seen: 0, total: 0 },
      P2: { mastered: 0, seen: 0, total: 0 },
      P3: { mastered: 0, seen: 0, total: 0 },
      P4: { mastered: 0, seen: 0, total: 0 },
    };

    for (const item of this.bank) {
      const card = this.state.cards[item.id];
      const tierBucket = tierBreakdown[item.tier] ?? tierBreakdown.P0;
      const isMastered = Boolean(
        card && (card.status === 'exam_locked' || card.status === 'assumed_known'),
      );
      const isSeen = Boolean(card && (card.reviewCount > 0 || card.status === 'assumed_known'));

      // Always populate 4-tier breakdown across all loaded packs (even when Bridge is toggled off)
      tierBucket.total += 1;
      if (isMastered) {
        tierBucket.locked += 1;
      } else if (card && card.status !== 'new') {
        tierBucket.active += 1;
      } else {
        tierBucket.unseen += 1;
      }

      // Active curriculum pool excludes Bridge unless includeBridge === true
      if (item.tier === 'Bridge' && !includeBridge) {
        continue;
      }
      activePoolTotal += 1;

      const papers = new Set<'P1' | 'P2' | 'P3' | 'P4'>();
      for (const tag of item.paper_tags) {
        if (tag.startsWith('P1_')) papers.add('P1');
        else if (tag.startsWith('P2_')) papers.add('P2');
        else if (tag.startsWith('P3_')) papers.add('P3');
        else if (tag.startsWith('P4_')) papers.add('P4');
      }

      for (const p of papers) {
        paperCoverage[p].total += 1;
        if (isSeen) paperCoverage[p].seen += 1;
        if (isMastered) paperCoverage[p].mastered += 1;
      }

      if (!card || card.status === 'new') {
        newRemainingCount += 1;
        continue;
      }
      if (card.isLeech) leechCount += 1;
      if (isCardDue(card, now)) dueNowCount += 1;

      if (card.status === 'exam_locked') {
        examLockedCount += 1;
      } else if (card.status === 'assumed_known') {
        assumedKnownCount += 1;
      } else if (card.stage === 3) {
        stage3Count += 1;
      } else if (card.stage === 2) {
        stage2Count += 1;
      } else {
        stage1Count += 1;
      }
    }

    const todayNewIntroduced = (this.state.profile.dailyNewIntroduced[today] ?? []).length;
    const todayNewCap = computeDailyNewAllowance(this.state.profile, dueNowCount);

    const todaySessions = this.state.sessions.filter(
      (s) => s.startedAt.slice(0, 10) === today,
    );
    const todayReviewsCompleted = todaySessions.reduce((acc, s) => acc + s.retrievals, 0);

    const recentSessions = this.state.sessions.slice(-10);
    const avgArpm =
      recentSessions.length > 0
        ? Number(
            (
              recentSessions.reduce((acc, s) => acc + s.arpm, 0) / recentSessions.length
            ).toFixed(1),
          )
        : 0;

    const startMs = new Date(`${this.state.profile.sprintStartDate}T00:00:00`).getTime();
    const sprintTotalDays = GAME_CONFIG.fsrs.defaultExamDaysByMode[this.state.profile.sprintMode];
    const sprintDay = Math.min(
      sprintTotalDays,
      Math.max(1, Math.floor((now.getTime() - startMs) / 86400_000) + 1),
    );
    const daysUntilExam = computeDaysUntilExam(this.state.profile, now);

    return {
      totalBankItems: this.bank.length,
      activePoolTotal,
      includeBridge,
      showCnGlossInStage2: Boolean(this.state.profile.showCnGlossInStage2),
      tierBreakdown,
      examLockedCount,
      stage3Count,
      stage2Count,
      stage1Count,
      assumedKnownCount,
      newRemainingCount,
      dueNowCount,
      leechCount,
      todayNewIntroduced,
      todayNewCap,
      todayReviewsCompleted,
      avgArpm,
      sprintDay,
      sprintTotalDays,
      daysUntilExam,
      storageBackend: this.storage.getBackendKind(),
      portableSavePath: this.storage.getPortableSavePath(),
      lastSavedAt: this.storage.getLastSavedAt(),
      audioMode: this.audio.getAudioMode(),
      mappedClipCount: this.audio.getMappedClipCount(),
      paperCoverage,
    };
  }

  // ---------- Anti-Interference Run Queue Builder ----------

  private areConfusablePair(a: VocabItem, b: VocabItem): boolean {
    const aHead = a.headword.toLowerCase();
    const bHead = b.headword.toLowerCase();
    if (a.confusable_distractors.some((d) => d.word.toLowerCase() === bHead)) return true;
    if (b.confusable_distractors.some((d) => d.word.toLowerCase() === aHead)) return true;
    return false;
  }

  private buildPlannedRunSlots(now: Date): void {
    const today = toIsoDate(now);
    const introducedTodayIds = new Set(this.state.profile.dailyNewIntroduced[today] ?? []);
    const introducedTodayItems = Array.from(introducedTodayIds)
      .map((id) => this.bankById.get(id))
      .filter((x): x is VocabItem => Boolean(x));

    const includeBridge = Boolean(this.state.profile.includeBridge);
    const effectiveOrder = getEffectiveTierOrder(this.state.profile.track, includeBridge);
    const tierRank: Record<PriorityTier, number> = {
      Bridge: 99,
      P0: 99,
      P1: 99,
      P2: 99,
    };
    effectiveOrder.forEach((tier, idx) => {
      tierRank[tier] = idx;
    });

    const skipVerifications: PlannedSlot[] = [];
    const dueCards: Array<{ item: VocabItem; card: LearnerCard; r: number }> = [];
    const newCandidates: VocabItem[] = [];
    const probeCandidates: VocabItem[] = [];
    const fallbackReviewPool: VocabItem[] = [];

    for (const item of this.bank) {
      if (item.tier === 'Bridge' && !includeBridge) {
        continue;
      }
      const card = this.state.cards[item.id];
      if (!card || card.status === 'new') {
        newCandidates.push(item);
      } else if (card.status === 'skip_pending_verify') {
        skipVerifications.push({
          wordId: item.id,
          forcedStage: 2,
          isSkipVerification: true,
        });
      } else if (card.status === 'assumed_known') {
        probeCandidates.push(item);
      } else if (isCardDue(card, now)) {
        dueCards.push({
          item,
          card,
          r: getCardRetrievability(card, this.state.profile, now),
        });
      } else {
        fallbackReviewPool.push(item);
      }
    }

    // Sort due cards: lowest Retrievability first, then Track-aware tier order
    dueCards.sort(
      (a, b) =>
        a.r - b.r ||
        tierRank[a.item.tier] - tierRank[b.item.tier],
    );

    // Order new candidates according to Track-aware tier priority:
    // Track A: Bridge -> P0 -> P1 -> P2
    // Track B: P0 -> P1 -> P2 (prepends Bridge if includeBridge=true)
    // Track C: P1 -> P2 -> P0 (prepends Bridge if includeBridge=true; C1/tone/confusable first inside tier)
    const orderedNew = [...newCandidates].sort((a, b) => {
      if (tierRank[a.tier] !== tierRank[b.tier]) {
        return tierRank[a.tier] - tierRank[b.tier];
      }
      if (this.state.profile.track === 'C') {
        const scoreC = (it: VocabItem) =>
          (it.cefr === 'C1' || it.cefr === 'C2' ? 0 : 1) +
          (it.category === 'tone_attitude' || it.category === 'confusable_editing' ? 0 : 1);
        return scoreC(a) - scoreC(b);
      }
      return 0;
    });

    const totalRunSlots =
      GAME_CONFIG.waves.wave1SignalSweepCount +
      GAME_CONFIG.waves.wave2ContextShieldCount +
      GAME_CONFIG.waves.wave3MixedOverdriveCount +
      GAME_CONFIG.waves.wave4BossStrikesCount;

    const dailyAllowance = computeDailyNewAllowance(this.state.profile, dueCards.length);
    const remainingDailyNew = Math.max(0, dailyAllowance - introducedTodayIds.size);

    // 70% due / 25% new / 5% probes (scales gracefully when deck is fresh on Day 1!)
    const targetDue = Math.round(totalRunSlots * GAME_CONFIG.sprint.runMix.dueRatio);
    const targetProbes = Math.min(2, probeCandidates.length);
    const chosenDue = dueCards.slice(0, targetDue).map((d) => ({
      wordId: d.item.id,
      forcedStage: d.card.stage,
    }));

    const neededForRun = Math.max(0, totalRunSlots - chosenDue.length - skipVerifications.length - targetProbes);
    const desiredNew = Math.min(
      orderedNew.length,
      Math.max(
        Math.min(remainingDailyNew, Math.round(totalRunSlots * GAME_CONFIG.sprint.runMix.newRatio)),
        // On fresh Day 1 before due reviews accumulate, pull enough new words to fill a crisp run
        dueCards.length < 10 ? Math.min(remainingDailyNew || 16, neededForRun) : 0,
      ),
    );

    // Anti-interference filter: never introduce two confusable words on the same day
    const chosenNew: PlannedSlot[] = [];
    const chosenNewItems: VocabItem[] = [...introducedTodayItems];
    for (const cand of orderedNew) {
      if (chosenNew.length >= desiredNew) break;
      const clashes = chosenNewItems.some((prev) => this.areConfusablePair(prev, cand));
      if (clashes) continue;
      chosenNew.push({ wordId: cand.id, forcedStage: 1 });
      chosenNewItems.push(cand);
    }

    const chosenProbes: PlannedSlot[] = shuffle(probeCandidates)
      .slice(0, targetProbes)
      .map((it) => ({
        wordId: it.id,
        forcedStage: 2,
        isProbe: true,
      }));

    // Combine and top up if bank has few due cards yet (e.g. second run on Day 1)
    const allSlots: PlannedSlot[] = [
      ...skipVerifications,
      ...chosenDue,
      ...chosenNew,
      ...chosenProbes,
    ];

    const usedIds = new Set(allSlots.map((s) => s.wordId));
    const topUpPool: VocabItem[] = [
      ...dueCards.slice(targetDue).map((d) => d.item),
      ...shuffle(fallbackReviewPool).sort((a, b) => tierRank[a.tier] - tierRank[b.tier]),
      ...orderedNew,
      ...shuffle(probeCandidates),
    ];

    for (const extra of topUpPool) {
      if (allSlots.length >= totalRunSlots) break;
      if (usedIds.has(extra.id)) continue;
      const card = this.state.cards[extra.id];
      allSlots.push({
        wordId: extra.id,
        forcedStage: card?.stage ?? 1,
      });
      usedIds.add(extra.id);
    }

    // Partition cleanly into 4 thematic waves:
    // Wave 1 (Signal Sweep -> Stage 1 speed), Wave 2 (Context Shield -> Stage 2 cloze/IYOW),
    // Wave 3 (Mixed Overdrive -> interleaved stages), Wave 4 (Boss Strikes -> Stage 3 production/nuance)
    const w1Target = Math.min(GAME_CONFIG.waves.wave1SignalSweepCount, allSlots.length);
    const w2Target = Math.min(GAME_CONFIG.waves.wave2ContextShieldCount, Math.max(0, allSlots.length - w1Target));
    const w4Target = Math.min(GAME_CONFIG.waves.wave4BossStrikesCount, Math.max(0, allSlots.length - w1Target - w2Target));

    const stage1Favoured = allSlots.filter((s) => (s.forcedStage ?? 1) === 1 && !s.isSkipVerification);
    const higherFavoured = allSlots.filter((s) => (s.forcedStage ?? 1) >= 2 || s.isSkipVerification);

    const orderedPool = [...stage1Favoured, ...higherFavoured];
    const wave1 = orderedPool.slice(0, w1Target).map((s) => ({ ...s, forcedStage: 1 as MasteryStage }));
    const restAfterW1 = orderedPool.slice(w1Target);

    // Boss strikes take the most advanced/highest-signal items (forced Stage 3)
    const bossPool = [...restAfterW1].reverse();
    const wave4 = bossPool.slice(0, w4Target).map((s) => ({ ...s, forcedStage: 3 as MasteryStage }));
    const bossIds = new Set(wave4.map((s) => s.wordId));

    const midPool = restAfterW1.filter((s) => !bossIds.has(s.wordId));
    const wave2 = midPool.slice(0, w2Target).map((s) => ({ ...s, forcedStage: 2 as MasteryStage }));
    const wave3 = shuffle(midPool.slice(w2Target));

    this.waveQueues = {
      signal_sweep: wave1,
      context_shield: wave2,
      mixed_overdrive: wave3,
      boss_strike: wave4,
    };
    this.waveTotals = {
      signal_sweep: wave1.length,
      context_shield: wave2.length,
      mixed_overdrive: wave3.length,
      boss_strike: wave4.length,
    };
  }

  startRun(now: Date = new Date()): { prompt: GamePrompt; hud: HudSnapshot } {
    this.quarantine.reset();
    this.mode = 'run';
    this.wave = 'signal_sweep';
    this.waveCompleted = 0;
    this.relicOptions = [];
    this.activeRelic = null;
    this.lastWordId = undefined;

    this.runStartedAtMs = performance.now();
    this.runStartedIso = now.toISOString();
    this.totalRetrievals = 0;
    this.correctCount = 0;
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.overclockPct = 0;
    this.fastTrackedCount = 0;
    this.stagePromotions = 0;
    this.examLockedCount = 0;
    this.leechesTriggered = 0;
    this.lastRunSummary = null;

    this.buildPlannedRunSlots(now);
    const plannedWordIds = [
      ...this.waveQueues.signal_sweep,
      ...this.waveQueues.context_shield,
      ...this.waveQueues.mixed_overdrive,
      ...this.waveQueues.boss_strike,
    ].map((s) => s.wordId);
    void this.audio.preloadWords(plannedWordIds);

    this.bossMaxHp = this.waveTotals.boss_strike;
    this.bossHp = this.bossMaxHp;

    const first = this.dequeueNextPrompt(performance.now());
    if (!first) {
      throw new Error('Cannot start run: word bank is empty.');
    }
    this.currentPrompt = first;
    this.currentPromptShownAtMs = performance.now();

    return {
      prompt: first,
      hud: this.getHudSnapshot(),
    };
  }

  private dequeueNextPrompt(nowMs: number): GamePrompt | null {
    // 1. Inside Waves 1–3, check if an intra-session Quarantine Step 1 (+30s) or Step 2 (+2m) is due
    if (
      this.wave === 'signal_sweep' ||
      this.wave === 'context_shield' ||
      this.wave === 'mixed_overdrive'
    ) {
      const qEntry = this.quarantine.peekDueEntry(this.totalRetrievals, nowMs, this.lastWordId);
      if (qEntry) {
        const item = this.bankById.get(qEntry.wordId);
        if (item) {
          const card = this.getCard(item.id);
          const format = choosePromptFormat(item, qEntry.stageAtMiss, {
            muted: this.state.profile.muted,
            quarantineStep: qEntry.step,
            clearedStage2: card.stage2FormatsCleared,
          });
          return buildGamePrompt({
            item,
            card,
            stage: qEntry.stageAtMiss,
            format,
            wave: this.wave,
            distractors: this.distractors,
            muted: this.state.profile.muted,
            showCnGlossInStage2: this.state.profile.showCnGlossInStage2,
            activeRelic: this.activeRelic,
            isQuarantineRetry: true,
            quarantineStep: qEntry.step,
          });
        }
      }
    }

    // 2. Boss Redemption Wave: sweep every remaining Quarantine word before Boss Strikes
    if (this.wave === 'boss_redemption') {
      const qEntry = this.quarantine.peekNextBossRedemption(this.lastWordId);
      if (qEntry) {
        const item = this.bankById.get(qEntry.wordId);
        if (item) {
          const card = this.getCard(item.id);
          const stage: MasteryStage = qEntry.stageAtMiss === 1 ? 2 : qEntry.stageAtMiss;
          const format = choosePromptFormat(item, stage, {
            muted: this.state.profile.muted,
            quarantineStep: 3,
            clearedStage2: card.stage2FormatsCleared,
          });
          return buildGamePrompt({
            item,
            card,
            stage,
            format,
            wave: 'boss_redemption',
            distractors: this.distractors,
            muted: this.state.profile.muted,
            showCnGlossInStage2: this.state.profile.showCnGlossInStage2,
            activeRelic: this.activeRelic,
            isQuarantineRetry: true,
            quarantineStep: 3,
          });
        }
      }
      // Quarantine empty -> enter Boss Strikes!
      this.wave = 'boss_strike';
      this.waveCompleted = 0;
    }

    // 3. Regular wave queue pop
    if (
      this.wave === 'signal_sweep' ||
      this.wave === 'context_shield' ||
      this.wave === 'mixed_overdrive' ||
      this.wave === 'boss_strike'
    ) {
      const queue = this.waveQueues[this.wave];
      const slot = queue.shift();
      if (slot) {
        const item = this.bankById.get(slot.wordId);
        if (item) {
          const card = this.getCard(item.id);
          const stage: MasteryStage = slot.forcedStage ?? card.stage;
          const preferAudio =
            this.wave === 'signal_sweep' &&
            stage === 1 &&
            Math.random() < GAME_CONFIG.waves.audioOnlyRatioInWave1;
          const format = choosePromptFormat(item, stage, {
            muted: this.state.profile.muted,
            preferAudio,
            preferBossFormat: this.wave === 'boss_strike',
            clearedStage2: card.stage2FormatsCleared,
          });
          return buildGamePrompt({
            item,
            card,
            stage,
            format,
            wave: this.wave,
            distractors: this.distractors,
            muted: this.state.profile.muted,
            showCnGlossInStage2: this.state.profile.showCnGlossInStage2,
            activeRelic: this.activeRelic,
            isSkipVerification: slot.isSkipVerification,
            isProbe: slot.isProbe,
          });
        }
      }
    }

    return null;
  }

  private recordDailyNewIfFresh(wordId: string, card: LearnerCard, now: Date): void {
    if (card.reviewCount > 0) return;
    const today = toIsoDate(now);
    const list = this.state.profile.dailyNewIntroduced[today] ?? [];
    if (!list.includes(wordId)) {
      list.push(wordId);
      this.state.profile.dailyNewIntroduced[today] = list;
    }
  }

  private evaluateOutcome(params: {
    correct: boolean;
    rtMs: number;
    usedHint: boolean;
    wrongKeyForConfusion?: string;
    wrongWhyText?: string;
    softUsWarning?: AnswerEvaluation['softUsSpellingWarning'];
  }): AnswerEvaluation {
    const prompt = this.currentPrompt;
    if (!prompt) {
      throw new Error('No active prompt to evaluate.');
    }

    const now = new Date();
    const nowMs = performance.now();
    const rtMs = Math.max(150, Math.round(params.rtMs));
    const item = prompt.item;
    let card = this.getCard(item.id, now);
    const wasFresh = card.reviewCount === 0;

    this.recordDailyNewIfFresh(item.id, card, now);
    this.totalRetrievals += 1;
    this.lastWordId = item.id;

    // Soft AmE spelling warning counts as recall-correct (Hard) without causing a memory lapse
    const recallSucceeded = params.correct || Boolean(params.softUsWarning);
    const wasInQuarantine = this.quarantine.has(item.id);
    const rating = mapTelemetryToRating({
      correct: recallSucceeded,
      rtMs,
      timeBudgetMs: prompt.timeBudgetMs,
      usedHint: params.usedHint,
      recoveredFromMissInRun: wasInQuarantine,
      softUsSpelling: Boolean(params.softUsWarning),
    });

    let velocityFastTracked = false;
    if (
      recallSucceeded &&
      !params.softUsWarning &&
      wasFresh &&
      prompt.stage === 1 &&
      !params.usedHint &&
      rtMs < GAME_CONFIG.timing.velocityFastTrackStage1Ms &&
      rtMs > GAME_CONFIG.timing.antiMashFloorMs
    ) {
      velocityFastTracked = true;
      this.fastTrackedCount += 1;
    }

    let aegisAbsorbed = false;
    let enteredQuarantine = false;
    let quarantinePurged = false;
    let triggerLeechCard = false;
    let pointsDelta = 0;
    let isCrit = false;
    let bossDamage = 0;

    if (recallSucceeded) {
      this.correctCount += 1;
      this.combo += 1;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      isCrit = rating === 4 || velocityFastTracked;

      const basePts = GAME_CONFIG.scoring.baseByStage[prompt.stage];
      const comboMult = Math.min(
        GAME_CONFIG.scoring.maxComboMultiplier,
        1 + Math.floor(this.combo / 3) * 0.5,
      );
      const relicMult = getRelicScoreMultiplier(
        this.activeRelic,
        Boolean(prompt.audioOnly),
        prompt.stage,
      );
      pointsDelta = Math.round(
        basePts * comboMult * (isCrit ? GAME_CONFIG.scoring.critBonusMultiplier : 1) * relicMult,
      );
      this.score += pointsDelta;
      this.overclockPct = Math.min(
        100,
        this.overclockPct +
          (isCrit ? GAME_CONFIG.scoring.overclockPerCrit : GAME_CONFIG.scoring.overclockPerHit),
      );

      if (wasInQuarantine) {
        const qOut = this.quarantine.recordSuccess(
          item.id,
          this.totalRetrievals,
          nowMs,
          this.wave === 'boss_redemption',
        );
        quarantinePurged = qOut.purged;
      }

      if (this.wave === 'boss_redemption' || this.wave === 'boss_strike') {
        bossDamage = 1;
        this.bossHp = Math.max(0, this.bossHp - 1);
      }

      if (!prompt.isQuarantineRetry) {
        this.waveCompleted += 1;
      }
    } else {
      // Miss: update Personal Confusion Matrix, absorb combo if Combo Aegis active, push to Quarantine
      if (params.wrongKeyForConfusion) {
        card = recordConfusion(card, params.wrongKeyForConfusion);
      }
      aegisAbsorbed = tryConsumeAegis(this.activeRelic);
      if (!aegisAbsorbed) {
        this.combo = 0;
      }
      this.overclockPct = Math.max(0, this.overclockPct - 18);

      const missOut = this.quarantine.recordMiss(
        item.id,
        item.headword,
        prompt.stage,
        card.fsrs.lapses + 1,
        this.totalRetrievals,
        nowMs,
      );
      enteredQuarantine = true;
      triggerLeechCard = missOut.triggerLeech;
      if (triggerLeechCard) {
        this.leechesTriggered += 1;
      }
      if (!prompt.isQuarantineRetry) {
        this.waveCompleted += 1;
      }
    }

    // Update macro FSRS-5 state (on Quarantine retries, only record FSRS update once purged or on miss)
    let stagePromotedTo: MasteryStage | undefined;
    let examLockedNow = false;
    if (!prompt.isQuarantineRetry || !recallSucceeded || quarantinePurged) {
      const reviewed = reviewLearnerCard(card, {
        profile: this.state.profile,
        rating,
        rtMs,
        format: prompt.format,
        now,
        velocityFastTrack: velocityFastTracked,
      });
      this.state.cards[item.id] = reviewed.card;
      stagePromotedTo = reviewed.stagePromotedTo;
      examLockedNow = reviewed.examLockedNow;
      if (stagePromotedTo) this.stagePromotions += 1;
      if (examLockedNow) this.examLockedCount += 1;
    } else {
      this.state.cards[item.id] = card;
    }

    // Audio micro-feedback
    if (recallSucceeded) {
      if (this.wave === 'boss_strike' || this.wave === 'boss_redemption') {
        this.audio.playSfx(this.bossHp === 0 ? 'boss_clear' : 'boss_hit', this.combo);
      } else if (prompt.stage === 2) {
        this.audio.playSfx('shield_break', this.combo);
      } else {
        this.audio.playSfx(isCrit ? 'crit' : 'hit', this.combo);
      }
      // Dual-coding reinforcement on Stage 2/3 hits
      if (prompt.stage >= 2) {
        void this.audio.playWord(item.id, item.headword);
      }
    } else {
      this.audio.playSfx('miss', 1);
      void this.audio.playWord(item.id, item.headword);
    }

    // Persist asynchronously without stalling the <16ms game loop
    void this.storage.saveState(this.state);

    const correctDisplay =
      prompt.inputMode === 'production'
        ? (prompt.expectedAnswer ?? item.headword)
        : prompt.format === '1A_recog'
          ? `${item.headword} — ${item.en_definition} (${item.cn_gloss})`
          : (prompt.choices?.find((c) => c.isCorrect)?.label ?? item.headword);

    const explanation = params.softUsWarning
      ? params.softUsWarning.note
      : !recallSucceeded && params.wrongWhyText
        ? `${params.wrongWhyText} · ${item.olevel_cloze.hint_rationale}`
        : `${item.cn_gloss} · ${item.olevel_cloze.hint_rationale}`;

    return {
      correct: recallSucceeded,
      softUsSpellingWarning: params.softUsWarning,
      rating,
      rtMs,
      pointsDelta,
      combo: this.combo,
      isCrit,
      velocityFastTracked,
      aegisAbsorbed,
      enteredQuarantine,
      quarantinePurged,
      triggerLeechCard,
      leechItem: triggerLeechCard ? item : undefined,
      correctDisplay,
      explanation,
      ukAudioWordId: item.id,
      stagePromotedTo,
      examLockedNow,
      bossDamage,
    };
  }

  submitChoiceAnswer(
    choiceId: string,
    opts?: { rtMs?: number; usedHint?: boolean },
  ): AnswerEvaluation {
    const prompt = this.currentPrompt;
    if (!prompt || prompt.inputMode !== 'choice' || !prompt.choices) {
      throw new Error('Active prompt does not accept choice input.');
    }
    const rtMs = opts?.rtMs ?? (performance.now() - this.currentPromptShownAtMs);
    const picked = prompt.choices.find((c) => c.id === choiceId);
    const correct = Boolean(picked?.isCorrect);

    return this.evaluateOutcome({
      correct,
      rtMs,
      usedHint: Boolean(opts?.usedHint),
      wrongKeyForConfusion: !correct ? (picked?.wordId ?? picked?.label) : undefined,
      wrongWhyText: !correct ? picked?.whyWrong : undefined,
    });
  }

  submitProductionAnswer(
    rawText: string,
    opts?: { rtMs?: number; usedHint?: boolean },
  ): AnswerEvaluation {
    const prompt = this.currentPrompt;
    if (!prompt || prompt.inputMode !== 'production') {
      throw new Error('Active prompt does not accept production input.');
    }
    const rtMs = opts?.rtMs ?? (performance.now() - this.currentPromptShownAtMs);
    const expected = prompt.expectedAnswer ?? prompt.item.headword;
    const accepted = prompt.acceptedForms ?? [expected];
    const check = checkSpellingAttempt(
      rawText,
      prompt.item,
      expected,
      accepted,
      this.ukUsVariants,
    );

    return this.evaluateOutcome({
      correct: check.exactMatch,
      rtMs,
      usedHint: Boolean(opts?.usedHint),
      softUsWarning: check.softUsWarning,
      wrongWhyText:
        !check.exactMatch && !check.softUsWarning
          ? `Expected UK spelling "${expected}" (${prompt.item.cn_gloss}).`
          : undefined,
    });
  }

  submitTimeout(): AnswerEvaluation {
    const prompt = this.currentPrompt;
    if (!prompt) {
      throw new Error('No active prompt for timeout.');
    }
    return this.evaluateOutcome({
      correct: false,
      rtMs: prompt.timeBudgetMs,
      usedHint: false,
      wrongWhyText: 'Time expired — locked into Quarantine for rapid re-check.',
    });
  }

  /**
   * Inline Swift-Skip ('K' hotkey) on Stage 1 cards with Anti-Illusion Guard:
   * schedules a single Stage 2/3 verification check on the next run instead of blind deletion.
   */
  swiftSkipCurrent(): {
    skippedWordId: string;
    headword: string;
    nextStep: ReturnType<SignalBreakerController['advanceAfterFeedback']>;
  } | null {
    const prompt = this.currentPrompt;
    if (!prompt || prompt.stage !== 1 || prompt.isQuarantineRetry) {
      return null;
    }

    const now = new Date();
    const card = this.getCard(prompt.wordId, now);
    this.state.cards[prompt.wordId] = applySkipPendingVerify(card, now);
    this.waveCompleted += 1;
    void this.storage.saveState(this.state);

    const nextStep = this.advanceAfterFeedback();
    return {
      skippedWordId: prompt.wordId,
      headword: prompt.item.headword,
      nextStep,
    };
  }

  acknowledgeLeechCard(wordId: string): void {
    this.quarantine.markLeechShown(wordId);
  }

  chooseRelic(relicId: RelicId | null): {
    wave: WaveKind;
    prompt: GamePrompt | null;
    hud: HudSnapshot;
  } {
    if (relicId) {
      this.activeRelic = activateRelic(relicId);
      this.audio.playSfx('relic', 3);
    }
    this.relicOptions = [];
    this.wave = 'mixed_overdrive';
    this.waveCompleted = 0;

    const nextPrompt = this.dequeueNextPrompt(performance.now());
    this.currentPrompt = nextPrompt;
    this.currentPromptShownAtMs = performance.now();

    if (!nextPrompt) {
      return this.enterBossOrComplete();
    }

    return {
      wave: this.wave,
      prompt: nextPrompt,
      hud: this.getHudSnapshot(),
    };
  }

  private enterBossOrComplete(): {
    wave: WaveKind;
    prompt: GamePrompt | null;
    summary?: RunSummary;
    hud: HudSnapshot;
  } {
    this.bossMaxHp = this.quarantine.pendingCount() + this.waveQueues.boss_strike.length;
    this.bossHp = this.bossMaxHp;

    if (this.quarantine.hasPending()) {
      this.wave = 'boss_redemption';
    } else if (this.waveQueues.boss_strike.length > 0) {
      this.wave = 'boss_strike';
    } else {
      const summary = this.finalizeRun(true);
      return { wave: 'run_complete', prompt: null, summary, hud: this.getHudSnapshot() };
    }

    this.waveCompleted = 0;
    const p = this.dequeueNextPrompt(performance.now());
    this.currentPrompt = p;
    this.currentPromptShownAtMs = performance.now();

    if (!p) {
      const summary = this.finalizeRun(true);
      return { wave: 'run_complete', prompt: null, summary, hud: this.getHudSnapshot() };
    }

    return { wave: this.wave, prompt: p, hud: this.getHudSnapshot() };
  }

  advanceAfterFeedback(): {
    wave: WaveKind;
    prompt: GamePrompt | null;
    relicOptions?: RelicDef[];
    summary?: RunSummary;
    hud: HudSnapshot;
  } {
    const nowMs = performance.now();

    // Try pulling next prompt from current wave (including Quarantine Step 1/2 injections)
    const nextInWave = this.dequeueNextPrompt(nowMs);
    if (nextInWave) {
      this.currentPrompt = nextInWave;
      this.currentPromptShownAtMs = nowMs;
      return { wave: this.wave, prompt: nextInWave, hud: this.getHudSnapshot(nowMs) };
    }

    // Current wave exhausted -> transition along the 4-wave arc
    if (this.wave === 'signal_sweep') {
      this.wave = 'context_shield';
      this.waveCompleted = 0;
      const p = this.dequeueNextPrompt(nowMs);
      if (p) {
        this.currentPrompt = p;
        this.currentPromptShownAtMs = nowMs;
        return { wave: this.wave, prompt: p, hud: this.getHudSnapshot(nowMs) };
      }
    }

    if (this.wave === 'context_shield') {
      this.wave = 'relic_draft';
      this.currentPrompt = null;
      this.relicOptions = draftRelicChoices(3);
      return {
        wave: 'relic_draft',
        prompt: null,
        relicOptions: this.relicOptions,
        hud: this.getHudSnapshot(nowMs),
      };
    }

    if (this.wave === 'mixed_overdrive') {
      return this.enterBossOrComplete();
    }

    if (this.wave === 'boss_redemption') {
      if (this.waveQueues.boss_strike.length > 0) {
        this.wave = 'boss_strike';
        this.waveCompleted = 0;
        const p = this.dequeueNextPrompt(nowMs);
        if (p) {
          this.currentPrompt = p;
          this.currentPromptShownAtMs = nowMs;
          return { wave: this.wave, prompt: p, hud: this.getHudSnapshot(nowMs) };
        }
      }
    }

    if (this.wave === 'boss_strike' && this.quarantine.hasPending()) {
      this.wave = 'boss_redemption';
      this.waveCompleted = 0;
      this.bossHp = Math.max(this.bossHp, this.quarantine.pendingCount());
      const p = this.dequeueNextPrompt(nowMs);
      if (p) {
        this.currentPrompt = p;
        this.currentPromptShownAtMs = nowMs;
        return { wave: this.wave, prompt: p, hud: this.getHudSnapshot(nowMs) };
      }
    }

    // All waves & boss strikes cleared!
    const summary = this.finalizeRun(true);
    return {
      wave: 'run_complete',
      prompt: null,
      summary,
      hud: this.getHudSnapshot(nowMs),
    };
  }

  private finalizeRun(bossCleared: boolean): RunSummary {
    const endedNow = new Date();
    const durationMs = Math.max(1000, Math.round(performance.now() - this.runStartedAtMs));
    const minutes = Math.max(0.1, durationMs / 60_000);
    const arpm = Number((this.totalRetrievals / minutes).toFixed(1));
    const accuracy =
      this.totalRetrievals > 0
        ? Number((this.correctCount / this.totalRetrievals).toFixed(3))
        : 0;

    this.wave = 'run_complete';
    this.currentPrompt = null;

    const summary: RunSummary = {
      durationMs,
      retrievals: this.totalRetrievals,
      correct: this.correctCount,
      accuracy,
      arpm,
      score: this.score,
      maxCombo: this.maxCombo,
      bossCleared,
      quarantinedCleared: this.quarantine.getPurgedCount(),
      fastTrackedCount: this.fastTrackedCount,
      stagePromotions: this.stagePromotions,
      examLockedCount: this.examLockedCount,
      leechesCount: this.leechesTriggered,
      missedWordIds: this.quarantine.getAllMissedWordIds(),
    };
    this.lastRunSummary = summary;

    // Update profile streaks & append session log
    const today = toIsoDate(endedNow);
    const prevDate = this.state.profile.lastActiveDate;
    if (!prevDate) {
      this.state.profile.currentStreakDays = 1;
    } else if (prevDate !== today) {
      const prevMs = new Date(`${prevDate}T00:00:00`).getTime();
      const todayMs = new Date(`${today}T00:00:00`).getTime();
      const diffDays = Math.round((todayMs - prevMs) / 86400_000);
      this.state.profile.currentStreakDays =
        diffDays === 1 ? this.state.profile.currentStreakDays + 1 : 1;
    }
    this.state.profile.lastActiveDate = today;
    this.state.profile.totalRunsCompleted += 1;
    this.state.profile.totalRetrievals += this.totalRetrievals;

    const log: SessionLog = {
      id: `sess_${endedNow.getTime()}_${Math.floor(Math.random() * 1000)}`,
      startedAt: this.runStartedIso,
      endedAt: endedNow.toISOString(),
      durationMs,
      retrievals: this.totalRetrievals,
      correct: this.correctCount,
      arpm,
      score: this.score,
      maxCombo: this.maxCombo,
      bossCleared,
      wordsMastered: this.examLockedCount,
      leechesTriggered: this.leechesTriggered,
    };
    this.state.sessions.push(log);
    void this.storage.saveState(this.state);

    return summary;
  }

  abandonRun(): void {
    this.currentPrompt = null;
    this.mode = 'dashboard';
    this.wave = 'signal_sweep';
    this.quarantine.reset();
    void this.storage.saveState(this.state);
  }

  getHudSnapshot(nowMs: number = performance.now()): HudSnapshot {
    const meta = WAVE_META[this.wave];
    const waveTotal =
      this.wave === 'boss_redemption'
        ? Math.max(1, this.quarantine.pendingCount() + this.quarantine.getPurgedCount())
        : this.wave === 'relic_draft' || this.wave === 'run_complete'
          ? 1
          : Math.max(1, this.waveTotals[this.wave]);

    return {
      mode: this.mode,
      wave: this.wave,
      waveNumber: meta.num,
      waveLabel: meta.label,
      wavePromptIndex: Math.min(waveTotal, this.waveCompleted + (this.currentPrompt ? 1 : 0)),
      wavePromptTotal: waveTotal,
      totalRetrievals: this.totalRetrievals,
      correctCount: this.correctCount,
      score: this.score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      overclockPct: this.overclockPct,
      bossHp: this.bossHp,
      bossMaxHp: this.bossMaxHp,
      quarantine: this.quarantine.getHudItems(this.totalRetrievals, nowMs),
      activeRelic: this.activeRelic ? { ...this.activeRelic } : null,
      muted: this.audio.isMuted(),
      showCnGlossInStage2: Boolean(this.state.profile.showCnGlossInStage2),
      audioMode: this.audio.getAudioMode(),
      mappedClipCount: this.audio.getMappedClipCount(),
      isSandboxed: this.storage.getIsSandboxed(),
      storageBackend: this.storage.getBackendKind(),
      elapsedMs: this.runStartedAtMs > 0 ? Math.max(0, Math.round(nowMs - this.runStartedAtMs)) : 0,
    };
  }
}
