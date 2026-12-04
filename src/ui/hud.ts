import type { HudSnapshot, QuarantineHudItem } from '../types';

export interface HudCallbacks {
  onToggleCnHints: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onOpenBackup: () => void;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function speakerIconSvg(muted: boolean): string {
  if (muted) {
    return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
  }
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
}

function pauseIconSvg(): string {
  return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
}

function shieldIconSvg(): string {
  return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`;
}

/** Slim non-blocking banner shown whenever IndexedDB/localStorage are blocked by iframe sandbox. */
export function createSandboxPill(onOpenBackup: () => void): HTMLElement {
  const pill = document.createElement('div');
  pill.className = 'sandbox-pill';
  pill.setAttribute('role', 'status');
  pill.innerHTML = `
    <span>Sandbox Preview (unsaved) &mdash; Export Save or run <strong>Start-SignalBreaker.bat</strong> for portable FSRS save</span>
    <button type="button" class="sandbox-pill-action" data-action="sandbox-export">Export Save</button>
  `;
  const btn = pill.querySelector<HTMLButtonElement>('[data-action="sandbox-export"]');
  btn?.addEventListener('click', onOpenBackup);
  return pill;
}

function formatQuarantineStep(item: QuarantineHudItem): string {
  if (item.step === 3) return 'BOSS';
  if (item.isDue) return 'DUE';
  if (item.readyInSec > 0) {
    if (item.readyInSec >= 60) {
      const m = Math.floor(item.readyInSec / 60);
      const s = item.readyInSec % 60;
      return `${m}m${s > 0 ? `${s}s` : ''}`;
    }
    return `+${item.readyInSec}s`;
  }
  return item.step === 1 ? '+30s' : '+2m';
}

export class HudView {
  readonly element: HTMLElement;
  private readonly callbacks: HudCallbacks;

  private wavePillEl!: HTMLElement;
  private progressTitleEl!: HTMLElement;
  private progressMetaEl!: HTMLElement;
  private progressFillEl!: HTMLElement;
  private comboEl!: HTMLElement;
  private relicSlotEl!: HTMLElement;
  private scoreEl!: HTMLElement;
  private cnHintsBtnEl!: HTMLButtonElement;
  private muteBtnEl!: HTMLButtonElement;
  private pauseBtnEl!: HTMLButtonElement;
  private quarantineTrayEl!: HTMLElement;
  private quarantineLabelEl!: HTMLElement;
  private quarantineChipsEl!: HTMLElement;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;
    this.element = document.createElement('header');
    this.element.className = 'hud-wrapper';
    this.element.style.display = 'flex';
    this.element.style.flexDirection = 'column';
    this.element.style.gap = '8px';
    this.buildDom();
  }

  private buildDom(): void {
    this.element.innerHTML = `
      <div class="hud-bar" role="region" aria-label="Run telemetry">
        <div class="hud-left">
          <span class="wave-pill" data-hud="wave">W1 Signal Sweep</span>
          <div class="hud-progress-wrap">
            <div class="hud-progress-meta">
              <span data-hud="progress-title">Wave Progress</span>
              <span class="mono" data-hud="progress-meta">0 / 13</span>
            </div>
            <div class="hud-bar-track">
              <div class="hud-bar-fill" data-hud="progress-fill" style="width: 0%"></div>
            </div>
          </div>
        </div>
        <div class="hud-right">
          <span class="relic-pill-mini" data-hud="relic" style="display:none"></span>
          <span class="combo-chip" data-hud="combo" title="Combo multiplier &amp; Overclock">x1</span>
          <span class="combo-chip" data-hud="score" title="Run score">0</span>
          <button type="button" class="icon-btn hud-cn-pill" data-hud="cn-hints" aria-label="Toggle Stage 2 Chinese hints" aria-pressed="false" title="Toggle Stage 2 bilingual Chinese hints">
            CN Hints: OFF
          </button>
          <button type="button" class="icon-btn" data-hud="mute" aria-label="Toggle audio mute" title="Mute / Unmute (M)">
            ${speakerIconSvg(false)}
          </button>
          <button type="button" class="icon-btn" data-hud="pause" aria-label="Pause run" title="Pause (Esc)">
            ${pauseIconSvg()}
          </button>
        </div>
      </div>
      <div class="quarantine-tray" data-hud="quarantine-tray" role="region" aria-label="Quarantine re-queue tray">
        <span class="quarantine-label" data-hud="quarantine-label">${shieldIconSvg()} Quarantine (0)</span>
        <div class="quarantine-chips" data-hud="quarantine-chips">
          <span class="quarantine-empty">Clear &mdash; missed words re-queue at +30s / +2m / Boss</span>
        </div>
      </div>
    `;

    this.wavePillEl = this.element.querySelector('[data-hud="wave"]')!;
    this.progressTitleEl = this.element.querySelector('[data-hud="progress-title"]')!;
    this.progressMetaEl = this.element.querySelector('[data-hud="progress-meta"]')!;
    this.progressFillEl = this.element.querySelector('[data-hud="progress-fill"]')!;
    this.comboEl = this.element.querySelector('[data-hud="combo"]')!;
    this.relicSlotEl = this.element.querySelector('[data-hud="relic"]')!;
    this.scoreEl = this.element.querySelector('[data-hud="score"]')!;
    this.cnHintsBtnEl = this.element.querySelector('[data-hud="cn-hints"]')!;
    this.muteBtnEl = this.element.querySelector('[data-hud="mute"]')!;
    this.pauseBtnEl = this.element.querySelector('[data-hud="pause"]')!;
    this.quarantineTrayEl = this.element.querySelector('[data-hud="quarantine-tray"]')!;
    this.quarantineLabelEl = this.element.querySelector('[data-hud="quarantine-label"]')!;
    this.quarantineChipsEl = this.element.querySelector('[data-hud="quarantine-chips"]')!;

    this.cnHintsBtnEl.addEventListener('click', () => this.callbacks.onToggleCnHints());
    this.muteBtnEl.addEventListener('click', () => this.callbacks.onToggleMute());
    this.pauseBtnEl.addEventListener('click', () => this.callbacks.onPause());
  }

  update(snapshot: HudSnapshot): void {
    const isBoss = snapshot.wave === 'boss_strike' || snapshot.wave === 'boss_redemption';

    this.wavePillEl.textContent = snapshot.waveLabel || `WAVE ${snapshot.waveNumber}`;
    this.wavePillEl.classList.toggle('is-boss', isBoss);

    if (isBoss && snapshot.bossMaxHp > 0) {
      const hpPct = Math.max(0, Math.min(100, (snapshot.bossHp / snapshot.bossMaxHp) * 100));
      this.progressTitleEl.textContent =
        snapshot.wave === 'boss_redemption' ? 'Quarantine Purge' : 'Examiner Boss HP';
      this.progressMetaEl.textContent =
        snapshot.wave === 'boss_redemption'
          ? `${snapshot.quarantine.length} left`
          : `${Math.ceil(snapshot.bossHp)} / ${snapshot.bossMaxHp}`;
      this.progressFillEl.style.width = `${hpPct}%`;
      this.progressFillEl.classList.add('is-boss');
    } else {
      const total = Math.max(1, snapshot.wavePromptTotal);
      const idx = Math.min(total, snapshot.wavePromptIndex);
      const pct = Math.max(0, Math.min(100, (idx / total) * 100));
      this.progressTitleEl.textContent = 'Wave Progress';
      this.progressMetaEl.textContent = `${idx} / ${total}`;
      this.progressFillEl.style.width = `${pct}%`;
      this.progressFillEl.classList.remove('is-boss');
    }

    // Combo + Overclock display
    const mult = Math.min(8, Math.max(1, snapshot.combo));
    const oc = Math.round(Math.max(0, Math.min(100, snapshot.overclockPct)));
    this.comboEl.textContent =
      oc >= 100 ? `x${mult} OC!` : snapshot.combo > 1 ? `x${mult} · ${oc}%` : `x1 · ${oc}%`;
    this.comboEl.classList.toggle('is-hot', snapshot.combo >= 3 && oc < 100);
    this.comboEl.classList.toggle('is-overclock', oc >= 100 || snapshot.wave === 'mixed_overdrive');

    this.scoreEl.textContent = snapshot.score.toLocaleString();

    if (snapshot.activeRelic) {
      this.relicSlotEl.style.display = 'inline-flex';
      const chargeSuffix =
        snapshot.activeRelic.remainingCharges > 0 && snapshot.activeRelic.remainingCharges < 50
          ? ` (${snapshot.activeRelic.remainingCharges})`
          : '';
      this.relicSlotEl.textContent = `${snapshot.activeRelic.name}${chargeSuffix}`;
    } else {
      this.relicSlotEl.style.display = 'none';
    }

    const cnOn = Boolean(snapshot.showCnGlossInStage2);
    this.cnHintsBtnEl.textContent = cnOn ? 'CN Hints: ON' : 'CN Hints: OFF';
    this.cnHintsBtnEl.classList.toggle('is-active', cnOn);
    this.cnHintsBtnEl.setAttribute('aria-pressed', cnOn ? 'true' : 'false');
    this.cnHintsBtnEl.title = cnOn
      ? 'Stage 2 bilingual Chinese gloss hints ON (click to switch to pure English)'
      : 'Stage 2 bilingual Chinese gloss hints OFF (click to enable bilingual support)';

    this.muteBtnEl.innerHTML = speakerIconSvg(snapshot.muted);
    this.muteBtnEl.classList.toggle('is-muted', snapshot.muted);
    this.muteBtnEl.setAttribute('aria-pressed', snapshot.muted ? 'true' : 'false');
    const audioSourceLabel =
      snapshot.audioMode === 'mp3-sprites' && snapshot.mappedClipCount > 0
        ? `Offline UK MP3 (${snapshot.mappedClipCount} clips)`
        : 'UK Web Speech (en-GB)';
    this.muteBtnEl.title = `${snapshot.muted ? 'Unmute' : 'Mute'} (M) · ${audioSourceLabel}`;

    // Visible Quarantine Tray
    const qList = snapshot.quarantine;
    this.quarantineTrayEl.classList.toggle('has-items', qList.length > 0);
    this.quarantineLabelEl.innerHTML = `${shieldIconSvg()} Quarantine (${qList.length})`;

    if (qList.length === 0) {
      this.quarantineChipsEl.innerHTML = `<span class="quarantine-empty">Clear &mdash; missed words re-queue at +30s / +2m / Boss</span>`;
    } else {
      const chipsHtml = qList
        .map((q) => {
          const stepText = formatQuarantineStep(q);
          const dueCls = q.isDue ? ' is-due' : '';
          return `<span class="q-chip${dueCls}" data-word-id="${escapeHtml(q.wordId)}">${escapeHtml(q.headword)} <span class="q-chip-timer">${escapeHtml(stepText)}</span></span>`;
        })
        .join('');
      this.quarantineChipsEl.innerHTML = chipsHtml;
    }
  }

  /** Center coordinate of the Quarantine Tray for flying miss-orb VFX. */
  getQuarantineTargetPoint(): { x: number; y: number } | null {
    const rect = this.quarantineTrayEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: rect.left + Math.min(rect.width * 0.5, 220),
      y: rect.top + rect.height * 0.5,
    };
  }
}
