import { GAME_CONFIG } from '../config';
import type { RelicDef, RelicId, VocabItem } from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function audioSvg(): string {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>`;
}

export interface LeechCardCallbacks {
  onPlayAudio: (wordId: string) => void;
  onContinue: () => void;
}

/**
 * 10-second Leech Circuit-Breaker Micro-Card:
 * Displays Word Family / Roots, Confusable Contrast traps, and O-Level Usage / BrE note.
 * Minimum 2s focus gate prevents instant accidental dismissal; auto-continues at 10s.
 */
export class LeechCardModal {
  readonly element: HTMLElement;
  private readonly item: VocabItem;
  private readonly callbacks: LeechCardCallbacks;
  private readonly totalMs = 10_000;
  private readonly minLockMs = GAME_CONFIG.timing.leechCardMinMs;
  private readonly startedAt = performance.now();

  private rafId: number | null = null;
  private closed = false;
  private continueBtn!: HTMLButtonElement;
  private timerFill!: HTMLElement;
  private timerLabel!: HTMLElement;
  private readonly onKeyBound: (e: KeyboardEvent) => void;

  constructor(item: VocabItem, callbacks: LeechCardCallbacks) {
    this.item = item;
    this.callbacks = callbacks;
    this.element = document.createElement('div');
    this.element.className = 'modal-backdrop';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', `Leech contrast card for ${item.headword}`);

    this.onKeyBound = (e: KeyboardEvent) => this.handleKey(e);
    this.render();
    window.addEventListener('keydown', this.onKeyBound);
    this.startTimer();
  }

  private render(): void {
    const it = this.item;
    const familyChips =
      it.word_family && it.word_family.length > 0
        ? it.word_family
            .map((w) => `<span class="family-chip">${escapeHtml(w)}</span>`)
            .join('')
        : `<span class="text-muted">Single-form headword (${escapeHtml(it.pos)})</span>`;

    const contrasts = it.confusable_distractors
      .slice(0, 3)
      .map(
        (d) => `
          <div class="contrast-row">
            <span class="contrast-word">&ne; ${escapeHtml(d.word)}</span>
            <span class="badge badge-neutral" style="margin:0 4px">${escapeHtml(d.trap_type.replace('_', ' '))}</span>
            <span>${escapeHtml(d.why_wrong)}</span>
          </div>
        `
      )
      .join('');

    const paraphraseHtml = it.synonym_register_notes.paraphrase_bridge
      ? `<div class="contrast-row"><strong class="accent-cyan">P2 Paraphrase:</strong> ${escapeHtml(it.synonym_register_notes.paraphrase_bridge)}</div>`
      : '';

    const ukNoteHtml = it.uk_spelling_note
      ? `<div class="contrast-row"><strong class="accent-amber">BrE Exam Spelling:</strong> ${escapeHtml(it.uk_spelling_note)}</div>`
      : '';

    this.element.innerHTML = `
      <div class="modal-card is-leech">
        <div class="modal-header">
          <div>
            <span class="badge badge-amber">Leech Circuit-Breaker &middot; 10s Contrast</span>
            <h2 class="modal-title" style="margin-top:6px">Lock the Nuance Before Re-Queuing</h2>
          </div>
          <span class="timer-readout is-warning" data-leech="timer">10.0s</span>
        </div>

        <div class="timer-strip">
          <div class="timer-strip-fill is-warning" data-leech="bar" style="transform: scaleX(1)"></div>
        </div>

        <div class="leech-word-hero">
          <div>
            <div class="leech-headword">${escapeHtml(it.headword)}</div>
            <div class="prompt-ipa-row" style="justify-content:flex-start;margin-top:4px">
              <span class="prompt-ipa">${escapeHtml(it.uk_ipa)}</span>
              <span class="prompt-pos">${escapeHtml(it.pos)}</span>
              <span class="badge badge-cyan">${escapeHtml(it.tier)} &middot; ${escapeHtml(it.cefr)}</span>
            </div>
          </div>
          <button type="button" class="btn btn-sm" data-leech="audio" title="Replay UK pronunciation (R)">
            ${audioSvg()} UK Audio <span class="kbd">R</span>
          </button>
        </div>

        <div class="leech-section">
          <div class="leech-section-title">Meaning &amp; Gloss</div>
          <div style="font-weight:700;color:var(--text-primary)">${escapeHtml(it.en_definition)}</div>
          <div class="accent-cyan" style="font-weight:600">${escapeHtml(it.cn_gloss)}</div>
        </div>

        <div class="leech-section">
          <div class="leech-section-title">Root &amp; Word Family</div>
          <div class="family-chips">${familyChips}</div>
        </div>

        <div class="leech-section">
          <div class="leech-section-title">Confusable Traps (Do Not Mix Up)</div>
          ${contrasts}
        </div>

        <div class="leech-section">
          <div class="leech-section-title">O-Level Usage &amp; Register</div>
          <div class="contrast-row">${escapeHtml(it.synonym_register_notes.usage_note)}</div>
          ${paraphraseHtml}
          ${ukNoteHtml}
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-primary btn-lg" data-leech="continue" disabled>
            Absorbing&hellip; (2s)
          </button>
        </div>
      </div>
    `;

    this.continueBtn = this.element.querySelector('[data-leech="continue"]')!;
    this.timerFill = this.element.querySelector('[data-leech="bar"]')!;
    this.timerLabel = this.element.querySelector('[data-leech="timer"]')!;

    const audioBtn = this.element.querySelector<HTMLButtonElement>('[data-leech="audio"]');
    audioBtn?.addEventListener('click', () => this.callbacks.onPlayAudio(this.item.id));
    this.continueBtn.addEventListener('click', () => this.finish());
  }

  private startTimer(): void {
    const tick = (now: number) => {
      if (this.closed) return;
      const elapsed = now - this.startedAt;
      const remaining = Math.max(0, this.totalMs - elapsed);
      const frac = remaining / this.totalMs;

      this.timerFill.style.transform = `scaleX(${frac.toFixed(4)})`;
      this.timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      if (elapsed >= this.minLockMs && this.continueBtn.disabled) {
        this.continueBtn.disabled = false;
        this.continueBtn.innerHTML = `Got It &mdash; Return to Run <span class="kbd">Enter</span>`;
      } else if (elapsed < this.minLockMs) {
        const lockSec = Math.ceil((this.minLockMs - elapsed) / 1000);
        this.continueBtn.textContent = `Review contrast\u2026 (${lockSec}s)`;
      }

      if (remaining <= 0) {
        this.finish();
        return;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private handleKey(e: KeyboardEvent): void {
    if (this.closed) return;
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      this.callbacks.onPlayAudio(this.item.id);
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && !this.continueBtn.disabled) {
      e.preventDefault();
      this.finish();
    }
  }

  private finish(): void {
    if (this.closed) return;
    this.destroy();
    this.callbacks.onContinue();
  }

  destroy(): void {
    this.closed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('keydown', this.onKeyBound);
    this.element.remove();
  }
}

export interface RelicDraftCallbacks {
  onSelect: (relicId: RelicId) => void;
}

/**
 * 5-Second Midway Pedagogical Relic Draft (1 of 3 choices).
 * Auto-selects the first relic if 5s expires so throughput stays locked to the 80/20 budget.
 */
export class RelicDraftModal {
  readonly element: HTMLElement;
  private readonly choices: RelicDef[];
  private readonly callbacks: RelicDraftCallbacks;
  private readonly timeoutMs: number;
  private readonly startedAt = performance.now();

  private rafId: number | null = null;
  private closed = false;
  private timerFill!: HTMLElement;
  private timerLabel!: HTMLElement;
  private readonly onKeyBound: (e: KeyboardEvent) => void;

  constructor(
    choices: RelicDef[],
    callbacks: RelicDraftCallbacks,
    timeoutMs: number = GAME_CONFIG.timing.relicDraftTimeoutMs
  ) {
    this.choices = choices.slice(0, 3);
    this.callbacks = callbacks;
    this.timeoutMs = timeoutMs;
    this.element = document.createElement('div');
    this.element.className = 'modal-backdrop';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', 'Midway pedagogical relic draft');

    this.onKeyBound = (e: KeyboardEvent) => this.handleKey(e);
    this.render();
    window.addEventListener('keydown', this.onKeyBound);
    this.startTimer();
  }

  private render(): void {
    const cardsHtml = this.choices
      .map(
        (relic, idx) => `
          <button type="button" class="relic-card" data-relic-id="${escapeHtml(relic.id)}">
            <div class="relic-card-top">
              <span class="badge badge-violet">${escapeHtml(relic.tag)}</span>
              <span class="kbd">${idx + 1}</span>
            </div>
            <div class="relic-name">${escapeHtml(relic.name)}</div>
            <div class="relic-desc">${escapeHtml(relic.description)}</div>
            <div class="relic-tag">${relic.charges > 0 && relic.charges < 50 ? `${relic.charges} charges` : 'Active rest of run'}</div>
          </button>
        `
      )
      .join('');

    this.element.innerHTML = `
      <div class="modal-card is-relic">
        <div class="modal-header">
          <div>
            <span class="badge badge-violet">Mid-Run Micro-Break &middot; Pick 1 of 3</span>
            <h2 class="modal-title" style="margin-top:6px">Select a Tactical Pedagogical Relic</h2>
            <p class="modal-sub">Wave 2 cleared! Pick your boost for Wave 3 Overdrive &amp; Examiner Boss.</p>
          </div>
          <span class="timer-readout" data-relic="timer">${(this.timeoutMs / 1000).toFixed(1)}s</span>
        </div>

        <div class="timer-strip">
          <div class="timer-strip-fill" data-relic="bar" style="transform: scaleX(1); background: var(--violet)"></div>
        </div>

        <div class="relic-grid">
          ${cardsHtml}
        </div>
      </div>
    `;

    this.timerFill = this.element.querySelector('[data-relic="bar"]')!;
    this.timerLabel = this.element.querySelector('[data-relic="timer"]')!;

    this.element.querySelectorAll<HTMLButtonElement>('[data-relic-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.relicId as RelicId | undefined;
        if (id) this.choose(id);
      });
    });
  }

  private startTimer(): void {
    const tick = (now: number) => {
      if (this.closed) return;
      const elapsed = now - this.startedAt;
      const remaining = Math.max(0, this.timeoutMs - elapsed);
      const frac = remaining / this.timeoutMs;
      this.timerFill.style.transform = `scaleX(${frac.toFixed(4)})`;
      this.timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      if (remaining <= 0) {
        const fallback = this.choices[0];
        if (fallback) this.choose(fallback.id);
        return;
      }
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private handleKey(e: KeyboardEvent): void {
    if (this.closed) return;
    if (e.key === '1' || e.key === '2' || e.key === '3') {
      const idx = Number(e.key) - 1;
      const picked = this.choices[idx];
      if (picked) {
        e.preventDefault();
        this.choose(picked.id);
      }
    }
  }

  private choose(id: RelicId): void {
    if (this.closed) return;
    this.destroy();
    this.callbacks.onSelect(id);
  }

  destroy(): void {
    this.closed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('keydown', this.onKeyBound);
    this.element.remove();
  }
}
