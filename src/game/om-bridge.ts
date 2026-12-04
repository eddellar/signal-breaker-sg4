import { AudioEngine } from '../engine/audio';
import { checkSpellingAttempt, generateLetterTiles } from '../engine/bre-spelling';
import { evaluateDiagnostic } from '../engine/diagnostic';
import {
  computeMaxIntervalDays,
  createInitialLearnerCard,
  mapTelemetryToRating,
  reviewLearnerCard,
} from '../engine/fsrs';
import { QuarantineQueue } from '../engine/quarantine';
import {
  createDefaultProfile,
  createEmptyPersistedState,
  normalizePersistedState,
  StorageService,
} from '../engine/storage';
import type {
  DiagnosticResponse,
  OmGameBridge,
  OmSelfTestResult,
  PriorityTier,
  RelicId,
  SprintTrack,
  UkUsVariantsData,
  VocabItem,
} from '../types';
import { buildGamePrompt, refreshPromptCnHint } from './prompts';
import { getEffectiveTierOrder, SignalBreakerController } from './run-controller';

export interface OmBridgeHooks {
  controller: SignalBreakerController;
  ukUsVariants: UkUsVariantsData;
  onActionStartRun?: () => void;
  onActionStartDiagnostic?: () => void;
  onActionOpenDashboard?: () => void;
  onActionRefreshUi?: () => void;
  onActionChooseRelic?: (id: RelicId | null) => void;
}

declare global {
  interface Window {
    __omGame?: OmGameBridge;
  }
}

/**
 * Registers the OpenGame-compatible `window.__omGame` QA & verification bridge.
 * Strictly keeps `getState()` under 4 KiB (never serializes the word bank).
 */
