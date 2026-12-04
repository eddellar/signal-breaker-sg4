import { GAME_CONFIG } from '../config';
import type { TimerUrgency } from '../game/vfx-canvas';
import type {
  AnswerEvaluation,
  DiagnosticItem,
  GamePrompt,
  PromptChoice,
} from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function speakerSvg(size = 18): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
}

function formatSentenceWithBlank(sentence: string, filledWord?: string): string {
  const escaped = escapeHtml(sentence);
  const blankHtml = filledWord
    ? `<span class="cloze-blank is-filled">${escapeHtml(filledWord)}</span>`
    : `<span class="cloze-blank">____</span>`;
  return escaped.replace(/_{3,}/g, blankHtml);
}

export interface PromptSubmission {
  choiceId?: string;
  typedAnswer?: string;
  timedOut?: boolean;
  rtMs: number;
  usedHint: boolean;
}

export interface PromptViewCallbacks {
  onSubmit: (submission: PromptSubmission) => void;
  onAdvanceReady: () => void;
  onReplayAudio: (wordId: string) => void;
  onSwiftSkip: () => void;
  onTimerTick: (progressElapsed01: number, urgency: TimerUrgency) => void;
}

export class PromptView {
  readonly element: HTMLElement;
  private readonly callbacks: PromptViewCallbacks;

  private prompt: GamePrompt | null = null;
  private startedAt = 0;
  private pausedAccumMs = 0;
  private pauseBeganAt: number | null = null;
  private paused = false;
  private locked = false;
  private usedHint = false;
  private canEarlySkip = false;
  private resolvedAt = 0;
  private muted = false;

  private rafId: number | null = null;
  private advanceTimer: number | null = null;
  private skipGuardTimer: number | null = null;

  private cardEl: HTMLElement | null = null;
  private timerBarEl: HTMLElement | null = null;
  private timerTextEl: HTMLElement | null = null;
  private feedbackSlotEl: HTMLElement | null = null;
  private hintSlotEl: HTMLElement | null = null;
  private typingInputEl: HTMLInputElement | null = null;

  // Mobile tile assembly stack (indexes of pressed tiles)
  private usedTileStack: number[] = [];

