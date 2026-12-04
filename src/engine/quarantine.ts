import { GAME_CONFIG } from '../config';
import type { MasteryStage, QuarantineEntry, QuarantineHudItem } from '../types';

export interface QuarantineMissOutcome {
  entry: QuarantineEntry;
  triggerLeech: boolean;
}

export interface QuarantineSuccessOutcome {
  purged: boolean;
  advancedToStep?: 2 | 3;
}

/**
 * Intra-session expanding micro-spacing queue (+30s -> +2m -> Boss Redemption).
 * Ensures missed words clear echoic memory before re-testing and guarantees
 * mandatory end-of-run redemption before graduating to macro FSRS relearning.
 */
export class QuarantineQueue {
  private readonly entries = new Map<string, QuarantineEntry>();
  private readonly allMissedIds = new Set<string>();
  private purgedCount = 0;

  recordMiss(
    wordId: string,
    headword: string,
    stageAtMiss: MasteryStage,
    lifetimeLapses: number,
    currentPromptIndex: number,
    nowMs: number,
  ): QuarantineMissOutcome {
    this.allMissedIds.add(wordId);
    const prev = this.entries.get(wordId);
    const missesInRun = (prev?.missesInRun ?? 0) + 1;
    const stepOffset =
      GAME_CONFIG.quarantine.step1MinPrompts +
      (missesInRun % 2 === 0 ? 1 : 0);

    const entry: QuarantineEntry = {
      wordId,
      headword,
      missesInRun,
      stageAtMiss,
      step: 1,
      dueAfterPromptCount: currentPromptIndex + stepOffset,
      dueAtMs: nowMs + GAME_CONFIG.quarantine.step1DelayMs,
      leechShown: prev?.leechShown ?? false,
    };

    this.entries.set(wordId, entry);

    const hitLeechThreshold =
      missesInRun >= GAME_CONFIG.quarantine.leechRunMissThreshold ||
      lifetimeLapses >= GAME_CONFIG.quarantine.leechLifetimeLapseThreshold;
    const triggerLeech = hitLeechThreshold && !entry.leechShown;

    return { entry, triggerLeech };
  }

  markLeechShown(wordId: string): void {
    const entry = this.entries.get(wordId);
    if (entry) {
      entry.leechShown = true;
    }
  }

  recordSuccess(
    wordId: string,
    currentPromptIndex: number,
    nowMs: number,
    inBossRedemption: boolean,
  ): QuarantineSuccessOutcome {
    const entry = this.entries.get(wordId);
    if (!entry) {
      return { purged: false };
    }

    if (inBossRedemption || entry.step === 3) {
      this.entries.delete(wordId);
      this.purgedCount += 1;
      return { purged: true };
    }

    if (entry.step === 1) {
      const gapPrompts =
        GAME_CONFIG.quarantine.step2MinPrompts +
        (entry.missesInRun % 3);
      entry.step = 2;
      entry.dueAfterPromptCount = currentPromptIndex + gapPrompts;
      entry.dueAtMs = nowMs + GAME_CONFIG.quarantine.step2DelayMs;
      return { purged: false, advancedToStep: 2 };
    }

    // Step 2 cleared -> parks at Step 3 for End-of-Run Boss Redemption confirmation
    entry.step = 3;
    entry.dueAfterPromptCount = Number.MAX_SAFE_INTEGER;
    entry.dueAtMs = Number.MAX_SAFE_INTEGER;
    return { purged: false, advancedToStep: 3 };
  }

  /**
   * Returns the highest-priority Step 1 or Step 2 Quarantine entry ready for re-injection.
   * Respects minimum prompt-count spacing so a missed word never repeats back-to-back.
   */
  peekDueEntry(currentPromptIndex: number, nowMs: number, lastWordId?: string): QuarantineEntry | null {
    let best: QuarantineEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.step === 3) continue;
      if (entry.wordId === lastWordId) continue;

      const promptReady = currentPromptIndex >= entry.dueAfterPromptCount;
      const timeReady =
        nowMs >= entry.dueAtMs &&
        currentPromptIndex >= entry.dueAfterPromptCount - 1;

      if (!promptReady && !timeReady) continue;

      if (!best) {
        best = entry;
      } else if (entry.step < best.step) {
        best = entry;
      } else if (entry.step === best.step && entry.dueAtMs < best.dueAtMs) {
        best = entry;
      }
    }
    return best;
  }

  /**
   * Returns the next remaining Quarantine entry for the mandatory End-of-Run Boss Redemption wave.
   */
  peekNextBossRedemption(lastWordId?: string): QuarantineEntry | null {
    const list = Array.from(this.entries.values());
    if (list.length === 0) return null;

    // Prefer a different word than the one just answered if >1 remain
    const candidates = list.length > 1 && lastWordId
      ? list.filter((e) => e.wordId !== lastWordId)
      : list;

    candidates.sort((a, b) => a.step - b.step || b.missesInRun - a.missesInRun);
    return candidates[0] ?? list[0] ?? null;
  }

  has(wordId: string): boolean {
    return this.entries.has(wordId);
  }

  getEntry(wordId: string): QuarantineEntry | undefined {
    return this.entries.get(wordId);
  }

  pendingCount(): number {
    return this.entries.size;
  }

  hasPending(): boolean {
    return this.entries.size > 0;
  }

  getPurgedCount(): number {
    return this.purgedCount;
  }

  getAllMissedWordIds(): string[] {
    return Array.from(this.allMissedIds);
  }

  getHudItems(currentPromptIndex: number, nowMs: number): QuarantineHudItem[] {
    return Array.from(this.entries.values())
      .sort((a, b) => a.step - b.step || a.dueAtMs - b.dueAtMs)
      .map((entry) => {
        const isDue =
          entry.step !== 3 &&
          (currentPromptIndex >= entry.dueAfterPromptCount || nowMs >= entry.dueAtMs);
        const readyInSec =
          entry.step === 3
            ? 0
            : Math.max(0, Math.ceil((entry.dueAtMs - nowMs) / 1000));
        return {
          wordId: entry.wordId,
          headword: entry.headword,
          step: entry.step,
          readyInSec,
          isDue,
        };
      });
  }

  reset(): void {
    this.entries.clear();
    this.allMissedIds.clear();
    this.purgedCount = 0;
  }
}