export function registerOmGameBridge(hooks: OmBridgeHooks): OmGameBridge {
  const { controller, ukUsVariants } = hooks;

  const getState = (): Record<string, unknown> => {
    const hud = controller.getHudSnapshot();
    const prompt = controller.getCurrentPrompt();
    const metrics = controller.getDashboardMetrics();

    return {
      mode: hud.mode,
      wave: hud.wave,
      waveNumber: hud.waveNumber,
      wavePromptIndex: hud.wavePromptIndex,
      wavePromptTotal: hud.wavePromptTotal,
      score: hud.score,
      combo: hud.combo,
      maxCombo: hud.maxCombo,
      bossHp: hud.bossHp,
      bossMaxHp: hud.bossMaxHp,
      quarantineCount: hud.quarantine.length,
      activeRelic: hud.activeRelic?.id ?? null,
      muted: hud.muted,
      showCnGlossInStage2: hud.showCnGlossInStage2,
      audioMode: hud.audioMode,
      mappedClipCount: hud.mappedClipCount,
      isSandboxed: hud.isSandboxed,
      storageBackend: hud.storageBackend,
      track: controller.getPersistedState().profile.track,
      includeBridge: metrics.includeBridge,
      activePoolTotal: metrics.activePoolTotal,
      dueNowCount: metrics.dueNowCount,
      examLockedCount: metrics.examLockedCount,
      currentPrompt: prompt
        ? {
            uid: prompt.uid,
            wordId: prompt.wordId,
            stage: prompt.stage,
            format: prompt.format,
            inputMode: prompt.inputMode,
            choiceCount: prompt.choices?.length ?? 0,
            isQuarantineRetry: prompt.isQuarantineRetry,
          }
        : null,
    };
  };

  const getStats = (): Record<string, unknown> => {
    const profile = controller.getPersistedState().profile;
    const metrics = controller.getDashboardMetrics();
    return {
      sprintMode: profile.sprintMode,
      track: profile.track,
      includeBridge: metrics.includeBridge,
      showCnGlossInStage2: metrics.showCnGlossInStage2,
      totalBankItems: metrics.totalBankItems,
      activePoolTotal: metrics.activePoolTotal,
      tierBreakdown: metrics.tierBreakdown,
      examLockedCount: metrics.examLockedCount,
      stage3Count: metrics.stage3Count,
      stage2Count: metrics.stage2Count,
      stage1Count: metrics.stage1Count,
      dueNowCount: metrics.dueNowCount,
      leechCount: metrics.leechCount,
      totalRunsCompleted: profile.totalRunsCompleted,
      totalRetrievals: profile.totalRetrievals,
      avgArpm: metrics.avgArpm,
      currentStreakDays: profile.currentStreakDays,
      storageBackend: metrics.storageBackend,
      audioMode: metrics.audioMode,
      mappedClipCount: metrics.mappedClipCount,
    };
  };

  const sendAction = (action: { type: string; payload?: unknown }): Record<string, unknown> => {
    const type = action?.type;

    if (type === 'start_run') {
      if (hooks.onActionStartRun) {
        hooks.onActionStartRun();
      } else {
        controller.startRun();
      }
      return { ok: true, state: getState() };
    }

    if (type === 'start_diagnostic') {
      hooks.onActionStartDiagnostic?.();
      return { ok: true, state: getState() };
    }

    if (type === 'open_dashboard') {
      controller.abandonRun();
      hooks.onActionOpenDashboard?.();
      return { ok: true, state: getState() };
    }

    if (type === 'toggle_mute') {
      const nextMuted = !controller.getHudSnapshot().muted;
      void controller.setMuted(nextMuted);
      hooks.onActionRefreshUi?.();
      return { ok: true, muted: nextMuted };
    }

    if (type === 'set_track') {
      const nextTrack = action.payload as SprintTrack;
      if (nextTrack === 'A' || nextTrack === 'B' || nextTrack === 'C') {
        void controller.setTrack(nextTrack);
        hooks.onActionRefreshUi?.();
        return { ok: true, state: getState() };
      }
      return { ok: false, error: `Invalid track: ${String(action.payload)}` };
    }

    if (type === 'set_include_bridge') {
      void controller.setIncludeBridge(Boolean(action.payload));
      hooks.onActionRefreshUi?.();
      return { ok: true, state: getState() };
    }

    if (type === 'set_cn_hints') {
      void controller.setShowCnGlossInStage2(Boolean(action.payload));
      hooks.onActionRefreshUi?.();
      return { ok: true, showCnGlossInStage2: controller.getShowCnGlossInStage2(), state: getState() };
    }

    if (type === 'choose_relic') {
      const id = (action.payload as RelicId | null | undefined) ?? controller.getRelicDraftOptions()[0]?.id ?? null;
      if (hooks.onActionChooseRelic) {
        hooks.onActionChooseRelic(id);
      } else {
        controller.chooseRelic(id);
      }
      return { ok: true, state: getState() };
    }

    if (type === 'answer_correct' || type === 'answer_wrong' || type === 'answer_choice' || type === 'answer_text') {
      const prompt = controller.getCurrentPrompt();
      if (!prompt) {
        return { ok: false, error: 'No active prompt' };
      }

      let evalResult;
      if (prompt.inputMode === 'choice' && prompt.choices) {
        let choiceId: string;
        if (type === 'answer_choice' && typeof action.payload === 'string') {
          choiceId = action.payload;
        } else if (type === 'answer_wrong') {
          choiceId = prompt.choices.find((c) => !c.isCorrect)?.id ?? prompt.choices[0].id;
        } else {
          choiceId = prompt.choices.find((c) => c.isCorrect)?.id ?? prompt.choices[0].id;
        }
        evalResult = controller.submitChoiceAnswer(choiceId, { rtMs: 1200 });
      } else {
        const text =
          type === 'answer_text' && typeof action.payload === 'string'
            ? action.payload
            : type === 'answer_wrong'
              ? 'zzzzwrong'
              : (prompt.expectedAnswer ?? prompt.item.headword);
        evalResult = controller.submitProductionAnswer(text, { rtMs: 2200 });
      }

      const next = controller.advanceAfterFeedback();
      hooks.onActionRefreshUi?.();
      return {
        ok: true,
        correct: evalResult.correct,
        rating: evalResult.rating,
        wave: next.wave,
        state: getState(),
      };
    }

    if (type === 'swift_skip') {
      const skipped = controller.swiftSkipCurrent();
      hooks.onActionRefreshUi?.();
      return { ok: Boolean(skipped), skippedWordId: skipped?.skippedWordId ?? null, state: getState() };
    }

    if (type === 'advance') {
      const next = controller.advanceAfterFeedback();
      hooks.onActionRefreshUi?.();
      return { ok: true, wave: next.wave, state: getState() };
    }

    return { ok: false, error: `Unknown action type: ${String(type)}` };
  };

  const runSelfTests = (): { passed: boolean; count: number; results: OmSelfTestResult[] } => {
    const results: OmSelfTestResult[] = [];
    const test = (name: string, fn: () => string) => {
      try {
        const detail = fn();
        results.push({ name, passed: true, detail });
      } catch (err) {
        results.push({
          name,
          passed: false,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    };

    // 1. FSRS-5 scheduling & exam-horizon maxInterval cap
    test('fsrs_scheduling_and_cap', () => {
      const prof = createDefaultProfile(new Date('2026-12-01T00:00:00Z'));
      prof.sprintMode = '14d';
      const cap14 = computeMaxIntervalDays('14d', 14);
      if (cap14 < 5 || cap14 > 14) throw new Error(`Invalid 14d cap: ${cap14}`);
      const card = createInitialLearnerCard('sg4_test_v', new Date('2026-12-01T00:00:00Z'));
      const res = reviewLearnerCard(card, {
        profile: prof,
        rating: 3,
        rtMs: 2100,
        format: '1A_recog',
        now: new Date('2026-12-01T00:00:00Z'),
      });
      if (res.card.fsrs.reps !== 1 || res.card.fsrs.stability <= 0) {
        throw new Error('FSRS failed to advance stability/reps');
      }
      return `cap14=${cap14}d, S=${res.card.fsrs.stability}`;
    });

    // 2. Implicit RT + Hint rating mapper
    test('implicit_rating_mapper', () => {
      const rEasy = mapTelemetryToRating({ correct: true, rtMs: 1200, timeBudgetMs: 5000 });
      const rMash = mapTelemetryToRating({ correct: true, rtMs: 200, timeBudgetMs: 5000 });
      const rGood = mapTelemetryToRating({ correct: true, rtMs: 2600, timeBudgetMs: 5000 });
      const rHard = mapTelemetryToRating({ correct: true, rtMs: 4200, timeBudgetMs: 5000 });
      const rAgain = mapTelemetryToRating({ correct: false, rtMs: 1500, timeBudgetMs: 5000 });
      if (rEasy !== 4 || rMash !== 3 || rGood !== 3 || rHard !== 2 || rAgain !== 1) {
        throw new Error(`Unexpected ratings: ${[rEasy, rMash, rGood, rHard, rAgain].join(',')}`);
      }
      return 'Easy=4, AntiMash=3, Good=3, Hard=2, Again=1';
    });

    // 3. Quarantine expanding re-queue + Leech circuit-breaker + Boss Redemption purge
    test('quarantine_expanding_requeue_and_leech', () => {
      const q = new QuarantineQueue();
      const m1 = q.recordMiss('w1', 'elicit', 1, 1, 1, 1000);
      if (m1.triggerLeech) throw new Error('Should not trigger leech on 1st miss');
      if (q.peekDueEntry(2, 5000, 'w2') !== null) {
        throw new Error('Re-queued too early before +3 prompts');
      }
      const due1 = q.peekDueEntry(5, 30000, 'w2');
      if (!due1 || due1.wordId !== 'w1') throw new Error('Step 1 failed to surface at +4 prompts');
      q.recordMiss('w1', 'elicit', 1, 2, 5, 30000);
      const m3 = q.recordMiss('w1', 'elicit', 1, 3, 9, 60000);
      if (!m3.triggerLeech) throw new Error('Failed to trigger Leech on 3rd run miss');
      const bossPurge = q.recordSuccess('w1', 20, 120000, true);
      if (!bossPurge.purged || q.hasPending()) throw new Error('Boss Redemption failed to purge');
      return 'Step1 spacing, 3-miss Leech trigger, and Boss purge verified';
    });

    // 4. POS-locked high-signal distractors on real bank item
    test('pos_locked_distractors', () => {
      const sample = controller.bank[0];
      if (!sample) throw new Error('Word bank empty');
      const choices = controller.distractors.buildStage1MeaningChoices(sample);
      const correctCount = choices.filter((c) => c.isCorrect).length;
      if (choices.length !== 4 || correctCount !== 1) {
        throw new Error(`Invalid choice count=${choices.length}, correct=${correctCount}`);
      }
      return `4 unique choices built for "${sample.headword}" (${sample.pos})`;
    });

    // 5. British English spelling validator + soft AmE warning + mobile letter tiles
    test('bre_spelling_and_soft_ame_warning', () => {
      const sample =
        controller.bank.find((it) => it.headword.toLowerCase() === 'sceptical') ??
        controller.bank[0];
      if (!sample) throw new Error('Word bank empty');
      const exact = checkSpellingAttempt(
        sample.headword,
        sample,
        sample.headword,
        [sample.headword],
        ukUsVariants,
      );
      if (!exact.exactMatch) throw new Error('Canonical UK spelling rejected');

      // Test AmE soft warning specifically on sceptical -> skeptical
      const syntheticItem = {
        ...sample,
        headword: 'sceptical',
        olevel_cloze: { ...sample.olevel_cloze, answer: 'sceptical', accepted_forms: ['sceptical'] },
      };
      const soft = checkSpellingAttempt(
        'skeptical',
        syntheticItem,
        'sceptical',
        ['sceptical'],
        ukUsVariants,
      );
      if (soft.exactMatch || !soft.softUsWarning) {
        throw new Error('Failed to emit soft AmE warning for "skeptical"');
      }
      const tiles = generateLetterTiles('mitigate');
      if (tiles.length < 4) throw new Error('Too few letter tiles generated');
      return `UK exact ok, US soft-nudge ok, tiles=${tiles.length}`;
    });

    // 6. Diagnostic LexTALE bluff calibration & Track routing
    test('diagnostic_bluff_and_track_routing', () => {
      const responses: DiagnosticResponse[] = [];
      for (let i = 0; i < 8; i++) responses.push({ itemId: `b1_${i}`, band: 1, isPseudoword: false, correct: true, bluffedPseudoword: false, rtMs: 1800 });
      for (let i = 0; i < 12; i++) responses.push({ itemId: `b2_${i}`, band: 2, isPseudoword: false, correct: true, bluffedPseudoword: false, rtMs: 2100 });
      for (let i = 0; i < 10; i++) responses.push({ itemId: `b3_${i}`, band: 3, isPseudoword: false, correct: i < 8, bluffedPseudoword: false, rtMs: 2500 });
      for (let i = 0; i < 8; i++) responses.push({ itemId: `b4_${i}`, band: 4, isPseudoword: false, correct: i < 6, bluffedPseudoword: false, rtMs: 2700 });
      for (let i = 0; i < 4; i++) responses.push({ itemId: `pw_${i}`, band: 0, isPseudoword: true, correct: true, bluffedPseudoword: false, rtMs: 1900 });
      const res = evaluateDiagnostic(responses);
      if (res.track !== 'C' || !res.assumedKnownBands.includes(1)) {
        throw new Error(`Expected Track C with Band 1 skipped, got Track ${res.track}`);
      }
      return `Track=${res.track}, CEFR=${res.estimatedCefr}, bluffs=${res.pseudowordBluffs}`;
    });

    // 7. State budget (<4 KiB) & Backup export/import merge round-trip
    test('state_budget_and_backup_roundtrip', () => {
      const stateBytes = new TextEncoder().encode(JSON.stringify(getState())).length;
      if (stateBytes >= 4096) {
        throw new Error(`getState() exceeded 4 KiB cap: ${stateBytes} bytes`);
      }
      const svc = new StorageService();
      const s1 = createEmptyPersistedState(new Date('2026-12-01T00:00:00Z'));
      const s2 = createEmptyPersistedState(new Date('2026-12-01T01:00:00Z'));
      s2.cards['sg4_mitigate_v'] = createInitialLearnerCard('sg4_mitigate_v');
      s2.cards['sg4_mitigate_v'].reviewCount = 2;
      s2.cards['sg4_mitigate_v'].lastReviewedAt = '2026-12-01T01:00:00Z';

      const code = svc.exportTransferCode(s2);
      const parsed = svc.parseBackupPayload(code);
      const { merged, summary } = svc.mergeImportedState(s1, parsed);
      if (summary.cardsAdded !== 1 || !merged.cards['sg4_mitigate_v']) {
        throw new Error('Backup transfer round-trip failed');
      }
      return `getState=${stateBytes}B (<4KiB), backup merge ok`;
    });

    // 8. Portable-file conflict merge & sandbox-safe fallback
    test('portable_storage_merge_and_fallback', () => {
      const svc = new StorageService();
      const fileState = createEmptyPersistedState(new Date('2026-12-01T08:00:00Z'));
      const idbState = createEmptyPersistedState(new Date('2026-12-01T09:00:00Z'));

      const cardA = createInitialLearnerCard('sg4_word_a', new Date('2026-12-01T08:00:00Z'));
      cardA.reviewCount = 3;
      cardA.lastReviewedAt = '2026-12-01T08:30:00Z';
      fileState.cards['sg4_word_a'] = cardA;

      const cardAOlder = createInitialLearnerCard('sg4_word_a', new Date('2026-12-01T07:00:00Z'));
      cardAOlder.reviewCount = 1;
      cardAOlder.lastReviewedAt = '2026-12-01T07:00:00Z';
      idbState.cards['sg4_word_a'] = cardAOlder;

      const cardB = createInitialLearnerCard('sg4_word_b', new Date('2026-12-01T09:00:00Z'));
      cardB.reviewCount = 2;
      cardB.lastReviewedAt = '2026-12-01T09:00:00Z';
      idbState.cards['sg4_word_b'] = cardB;

      const { merged, summary } = svc.mergeImportedState(fileState, idbState);
      if (
        merged.cards['sg4_word_a']?.reviewCount !== 3 ||
        merged.cards['sg4_word_b']?.reviewCount !== 2 ||
        summary.cardsAdded !== 1
      ) {
        throw new Error('Portable vs IndexedDB newest-timestamp merge failed');
      }
      const validBackends = ['portable-file', 'indexeddb', 'localstorage', 'memory'];
      if (!validBackends.includes(controller.getStorageBackend())) {
        throw new Error(`Invalid active backend: ${controller.getStorageBackend()}`);
      }
      return `backend=${controller.getStorageBackend()}, audio=${controller.getAudioMode()} (${controller.getMappedClipCount()} clips), merge ok`;
    });

    // 9. Track A/B/C + Bridge tier prioritization & v1.0 -> v2.0 profile migration
    test('track_tier_priority_and_v1_migration', () => {
      const orderA = getEffectiveTierOrder('A', true).join('>');
      const orderB = getEffectiveTierOrder('B', false).join('>');
      const orderBBridge = getEffectiveTierOrder('B', true).join('>');
      const orderC = getEffectiveTierOrder('C', false).join('>');
      const orderCBridge = getEffectiveTierOrder('C', true).join('>');
      if (
        orderA !== 'Bridge>P0>P1>P2' ||
        orderB !== 'P0>P1>P2' ||
        orderBBridge !== 'Bridge>P0>P1>P2' ||
        orderC !== 'P1>P2>P0' ||
        orderCBridge !== 'Bridge>P1>P2>P0'
      ) {
        throw new Error(`Unexpected tier orderings: ${[orderA, orderB, orderBBridge, orderC, orderCBridge].join(' | ')}`);
      }

      // v1.0 legacy profile lacking `includeBridge` must migrate cleanly based on track === 'A'
      const legacyA = createEmptyPersistedState(new Date('2026-12-01T00:00:00Z'));
      legacyA.profile.track = 'A';
      delete (legacyA.profile as unknown as Record<string, unknown>).includeBridge;
      const migratedA = normalizePersistedState(legacyA);
      if (migratedA.profile.includeBridge !== true) {
        throw new Error('v1 Track A profile failed to default includeBridge=true');
      }

      const legacyC = createEmptyPersistedState(new Date('2026-12-01T00:00:00Z'));
      legacyC.profile.track = 'C';
      delete (legacyC.profile as unknown as Record<string, unknown>).includeBridge;
      const migratedC = normalizePersistedState(legacyC);
      if (migratedC.profile.includeBridge !== false) {
        throw new Error('v1 Track C profile failed to default includeBridge=false');
      }

      // Verify run-controller filters Bridge out when includeBridge=false & prioritizes P1 first on Track C
      const sampleBase = controller.bank[0];
      if (!sampleBase) throw new Error('Empty bank');
      const tiers: PriorityTier[] = ['Bridge', 'P0', 'P1', 'P2'];
      const synthBank: VocabItem[] = [];
      for (const tier of tiers) {
        for (let i = 0; i < 6; i++) {
          synthBank.push({
            ...sampleBase,
            id: `sg4_t_${tier.toLowerCase()}_${i}`,
            headword: `${tier.toLowerCase()}word${i}`,
            tier,
            confusable_distractors: [
              { word: `alt1_${tier}_${i}`, trap_type: 'semantic_near', why_wrong: 'x' },
              { word: `alt2_${tier}_${i}`, trap_type: 'morphological', why_wrong: 'y' },
              { word: `alt3_${tier}_${i}`, trap_type: 'phonetic', why_wrong: 'z' },
            ],
          });
        }
      }
      const synthIdx = {
        version: 1,
        byPos: { [sampleBase.pos]: synthBank.map((x) => x.id) },
        byCategory: {},
        byTier: {},
      };
      const mkCtrl = (track: SprintTrack, includeBridge: boolean) => {
        const st = createEmptyPersistedState(new Date('2026-12-02T00:00:00Z'));
        st.profile.track = track;
        st.profile.includeBridge = includeBridge;
        const aud = new AudioEngine();
        aud.init({ version: 1, sprites: {}, clips: {} }, true);
        return new SignalBreakerController({
          bank: synthBank,
          distractorIndex: synthIdx,
          ukUsVariants,
          state: st,
          storage: new StorageService(),
          audio: aud,
        });
      };

      const ctrlA = mkCtrl('A', true);
      if (ctrlA.getDashboardMetrics().activePoolTotal !== 24 || ctrlA.startRun().prompt.item.tier !== 'Bridge') {
        throw new Error('Track A failed to start with Bridge tier');
      }
      const ctrlB = mkCtrl('B', false);
      if (ctrlB.getDashboardMetrics().activePoolTotal !== 18 || ctrlB.startRun().prompt.item.tier !== 'P0') {
        throw new Error('Track B (includeBridge=false) failed to exclude Bridge / start with P0');
      }
      const ctrlC = mkCtrl('C', false);
      if (ctrlC.startRun().prompt.item.tier !== 'P1') {
        throw new Error('Track C failed to prioritize P1 first');
      }

      return 'Track A/B/C tier order, Bridge filter, and v1->v2 migration verified';
    });

    // 10. Track A bilingual ramp & Stage 2 CN hints toggle
    test('track_a_bilingual_ramp_and_stage2_cn_hints', () => {
      const sample = controller.bank[0];
      if (!sample) throw new Error('Empty bank');

      const st = createEmptyPersistedState(new Date('2026-12-02T00:00:00Z'));
      if (st.profile.track !== 'B' || st.profile.includeBridge !== false || st.profile.showCnGlossInStage2 !== false) {
        throw new Error('Fresh Track B profile should default includeBridge=false and showCnGlossInStage2=false');
      }

      const aud = new AudioEngine();
      aud.init({ version: 1, sprites: {}, clips: {} }, true);
      const localCtrl = new SignalBreakerController({
        bank: controller.bank.slice(0, Math.min(20, controller.bank.length)),
        distractorIndex: {
          version: 1,
          byPos: { [sample.pos]: controller.bank.slice(0, 10).map((x) => x.id) },
          byCategory: {},
          byTier: {},
        },
        ukUsVariants,
        state: st,
        storage: new StorageService(),
        audio: aud,
      });

      // Switching to Track A must auto-enable BOTH includeBridge and showCnGlossInStage2
      void localCtrl.setTrack('A');
      if (!localCtrl.getPersistedState().profile.includeBridge || !localCtrl.getShowCnGlossInStage2()) {
        throw new Error('setTrack(A) failed to auto-enable includeBridge and showCnGlossInStage2');
      }

      // Switching to Track B leaves showCnGlossInStage2 under user control until toggled
      void localCtrl.setTrack('B');
      if (!localCtrl.getShowCnGlossInStage2()) {
        throw new Error('setTrack(B) unexpectedly overwrote user showCnGlossInStage2 state');
      }
      void localCtrl.setShowCnGlossInStage2(false);
      if (localCtrl.getShowCnGlossInStage2() || localCtrl.getDashboardMetrics().showCnGlossInStage2) {
        throw new Error('setShowCnGlossInStage2(false) failed to disable hints');
      }

      // Stage 2 prompt surfaces CN gloss only when showCnGlossInStage2 === true & toggles cleanly via refreshPromptCnHint
      const pOn = buildGamePrompt({
        item: sample,
        stage: 2,
        format: '2A_cloze',
        wave: 'context_shield',
        distractors: controller.distractors,
        muted: true,
        showCnGlossInStage2: true,
        activeRelic: null,
      });
      if (!pOn.stemSecondary?.includes(sample.cn_gloss) || pOn.cnCue !== sample.cn_gloss) {
        throw new Error('Stage 2 prompt missing CN gloss when showCnGlossInStage2=true');
      }
      const pOff = refreshPromptCnHint(pOn, false);
      if (pOff.stemSecondary?.includes(sample.cn_gloss) || pOff.cnCue !== undefined) {
        throw new Error('Stage 2 prompt leaked CN gloss when showCnGlossInStage2=false');
      }

      return 'Track A auto-bilingual ramp, Stage 2 CN cue toggle, and live prompt refresh verified';
    });

    const passed = results.every((r) => r.passed);
    return { passed, count: results.length, results };
  };

  const bridge: OmGameBridge = {
    getState,
    getStats,
    sendAction,
    runSelfTests,
  };

  if (typeof window !== 'undefined') {
    window.__omGame = bridge;
  }
  return bridge;
}