  constructor(callbacks: PromptViewCallbacks) {
    this.callbacks = callbacks;
    this.element = document.createElement('section');
    this.element.className = 'prompt-stage';
    this.element.setAttribute('aria-live', 'polite');
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.pauseBeganAt = performance.now();
      this.callbacks.onTimerTick(this.currentProgress01(), 'paused');
    } else if (this.pauseBeganAt !== null) {
      this.pausedAccumMs += performance.now() - this.pauseBeganAt;
      this.pauseBeganAt = null;
    }
  }

  getCardRect(): DOMRect | null {
    return this.cardEl ? this.cardEl.getBoundingClientRect() : null;
  }

  getCurrentPrompt(): GamePrompt | null {
    return this.prompt;
  }

  /** Live-refreshes Stage 2 CN cue / secondary text in-place without resetting timers or choices. */
  refreshCnCue(updatedPrompt: GamePrompt): void {
    if (!this.prompt || this.prompt.uid !== updatedPrompt.uid) return;
    this.prompt = updatedPrompt;
    const stemSlot = this.element.querySelector<HTMLElement>('[data-prompt="stem-slot"]');
    if (!stemSlot) return;
    stemSlot.innerHTML = this.buildStemHtml(updatedPrompt);
    stemSlot.querySelector('[data-prompt="audio-blind"]')?.addEventListener('click', () => {
      this.callbacks.onReplayAudio(updatedPrompt.wordId);
    });
  }

  showPrompt(prompt: GamePrompt, muted: boolean): void {
    this.clearTimers();
    this.prompt = prompt;
    this.muted = muted;
    this.startedAt = performance.now();
    this.pausedAccumMs = 0;
    this.pauseBeganAt = null;
    this.paused = false;
    this.locked = false;
    this.usedHint = false;
    this.canEarlySkip = false;
    this.resolvedAt = 0;
    this.usedTileStack = [];

    this.renderPrompt(prompt);
    this.startTimerLoop();
  }

  private renderPrompt(p: GamePrompt): void {
    const canSkip =
      p.stage === 1 && !p.isQuarantineRetry && !p.isSkipVerification && !p.isProbe;
    const badgeClass =
      p.wave === 'boss_strike' || p.wave === 'boss_redemption'
        ? 'badge-coral'
        : p.isQuarantineRetry
          ? 'badge-amber'
          : p.stage === 3
            ? 'badge-violet'
            : 'badge-cyan';

    const quarantinePill = p.isQuarantineRetry
      ? `<span class="badge badge-amber">Quarantine Retry${p.quarantineStep === 3 ? ' · Boss' : ''}</span>`
      : '';
    const skipVerifyPill = p.isSkipVerification
      ? `<span class="badge badge-violet">Swift-Skip Check</span>`
      : '';
    const probePill = p.isProbe
      ? `<span class="badge badge-green">Retention Probe</span>`
      : '';

    const stemHtml = this.buildStemHtml(p);
    const inputHtml =
      p.inputMode === 'production' ? this.buildProductionHtml(p) : this.buildChoicesHtml(p);
    const hotkeysHtml =
      p.inputMode === 'production'
        ? `
          <span class="hotkey-item"><span class="kbd">Type</span> + <span class="kbd">Enter</span> Submit</span>
          <span class="hotkey-item"><span class="kbd">R</span> UK Audio</span>
          <span class="hotkey-item"><span class="kbd">H</span> Hint</span>
          <span class="hotkey-item"><span class="kbd">Esc</span> Pause</span>
        `
        : `
          <span class="hotkey-item"><span class="kbd">1</span>–<span class="kbd">4</span> Answer</span>
          <span class="hotkey-item"><span class="kbd">R</span> UK Audio</span>
          <span class="hotkey-item"><span class="kbd">H</span> Hint</span>
          ${canSkip ? `<span class="hotkey-item"><span class="kbd">K</span> Already Know</span>` : ''}
          <span class="hotkey-item"><span class="kbd">Esc</span> Pause</span>
        `;

    this.element.innerHTML = `
      <article class="prompt-card ${p.isQuarantineRetry ? 'state-quarantine' : ''}" data-prompt="card">
        <div class="timer-strip">
          <div class="timer-strip-fill" data-prompt="timer-bar" style="transform: scaleX(1)"></div>
        </div>

        <div class="prompt-meta-row">
          <div class="prompt-tags">
            <span class="badge ${badgeClass}">${escapeHtml(p.badgeText)}</span>
            <span class="badge badge-neutral">${escapeHtml(p.item.tier)} &middot; ${escapeHtml(p.item.cefr)}</span>
            ${quarantinePill}
            ${skipVerifyPill}
            ${probePill}
          </div>
          <div class="prompt-tools">
            <button type="button" class="btn btn-sm btn-ghost" data-prompt="audio" title="Replay UK pronunciation (R)">
              ${speakerSvg(15)} <span>UK</span>
            </button>
            <button type="button" class="btn btn-sm btn-ghost" data-prompt="hint" title="Reveal hint (downgrades to Hard) (H)">
              Hint
            </button>
            ${
              canSkip
                ? `<button type="button" class="btn btn-sm btn-ghost" data-prompt="skip" title="Mark as Already Known -> verified next run (K)">Know (K)</button>`
                : ''
            }
            <span class="timer-readout" data-prompt="timer-text">${(p.timeBudgetMs / 1000).toFixed(1)}s</span>
          </div>
        </div>

        <div class="prompt-body">
          <div data-prompt="stem-slot" style="width:100%;display:flex;flex-direction:column;align-items:center;gap:10px">${stemHtml}</div>
          <div data-prompt="hint-slot" style="width:100%;display:flex;justify-content:center"></div>
        </div>

        ${inputHtml}

        <div data-prompt="feedback-slot"></div>
      </article>

      <div class="hotkey-strip" aria-hidden="true">
        ${hotkeysHtml}
      </div>
    `;

    this.cardEl = this.element.querySelector('[data-prompt="card"]');
    this.timerBarEl = this.element.querySelector('[data-prompt="timer-bar"]');
    this.timerTextEl = this.element.querySelector('[data-prompt="timer-text"]');
    this.feedbackSlotEl = this.element.querySelector('[data-prompt="feedback-slot"]');
    this.hintSlotEl = this.element.querySelector('[data-prompt="hint-slot"]');
    this.typingInputEl = this.element.querySelector<HTMLInputElement>('[data-prompt="typing-input"]');

    // Show Root Lens automatic hint immediately if provided by relic
    if (p.rootHint) {
      this.renderHintBanner(p.rootHint, false);
    }

    // Wire buttons
    this.element.querySelector('[data-prompt="audio"]')?.addEventListener('click', () => {
      this.callbacks.onReplayAudio(p.wordId);
    });
    this.element.querySelector('[data-prompt="audio-blind"]')?.addEventListener('click', () => {
      this.callbacks.onReplayAudio(p.wordId);
    });
    this.element.querySelector('[data-prompt="hint"]')?.addEventListener('click', () => {
      this.triggerHint();
    });
    this.element.querySelector('[data-prompt="skip"]')?.addEventListener('click', () => {
      if (!this.locked) this.callbacks.onSwiftSkip();
    });

    if (p.inputMode === 'choice') {
      this.element.querySelectorAll<HTMLButtonElement>('[data-choice-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const choiceId = btn.dataset.choiceId;
          if (choiceId) this.submitChoice(choiceId);
        });
      });
    } else {
      this.wireProductionEvents();
    }
  }

  private buildStemHtml(p: GamePrompt): string {
    if (p.format === '1B_audio' || p.audioOnly) {
      const cueLine = this.muted
        ? `<p class="prompt-cn-cue accent-amber">Audio muted &mdash; Cue: ${escapeHtml(p.item.cn_gloss)} (${escapeHtml(p.item.uk_ipa)})</p>`
        : p.stemSecondary
          ? `<p class="prompt-cn-cue text-muted">${escapeHtml(p.stemSecondary)}</p>`
          : '';
      return `
        <p class="prompt-instruction">${escapeHtml(p.instruction)}</p>
        <div class="audio-blind-box">
          <button type="button" class="audio-pulse-btn" data-prompt="audio-blind">
            ${speakerSvg(22)} <span>Play UK Pronunciation</span>
          </button>
          ${cueLine}
        </div>
      `;
    }

    if (p.format === '1A_recog') {
      return `
        <p class="prompt-instruction">${escapeHtml(p.instruction)}</p>
        <div class="prompt-headword-row">
          <h2 class="prompt-headword">${escapeHtml(p.stemPrimary)}</h2>
        </div>
        <div class="prompt-ipa-row">
          <span class="prompt-ipa">${escapeHtml(p.item.uk_ipa)}</span>
          <span class="prompt-pos">${escapeHtml(p.item.pos)}</span>
        </div>
      `;
    }

    if (p.format === '2B_iyow' || p.format === '3C_summary') {
      const stripped = p.stemPrimary.replace(/^["“]+|["”]+$/g, '');
      return `
        <p class="prompt-instruction">${escapeHtml(p.instruction)}</p>
        <p class="prompt-sentence">
          <span class="iyow-quote">&ldquo;${escapeHtml(stripped)}&rdquo;</span>
          ${p.stemSecondary ? `<br /><span class="text-muted" style="font-size:0.88em">${escapeHtml(p.stemSecondary)}</span>` : ''}
        </p>
        ${p.cnCue && !p.stemSecondary?.includes(p.cnCue) ? `<p class="prompt-cn-cue">${escapeHtml(p.cnCue)}</p>` : ''}
      `;
    }

    // 2A_cloze, 2C_collocation, 3A_typing, 3B_nuance
    return `
      <p class="prompt-instruction">${escapeHtml(p.instruction)}</p>
      <p class="prompt-sentence" data-prompt="sentence">${formatSentenceWithBlank(p.stemPrimary)}</p>
      ${p.stemSecondary ? `<p class="prompt-cn-cue text-muted">${escapeHtml(p.stemSecondary)}</p>` : ''}
      ${p.cnCue && !p.stemSecondary?.includes(p.cnCue) ? `<p class="prompt-cn-cue">${escapeHtml(p.cnCue)}</p>` : ''}
    `;
  }

  private buildChoicesHtml(p: GamePrompt): string {
    const choices = p.choices ?? [];
    const isCompact =
      choices.length > 0 &&
      choices.every((c) => !c.subLabel && c.label.length <= 24);
    const items = choices
      .map(
        (c, idx) => `
          <button type="button" class="choice-btn" data-choice-id="${escapeHtml(c.id)}" data-choice-idx="${idx}">
            <span class="choice-key">${idx + 1}</span>
            <span class="choice-content">
              <span class="choice-primary">${escapeHtml(c.label)}</span>
              ${c.subLabel ? `<span class="choice-secondary">${escapeHtml(c.subLabel)}</span>` : ''}
            </span>
          </button>
        `
      )
      .join('');
    return `<div class="choice-grid${isCompact ? ' is-compact' : ''}" role="group" aria-label="Answer choices">${items}</div>`;
  }

  private buildProductionHtml(p: GamePrompt): string {
    const tiles = p.letterTiles ?? [];
    const tileButtons = tiles
      .map(
        (tile, idx) => `
          <button type="button" class="tile-btn" data-tile-idx="${idx}" data-tile-val="${escapeHtml(tile)}">
            ${escapeHtml(tile)}
          </button>
        `
      )
      .join('');

    return `
      <div class="production-wrap">
        ${p.prefixMask ? `<div class="prefix-mask" aria-label="Letter pattern">${escapeHtml(p.prefixMask)}</div>` : ''}
        <form class="typing-row" data-prompt="typing-form" autocomplete="off">
          <input
            type="text"
            class="typing-input"
            data-prompt="typing-input"
            placeholder="Type British English word..."
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="done"
            aria-label="Type your British English answer"
          />
          <button type="submit" class="btn btn-primary btn-lg" data-prompt="submit-btn">Lock In</button>
        </form>
        ${
          tiles.length > 0
            ? `
              <div class="tile-dock-header">
                <span>Tap syllable / letter tiles (no autocorrect)</span>
                <div style="display:flex;gap:6px">
                  <button type="button" class="btn btn-sm btn-ghost" data-prompt="tile-back">&larr; Del</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-prompt="tile-clear">Clear</button>
                </div>
              </div>
              <div class="tile-grid" data-prompt="tile-grid">${tileButtons}</div>
            `
            : ''
        }
      </div>
    `;
  }

  private wireProductionEvents(): void {
    const form = this.element.querySelector<HTMLFormElement>('[data-prompt="typing-form"]');
    form?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submitTyped();
    });

    // If learner clears the text field via keyboard, release all tapped tiles automatically
    this.typingInputEl?.addEventListener('input', () => {
      if (this.typingInputEl && this.typingInputEl.value === '' && this.usedTileStack.length > 0) {
        this.usedTileStack = [];
        this.element.querySelectorAll<HTMLButtonElement>('[data-tile-idx]').forEach((b) => {
          b.classList.remove('is-used');
          b.disabled = false;
        });
      }
    });

    // Auto-focus typing input on desktop pointers (avoid popping soft keyboard unexpectedly on tiny touch screens)
    const isDesktop = window.matchMedia && window.matchMedia('(min-width: 640px)').matches;
    if (isDesktop && this.typingInputEl) {
      window.setTimeout(() => this.typingInputEl?.focus(), 20);
    }

    this.element.querySelectorAll<HTMLButtonElement>('[data-tile-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.locked || !this.typingInputEl) return;
        const idx = Number(btn.dataset.tileIdx);
        const val = btn.dataset.tileVal ?? '';
        if (btn.classList.contains('is-used')) return;
        btn.classList.add('is-used');
        btn.disabled = true;
        this.usedTileStack.push(idx);
        this.typingInputEl.value = `${this.typingInputEl.value}${val}`;
      });
    });

    this.element.querySelector('[data-prompt="tile-back"]')?.addEventListener('click', () => {
      if (this.locked || !this.typingInputEl) return;
      if (this.usedTileStack.length > 0) {
        const lastIdx = this.usedTileStack.pop()!;
        const tileBtn = this.element.querySelector<HTMLButtonElement>(
          `[data-tile-idx="${lastIdx}"]`
        );
        if (tileBtn) {
          const val = tileBtn.dataset.tileVal ?? '';
          tileBtn.classList.remove('is-used');
          tileBtn.disabled = false;
          if (this.typingInputEl.value.endsWith(val)) {
            this.typingInputEl.value = this.typingInputEl.value.slice(0, -val.length);
            return;
          }
        }
      }
      this.typingInputEl.value = this.typingInputEl.value.slice(0, -1);
    });

    this.element.querySelector('[data-prompt="tile-clear"]')?.addEventListener('click', () => {
      if (this.locked || !this.typingInputEl) return;
      this.typingInputEl.value = '';
      this.usedTileStack = [];
      this.element.querySelectorAll<HTMLButtonElement>('[data-tile-idx]').forEach((b) => {
        b.classList.remove('is-used');
        b.disabled = false;
      });
    });
  }

  private renderHintBanner(text: string, withPrefix = true): void {
    if (!this.hintSlotEl) return;
    const prefix = withPrefix ? '<strong>Hint:</strong> ' : '';
    this.hintSlotEl.innerHTML = `<div class="hint-banner">${prefix}<span>${escapeHtml(text)}</span></div>`;
  }

  triggerHint(): void {
    if (!this.prompt || this.locked) return;
    this.usedHint = true;
    const p = this.prompt;
    const parts: string[] = [];
    if (p.item.cn_gloss) parts.push(p.item.cn_gloss);
    if (p.item.olevel_cloze.hint_rationale) parts.push(p.item.olevel_cloze.hint_rationale);
    if (p.item.word_family && p.item.word_family.length > 0) {
      parts.push(`Family: ${p.item.word_family.slice(0, 3).join(', ')}`);
    }
    this.renderHintBanner(parts.join(' · '));
  }

  /** Handles keyboard shortcuts forwarded from main.ts */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.prompt) return false;

    // Early skip after 450 ms guard during miss/AmE feedback banner
    if (this.locked) {
      if (this.canEarlySkip && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        this.advanceNow();
        return true;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.callbacks.onReplayAudio(this.prompt.wordId);
        return true;
      }
      return false;
    }

    const inInput = document.activeElement === this.typingInputEl;

    if (this.prompt.inputMode === 'production') {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitTyped();
        return true;
      }
      if (!inInput && (e.key === 'r' || e.key === 'R')) {
        e.preventDefault();
        this.callbacks.onReplayAudio(this.prompt.wordId);
        return true;
      }
      if (!inInput && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        this.triggerHint();
        return true;
      }
      return false;
    }

    // Choice mode hotkeys: 1-4 (and home-row A/S/D/F), R, H, K
    const keyLower = e.key.toLowerCase();
    const choiceIndexMap: Record<string, number> = {
      '1': 0,
      '2': 1,
      '3': 2,
      '4': 3,
      a: 0,
      s: 1,
      d: 2,
      f: 3,
    };
    if (keyLower in choiceIndexMap) {
      const idx = choiceIndexMap[keyLower];
      const choice = this.prompt.choices?.[idx];
      if (choice) {
        e.preventDefault();
        this.submitChoice(choice.id);
        return true;
      }
    }

    if (keyLower === 'r') {
      e.preventDefault();
      this.callbacks.onReplayAudio(this.prompt.wordId);
      return true;
    }
    if (keyLower === 'h') {
      e.preventDefault();
      this.triggerHint();
      return true;
    }
    if (
      keyLower === 'k' &&
      this.prompt.stage === 1 &&
      !this.prompt.isQuarantineRetry &&
      !this.prompt.isSkipVerification &&
      !this.prompt.isProbe
    ) {
      e.preventDefault();
      this.callbacks.onSwiftSkip();
      return true;
    }
    return false;
  }

  private getElapsedMs(): number {
    const now = this.pauseBeganAt ?? performance.now();
    return Math.max(0, now - this.startedAt - this.pausedAccumMs);
  }

  private currentProgress01(): number {
    if (!this.prompt || this.prompt.timeBudgetMs <= 0) return 0;
    return Math.min(1, this.getElapsedMs() / this.prompt.timeBudgetMs);
  }

  private startTimerLoop(): void {
    const tick = () => {
      if (!this.prompt || this.locked) return;
      if (!this.paused) {
        const elapsed = this.getElapsedMs();
        const budget = this.prompt.timeBudgetMs;
        const remaining = Math.max(0, budget - elapsed);
        const progress = Math.min(1, elapsed / budget);
        const urgency: TimerUrgency =
          progress >= 0.85 ? 'critical' : progress >= 0.7 ? 'warning' : 'normal';

        if (this.timerBarEl) {
          this.timerBarEl.style.transform = `scaleX(${Math.max(0, 1 - progress).toFixed(4)})`;
          this.timerBarEl.classList.toggle('is-warning', urgency === 'warning');
          this.timerBarEl.classList.toggle('is-critical', urgency === 'critical');
        }
        if (this.timerTextEl) {
          this.timerTextEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
          this.timerTextEl.classList.toggle('is-warning', urgency === 'warning');
          this.timerTextEl.classList.toggle('is-critical', urgency === 'critical');
        }
        this.callbacks.onTimerTick(progress, urgency);

        if (remaining <= 0) {
          this.locked = true;
          this.callbacks.onSubmit({
            timedOut: true,
            rtMs: budget,
            usedHint: this.usedHint,
          });
          return;
        }
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private submitChoice(choiceId: string): void {
    if (this.locked || !this.prompt) return;
    this.locked = true;
    this.stopTimerLoop();
    this.callbacks.onSubmit({
      choiceId,
      rtMs: Math.round(this.getElapsedMs()),
      usedHint: this.usedHint,
    });
  }

  private submitTyped(): void {
    if (this.locked || !this.prompt || !this.typingInputEl) return;
    const raw = this.typingInputEl.value.trim();
    if (!raw) return;
    this.locked = true;
    this.stopTimerLoop();
    this.callbacks.onSubmit({
      typedAnswer: raw,
      rtMs: Math.round(this.getElapsedMs()),
      usedHint: this.usedHint,
    });
  }

  /** Renders hit/miss/AmE-nudge feedback and schedules automatic advance without next-button tax. */
  showEvaluation(evaluation: AnswerEvaluation, pickedChoiceId?: string): void {
    if (!this.prompt) return;
    this.locked = true;
    this.stopTimerLoop();
    this.resolvedAt = performance.now();

    const p = this.prompt;
    if (this.cardEl) {
      this.cardEl.classList.toggle('state-hit', evaluation.correct);
      this.cardEl.classList.toggle('state-miss', !evaluation.correct);
    }

    // Highlight sentence blank on resolution
    const sentenceEl = this.element.querySelector('[data-prompt="sentence"]');
    if (sentenceEl && (p.format === '2A_cloze' || p.format === '2C_collocation' || p.format === '3A_typing' || p.format === '3B_nuance')) {
      sentenceEl.innerHTML = formatSentenceWithBlank(p.stemPrimary, evaluation.correctDisplay);
    }

    if (p.inputMode === 'choice') {
      this.element.querySelectorAll<HTMLButtonElement>('[data-choice-id]').forEach((btn) => {
        btn.disabled = true;
        const cid = btn.dataset.choiceId;
        const choice = p.choices?.find((c) => c.id === cid);
        if (choice?.isCorrect) {
          btn.classList.add('is-correct');
        } else if (cid === pickedChoiceId && !evaluation.correct) {
          btn.classList.add('is-wrong');
        } else {
          btn.classList.add('is-dimmed');
        }
      });
    } else if (this.typingInputEl) {
      this.typingInputEl.disabled = true;
      this.typingInputEl.classList.add(evaluation.correct ? 'is-correct' : 'is-wrong');
      if (!evaluation.correct) {
        this.typingInputEl.value = evaluation.correctDisplay;
      }
      this.element.querySelectorAll<HTMLButtonElement>('[data-tile-idx]').forEach((b) => {
        b.disabled = true;
      });
    }

    const hasAmeNudge = Boolean(evaluation.softUsSpellingWarning);
    if (evaluation.correct && !hasAmeNudge) {
      // Crisp 220-300 ms auto-advance with minimal positive badge
      const tags: string[] = [];
      if (evaluation.isCrit) tags.push('CRIT LOCK');
      if (evaluation.velocityFastTracked) tags.push('FAST-TRACKED -> S2');
      if (evaluation.quarantinePurged) tags.push('QUARANTINE PURGED');
      if (evaluation.examLockedNow) tags.push('EXAM-LOCKED');
      else if (evaluation.stagePromotedTo) tags.push(`PROMOTED -> STAGE ${evaluation.stagePromotedTo}`);

      if (this.feedbackSlotEl) {
        this.feedbackSlotEl.innerHTML = `
          <div class="feedback-banner is-hit">
            <div class="feedback-text">
              <div class="feedback-headline">+${evaluation.pointsDelta} ${tags.length > 0 ? '&middot; ' + escapeHtml(tags.join(' · ')) : '&middot; Signal Locked'}</div>
            </div>
          </div>
        `;
      }
      this.advanceTimer = window.setTimeout(() => this.advanceNow(), GAME_CONFIG.timing.hitAdvanceMs);
      return;
    }

    if (evaluation.correct && hasAmeNudge && evaluation.softUsSpellingWarning) {
      // Soft AmE spelling nudge (accepted as Hard, never a lapse)
      const w = evaluation.softUsSpellingWarning;
      if (this.feedbackSlotEl) {
        this.feedbackSlotEl.innerHTML = `
          <div class="feedback-banner is-ame">
            <div class="feedback-text">
              <div class="feedback-headline">
                BrE Nudge: <strong>${escapeHtml(w.expectedUk)}</strong> &mdash; O-Level uses UK spelling! (Entered: ${escapeHtml(w.entered)})
              </div>
              <div class="feedback-detail">${escapeHtml(w.note)}</div>
            </div>
            <button type="button" class="feedback-skip-btn" data-prompt="skip-feedback" disabled>Continue</button>
          </div>
        `;
      }
      this.armSkippableAdvance(1150);
      return;
    }

    // Miss / Timeout: 850 ms calm corrective flash, skippable after 450 ms safety guard
    const aegisTag = evaluation.aegisAbsorbed ? ' · Combo Aegis Held!' : '';
    const qTag = evaluation.enteredQuarantine ? ' · Sent to Quarantine' : '';
    if (this.feedbackSlotEl) {
      this.feedbackSlotEl.innerHTML = `
        <div class="feedback-banner is-miss">
          <div class="feedback-text">
            <div class="feedback-headline">
              Correct: <strong>${escapeHtml(evaluation.correctDisplay)}</strong>${escapeHtml(aegisTag)}${escapeHtml(qTag)}
            </div>
            <div class="feedback-detail">${escapeHtml(evaluation.explanation)}</div>
          </div>
          <button type="button" class="feedback-skip-btn" data-prompt="skip-feedback" disabled>Next</button>
        </div>
      `;
    }
    this.armSkippableAdvance(GAME_CONFIG.timing.missPauseMs);
  }

  private armSkippableAdvance(autoMs: number): void {
    const skipBtn = this.element.querySelector<HTMLButtonElement>('[data-prompt="skip-feedback"]');
    skipBtn?.addEventListener('click', () => {
      if (this.canEarlySkip) this.advanceNow();
    });

    // Enable early skip only after 450 ms anti-mash guard
    this.skipGuardTimer = window.setTimeout(() => {
      this.canEarlySkip = true;
      if (skipBtn) {
        skipBtn.disabled = false;
        skipBtn.textContent = 'Continue';
      }
    }, GAME_CONFIG.timing.missEarlySkipGuardMs);

    this.advanceTimer = window.setTimeout(() => {
      this.advanceNow();
    }, autoMs);
  }

  private advanceNow(): void {
    if (this.resolvedAt === 0) return;
    this.clearTimers();
    this.resolvedAt = 0;
    this.callbacks.onAdvanceReady();
  }

  private stopTimerLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  clearTimers(): void {
    this.stopTimerLoop();
    if (this.advanceTimer !== null) {
      window.clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
    if (this.skipGuardTimer !== null) {
      window.clearTimeout(this.skipGuardTimer);
      this.skipGuardTimer = null;
    }
  }

  destroy(): void {
    this.clearTimers();
    this.element.remove();
  }
}

/* ============================================================================
   42-Item Adaptive / Stratified Placement Diagnostic View
   ============================================================================ */

export interface DiagnosticViewCallbacks {
  onSelectChoice: (choiceId: string) => void;
  onPlayWordText: (word: string) => void;
  onCancel: () => void;
  onTimerTick: (progressElapsed01: number, urgency: TimerUrgency) => void;
}

export class DiagnosticPromptView {
  readonly element: HTMLElement;
  private readonly callbacks: DiagnosticViewCallbacks;
  private item: DiagnosticItem | null = null;
  private meaningChoices: PromptChoice[] = [];
  private unknownChoice: PromptChoice | null = null;
  private startedAt = 0;
  private locked = false;
  private rafId: number | null = null;
  private nextTimer: number | null = null;
  private timerBarEl: HTMLElement | null = null;
  private timerTextEl: HTMLElement | null = null;
  private cardEl: HTMLElement | null = null;

  constructor(callbacks: DiagnosticViewCallbacks) {
    this.callbacks = callbacks;
    this.element = document.createElement('section');
    this.element.className = 'run-shell';
  }

  getCardRect(): DOMRect | null {
    return this.cardEl ? this.cardEl.getBoundingClientRect() : null;
  }

  showItem(
    item: DiagnosticItem,
    choices: PromptChoice[],
    indexZeroBased: number,
    totalItems: number
  ): void {
    this.clearTimers();
    this.item = item;
    this.locked = false;
    this.startedAt = performance.now();

    const unknown = choices.find((c) => c.id === '__unknown__') ?? null;
    this.unknownChoice = unknown;
    this.meaningChoices = choices.filter((c) => c.id !== '__unknown__').slice(0, 4);

    const pct = Math.round((indexZeroBased / Math.max(1, totalItems)) * 100);
    const choicesHtml = this.meaningChoices
      .map(
        (opt, idx) => `
          <button type="button" class="choice-btn" data-diag-opt="${idx}" data-choice-id="${escapeHtml(opt.id)}">
            <span class="choice-key">${idx + 1}</span>
            <span class="choice-content">
              <span class="choice-primary">${escapeHtml(opt.label)}</span>
              ${opt.subLabel ? `<span class="choice-secondary">${escapeHtml(opt.subLabel)}</span>` : ''}
            </span>
          </button>
        `
      )
      .join('');

    const unknownLabel = unknown?.label ?? "Not a real word / Don't know";
    const unknownSub = unknown?.subLabel ?? '生词 / 非真实单词';

    this.element.innerHTML = `
      <header class="hud-bar">
        <div class="hud-left">
          <span class="wave-pill">Placement Triage</span>
          <div class="hud-progress-wrap">
            <div class="hud-progress-meta">
              <span>Adaptive Calibration</span>
              <span class="mono">${indexZeroBased + 1} / ${totalItems}</span>
            </div>
            <div class="hud-bar-track">
              <div class="hud-bar-fill" style="width:${pct}%"></div>
            </div>
          </div>
        </div>
        <div class="hud-right">
          <button type="button" class="btn btn-sm btn-ghost" data-diag="cancel">Exit (Esc)</button>
        </div>
      </header>

      <div class="prompt-stage">
        <article class="prompt-card" data-diag="card">
          <div class="timer-strip">
            <div class="timer-strip-fill" data-diag="timer-bar" style="transform:scaleX(1)"></div>
          </div>

          <div class="prompt-meta-row">
            <div class="prompt-tags">
              <span class="badge badge-cyan">Pick Exact Meaning or Honest Unknown</span>
            </div>
            <div class="prompt-tools">
              <button type="button" class="btn btn-sm btn-ghost" data-diag="audio" title="Play UK pronunciation (R)">
                ${speakerSvg(15)} <span>UK</span>
              </button>
              <span class="timer-readout" data-diag="timer-text">${(GAME_CONFIG.diagnostic.itemTimeBudgetMs / 1000).toFixed(1)}s</span>
            </div>
          </div>

          <div class="prompt-body">
            <p class="prompt-instruction">If you don't know this word &mdash; or suspect it isn't a real English word &mdash; press <strong>0</strong>.</p>
            <h2 class="prompt-headword">${escapeHtml(item.headword)}</h2>
            <div class="prompt-ipa-row">
              <span class="prompt-ipa">${escapeHtml(item.uk_ipa)}</span>
              <span class="prompt-pos">${escapeHtml(item.pos)}</span>
            </div>
          </div>

          <div class="choice-grid" role="group" aria-label="Diagnostic choices">
            ${choicesHtml}
          </div>

          <div class="choice-dontknow-row">
            <button type="button" class="choice-dontknow-btn" data-diag="unknown">
              <span class="kbd">0</span> ${escapeHtml(unknownLabel)} &middot; <span class="text-muted">${escapeHtml(unknownSub)}</span>
            </button>
          </div>
        </article>

        <div class="hotkey-strip" aria-hidden="true">
          <span class="hotkey-item"><span class="kbd">1</span>–<span class="kbd">4</span> Select Meaning</span>
          <span class="hotkey-item"><span class="kbd">0</span> Don&rsquo;t Know / Fake Word</span>
          <span class="hotkey-item"><span class="kbd">R</span> UK Audio</span>
          <span class="hotkey-item"><span class="kbd">Esc</span> Exit</span>
        </div>
      </div>
    `;

    this.cardEl = this.element.querySelector('[data-diag="card"]');
    this.timerBarEl = this.element.querySelector('[data-diag="timer-bar"]');
    this.timerTextEl = this.element.querySelector('[data-diag="timer-text"]');

    this.element.querySelector('[data-diag="cancel"]')?.addEventListener('click', () => {
      this.callbacks.onCancel();
    });
    this.element.querySelector('[data-diag="audio"]')?.addEventListener('click', () => {
      this.callbacks.onPlayWordText(item.headword);
    });
    this.element.querySelector('[data-diag="unknown"]')?.addEventListener('click', () => {
      this.pickChoiceId(this.unknownChoice?.id ?? '__unknown__');
    });
    this.element.querySelectorAll<HTMLButtonElement>('[data-diag-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cid = btn.dataset.choiceId;
        if (cid) this.pickChoiceId(cid, btn);
      });
    });

    this.startTimer();
  }

  handleKey(e: KeyboardEvent): boolean {
    if (!this.item || this.locked) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.callbacks.onCancel();
      return true;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      this.callbacks.onPlayWordText(this.item.headword);
      return true;
    }
    if (e.key === '0') {
      e.preventDefault();
      this.pickChoiceId(this.unknownChoice?.id ?? '__unknown__');
      return true;
    }
    if (e.key >= '1' && e.key <= '4') {
      const idx = Number(e.key) - 1;
      const opt = this.meaningChoices[idx];
      if (opt) {
        e.preventDefault();
        const btn = this.element.querySelector<HTMLButtonElement>(`[data-diag-opt="${idx}"]`);
        this.pickChoiceId(opt.id, btn ?? undefined);
        return true;
      }
    }
    return false;
  }

  private pickChoiceId(choiceId: string, highlightBtn?: HTMLButtonElement): void {
    if (!this.item || this.locked) return;
    this.locked = true;
    this.stopTimer();
    if (highlightBtn) highlightBtn.style.borderColor = 'var(--cyan)';

    this.nextTimer = window.setTimeout(() => {
      this.callbacks.onSelectChoice(choiceId);
    }, 140);
  }

  private startTimer(): void {
    const budget = GAME_CONFIG.diagnostic.itemTimeBudgetMs;
    const tick = () => {
      if (this.locked || !this.item) return;
      const elapsed = performance.now() - this.startedAt;
      const remaining = Math.max(0, budget - elapsed);
      const progress = Math.min(1, elapsed / budget);
      const urgency: TimerUrgency =
        progress >= 0.85 ? 'critical' : progress >= 0.7 ? 'warning' : 'normal';

      if (this.timerBarEl) {
        this.timerBarEl.style.transform = `scaleX(${Math.max(0, 1 - progress).toFixed(4)})`;
        this.timerBarEl.classList.toggle('is-warning', urgency === 'warning');
        this.timerBarEl.classList.toggle('is-critical', urgency === 'critical');
      }
      if (this.timerTextEl) {
        this.timerTextEl.textContent = `${(remaining / 1000).toFixed(1)}s`;
      }
      this.callbacks.onTimerTick(progress, urgency);

      if (remaining <= 0) {
        this.pickChoiceId(this.unknownChoice?.id ?? '__unknown__');
        return;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopTimer(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  clearTimers(): void {
    this.stopTimer();
    if (this.nextTimer !== null) {
      window.clearTimeout(this.nextTimer);
      this.nextTimer = null;
    }
  }

  destroy(): void {
    this.clearTimers();
    this.element.remove();
  }
}
