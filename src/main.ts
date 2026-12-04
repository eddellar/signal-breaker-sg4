import { AudioEngine } from './engine/audio';
import { DiagnosticSession } from './engine/diagnostic';
import { StorageService } from './engine/storage';
import { registerOmGameBridge } from './game/om-bridge';
import { SignalBreakerController } from './game/run-controller';
import { VfxCanvas, type HitTier, type Point2D } from './game/vfx-canvas';
import type {
  AudioManifest,
  DataManifest,
  DiagnosticDataset,
  DiagnosticResult,
  DistractorIndex,
  GamePrompt,
  HudSnapshot,
  RelicDef,
  RelicId,
  RunSummary,
  SprintMode,
  SprintTrack,
  UkUsVariantsData,
  VocabItem,
  WaveKind,
} from './types';
import { BackupModal, renderDashboard } from './ui/dashboard';
import { createSandboxPill, HudView } from './ui/hud';
import { LeechCardModal, RelicDraftModal } from './ui/leech-card';
import { DiagnosticPromptView, PromptView, type PromptSubmission } from './ui/prompt-view';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
  }
  return (await res.json()) as T;
}

class SignalBreakerApp {
  private readonly appRoot: HTMLElement;
  private readonly viewRoot: HTMLElement;
  private readonly overlayRoot: HTMLElement;
  private readonly toastSlot: HTMLElement;
  private readonly vfx: VfxCanvas;

  private readonly storage = new StorageService();
  private readonly audio = new AudioEngine();
  private controller!: SignalBreakerController;
  private manifest!: DataManifest;
  private diagnosticDataset!: DiagnosticDataset;
  private ukUsVariants!: UkUsVariantsData;

  private hudView: HudView | null = null;
  private promptView: PromptView | null = null;
  private diagnosticView: DiagnosticPromptView | null = null;
  private diagnosticSession: DiagnosticSession | null = null;

  private activeModalCleanup: (() => void) | null = null;
  private pauseModalOpen = false;
  private pendingLeechItem: VocabItem | null = null;
  private toastTimer: number | null = null;

  constructor(appRoot: HTMLElement, canvasEl: HTMLCanvasElement) {
    this.appRoot = appRoot;
    this.vfx = new VfxCanvas(canvasEl);
    this.viewRoot = document.createElement('div');
    this.viewRoot.style.display = 'flex';
    this.viewRoot.style.flexDirection = 'column';
    this.viewRoot.style.flex = '1';
    this.viewRoot.style.minHeight = '0';

    this.overlayRoot = document.createElement('div');
    this.toastSlot = document.createElement('div');
    this.toastSlot.className = 'toast-slot';
    this.toastSlot.setAttribute('aria-live', 'polite');
  }

  async boot(): Promise<void> {
    this.vfx.start();

    try {
      const storageInit = await this.storage.init();
      this.manifest = await fetchJson<DataManifest>('./data/manifest.json');

      const [packArrays, diagnosticDataset, distractorIndex, ukUsVariants, audioManifest] =
        await Promise.all([
          Promise.all(this.manifest.packs.map((p) => fetchJson<VocabItem[]>(p.file))),
          fetchJson<DiagnosticDataset>(this.manifest.diagnostic),
          fetchJson<DistractorIndex>(this.manifest.distractorIndex),
          fetchJson<UkUsVariantsData>(this.manifest.ukUsVariants),
          fetchJson<AudioManifest>(this.manifest.audioManifest),
        ]);

      const seenIds = new Set<string>();
      const bank: VocabItem[] = [];
      for (const pack of packArrays) {
        for (const item of pack) {
          if (!seenIds.has(item.id)) {
            seenIds.add(item.id);
            bank.push(item);
          }
        }
      }
      this.diagnosticDataset = diagnosticDataset;
      this.ukUsVariants = ukUsVariants;
      this.audio.init(audioManifest, storageInit.state.profile.muted);

      this.controller = new SignalBreakerController({
        bank,
        distractorIndex,
        ukUsVariants,
        state: storageInit.state,
        storage: this.storage,
        audio: this.audio,
      });

      // Assemble permanent root structure
      this.appRoot.innerHTML = '';
      if (this.storage.getIsSandboxed()) {
        this.appRoot.appendChild(createSandboxPill(() => this.openBackupModal()));
      }
      this.appRoot.appendChild(this.viewRoot);
      this.appRoot.appendChild(this.overlayRoot);
      this.appRoot.appendChild(this.toastSlot);

      // Register OpenGame QA & playtest bridge
      registerOmGameBridge({
        controller: this.controller,
        ukUsVariants: this.ukUsVariants,
        onActionStartRun: () => this.startRun(),
        onActionStartDiagnostic: () => this.startDiagnostic(),
        onActionOpenDashboard: () => this.showDashboard(),
        onActionRefreshUi: () => this.syncUiFromController(),
        onActionChooseRelic: (id) => this.handleSelectRelic(id),
      });

      this.wireGlobalEvents();
      this.showDashboard();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.appRoot.innerHTML = `
        <div class="boot-screen">
          <div class="modal-card" style="max-width:480px">
            <span class="badge badge-coral">Initialization Error</span>
            <h1 class="modal-title" style="margin-top:4px">Unable to Load Signal-Breaker SG4</h1>
            <p class="modal-sub">${escapeHtml(msg)}</p>
            <p class="modal-sub">Make sure you launched via <code>Start-Windows.bat</code>, <code>node serve.mjs</code>, or <code>npm.cmd run dev</code> rather than opening <code>index.html</code> via <code>file://</code>.</p>
          </div>
        </div>
      `;
    }
  }

  private wireGlobalEvents(): void {
    const unlockOnce = () => {
      this.audio.unlock();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      this.handleGlobalKey(e);
    });
    window.addEventListener(
      'resize',
      () => {
        this.updateVfxAnchor();
      },
      { passive: true }
    );
  }

  private handleGlobalKey(e: KeyboardEvent): void {
    // Active modals manage their own keyboard events
    if (this.activeModalCleanup) {
      return;
    }

    const activeTag = document.activeElement?.tagName;
    const isTypingField = activeTag === 'INPUT' || activeTag === 'TEXTAREA';
    const mode = this.controller.getMode();

    if (mode === 'run') {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.openPauseModal();
        return;
      }
      if (!isTypingField && (e.key === 'm' || e.key === 'M')) {
        e.preventDefault();
        void this.toggleMute();
        return;
      }
      this.promptView?.handleKey(e);
      return;
    }

    if (mode === 'diagnostic') {
      this.diagnosticView?.handleKey(e);
      return;
    }

    // Dashboard shortcuts
    if (!isTypingField && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      void this.toggleMute();
    }
  }

  private clearActiveView(): void {
    this.closeActiveModal();
    this.promptView?.destroy();
    this.promptView = null;
    this.hudView = null;
    this.diagnosticView?.destroy();
    this.diagnosticView = null;
    this.diagnosticSession = null;
    this.pendingLeechItem = null;
    this.viewRoot.innerHTML = '';
    this.vfx.setTimer(0, 'idle');
    this.vfx.setTimerAnchor(null);
    this.vfx.setCombo(0, 0, false);
  }

  private closeActiveModal(): void {
    if (this.activeModalCleanup) {
      const fn = this.activeModalCleanup;
      this.activeModalCleanup = null;
      fn();
    }
    this.pauseModalOpen = false;
    this.overlayRoot.innerHTML = '';
  }

  private showToast(message: string): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastSlot.innerHTML = `<div class="toast-pill">${escapeHtml(message)}</div>`;
    this.toastTimer = window.setTimeout(() => {
      this.toastSlot.innerHTML = '';
      this.toastTimer = null;
    }, 2400);
  }

  private updateVfxAnchor(): void {
    if (this.promptView) {
      this.vfx.setTimerAnchor(this.promptView.getCardRect());
    } else if (this.diagnosticView) {
      this.vfx.setTimerAnchor(this.diagnosticView.getCardRect());
    } else {
      this.vfx.setTimerAnchor(null);
    }
  }

  private getPromptCenterPoint(): Point2D | undefined {
    const rect = this.promptView?.getCardRect();
    if (!rect || rect.width <= 0) return undefined;
    return {
      x: rect.left + rect.width * 0.5,
      y: rect.top + rect.height * 0.45,
    };
  }

  // =========================================================================
  // Dashboard View & Settings
  // =========================================================================

  showDashboard(): void {
    this.clearActiveView();
    this.controller.setMode('dashboard');
    this.renderDashboardIntoView();
  }

  private renderDashboardIntoView(): void {
    const state = this.controller.getPersistedState();
    const metrics = this.controller.getDashboardMetrics();

    renderDashboard(
      this.viewRoot,
      {
        profile: state.profile,
        metrics,
        storageBackend: this.storage.getBackendKind(),
        isSandboxed: this.storage.getIsSandboxed(),
        manifestLicense: this.manifest.license,
      },
      {
        onStartRun: () => this.startRun(),
        onStartDiagnostic: () => this.startDiagnostic(),
        onChangeSprintMode: (mode: SprintMode) => {
          void this.controller.setSprintMode(mode).then(() => {
            this.renderDashboardIntoView();
            this.showToast(
              mode === '14d'
                ? 'Switched to 14-Day Pre-Exam Cram (R >= 92%)'
                : 'Switched to 30-Day Mastery Sprint (R >= 90%)'
            );
          });
        },
        onChangeTrack: (track: SprintTrack) => {
          void this.controller.setTrack(track).then(() => {
            this.renderDashboardIntoView();
            const label =
              track === 'A'
                ? 'Track A · China G9 → Sec 4 Ramp (Bridge + Stage 2 CN Hints ON)'
                : track === 'C'
                  ? 'Track C · Distinction Polish (P1 -> P2 -> P0)'
                  : 'Track B · Standard O-Level (P0 -> P1 -> P2)';
            this.showToast(`Switched to ${label}`);
          });
        },
        onToggleBridge: (enabled: boolean) => {
          void this.controller.setIncludeBridge(enabled).then(() => {
            this.renderDashboardIntoView();
            this.showToast(
              enabled
                ? 'Foundation Bridge pack enabled in active sprint pool'
                : 'Foundation Bridge pack excluded (focusing on P0–P2)'
            );
          });
        },
        onToggleCnHints: (enabled: boolean) => {
          void this.setCnHints(enabled);
        },
        onToggleMute: () => {
          void this.toggleMute();
        },
        onOpenBackup: () => this.openBackupModal(),
      }
    );
  }

  private async setCnHints(enabled: boolean): Promise<void> {
    await this.controller.setShowCnGlossInStage2(enabled);
    if (this.controller.getMode() === 'dashboard') {
      this.renderDashboardIntoView();
    } else if (this.controller.getMode() === 'run') {
      this.hudView?.update(this.controller.getHudSnapshot());
      const refreshed = this.controller.getCurrentPrompt();
      if (refreshed) {
        this.promptView?.refreshCnCue(refreshed);
      }
    }
    this.showToast(
      enabled
        ? 'Stage 2 CN Hints ON (bilingual scaffolding)'
        : 'Stage 2 CN Hints OFF (pure English O-Level mode)'
    );
  }

  private async toggleMute(): Promise<void> {
    const nextMuted = !this.controller.getPersistedState().profile.muted;
    await this.controller.setMuted(nextMuted);
    this.promptView?.setMuted(nextMuted);

    if (this.controller.getMode() === 'dashboard') {
      this.renderDashboardIntoView();
    } else if (this.hudView) {
      this.hudView.update(this.controller.getHudSnapshot());
    }
    this.showToast(nextMuted ? 'Audio muted (Visual mode active)' : 'UK Audio & SFX enabled');
  }

  private openBackupModal(): void {
    const wasRun = this.controller.getMode() === 'run' && this.promptView !== null;
    if (wasRun) {
      this.promptView?.setPaused(true);
    }

    this.closeActiveModal();
    const modal = new BackupModal({
      getExportJson: () => this.controller.exportBackupJson(),
      getTransferCode: () => this.controller.exportTransferCode(),
      portableSavePath: this.controller.getPortableSavePath(),
      lastSavedAt: this.controller.getLastSavedAt(),
      onImportJson: async (raw) => {
        const summary = await this.controller.importBackup(raw);
        if (this.controller.getMode() === 'dashboard') {
          this.renderDashboardIntoView();
        }
        return summary;
      },
      onClose: () => {
        this.activeModalCleanup = null;
        if (wasRun && !this.pauseModalOpen) {
          this.promptView?.setPaused(false);
        }
      },
    });
    this.overlayRoot.appendChild(modal.element);
    this.activeModalCleanup = () => modal.destroy();
  }

  // =========================================================================
  // 42-Item Diagnostic Placement Flow
  // =========================================================================

  startDiagnostic(): void {
    this.clearActiveView();
    this.controller.setMode('diagnostic');
    this.diagnosticSession = new DiagnosticSession(this.diagnosticDataset);

    this.diagnosticView = new DiagnosticPromptView({
      onSelectChoice: (choiceId) => this.handleDiagnosticChoice(choiceId),
      onPlayWordText: (word) => {
        void this.audio.playWord(`diag_${word}`, word);
      },
      onCancel: () => this.showDashboard(),
      onTimerTick: (p, urgency) => this.vfx.setTimer(p, urgency),
    });

    this.viewRoot.appendChild(this.diagnosticView.element);
    this.showNextDiagnosticItem();
  }

  private showNextDiagnosticItem(): void {
    if (!this.diagnosticSession || !this.diagnosticView) return;
    const next = this.diagnosticSession.currentItem(performance.now());
    if (!next) {
      this.showDashboard();
      return;
    }

    this.diagnosticView.showItem(
      next.item,
      next.choices,
      this.diagnosticSession.currentIndex,
      this.diagnosticSession.total
    );
    window.requestAnimationFrame(() => this.updateVfxAnchor());

    if (!this.audio.isMuted() && !next.item.is_pseudoword) {
      void this.audio.playWord(next.item.id, next.item.headword);
    }
  }

  private handleDiagnosticChoice(choiceId: string): void {
    if (!this.diagnosticSession) return;
    const outcome = this.diagnosticSession.submit(choiceId, performance.now());
    this.audio.playSfx('tick', 1);

    if (outcome.completed && outcome.result) {
      const result = outcome.result;
      void this.controller.applyDiagnosticResult(result).then(() => {
        this.showDashboard();
        this.openDiagnosticReportModal(result);
      });
      return;
    }

    this.showNextDiagnosticItem();
  }

  private openDiagnosticReportModal(result: DiagnosticResult): void {
    this.closeActiveModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Diagnostic placement report');

    const bandRows = ([1, 2, 3, 4] as const)
      .map((b) => {
        const s = result.bandScores[b];
        const pct = Math.round(s.accuracy * 100);
        const tag = s.skipped
          ? '<span class="badge badge-green">Assumed Known</span>'
          : '<span class="badge badge-cyan">Active Sprint</span>';
        return `
          <div class="summary-box" style="text-align:left">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px">
              <strong style="font-size:0.84rem">Band ${b}</strong>
              ${tag}
            </div>
            <div class="summary-val" style="margin-top:4px">${pct}%</div>
            <div class="summary-lbl">${s.correct}/${s.total} &middot; ${(s.avgRtMs / 1000).toFixed(1)}s avg</div>
          </div>
        `;
      })
      .join('');

    backdrop.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <span class="badge badge-green">Placement Complete</span>
            <h2 class="modal-title" style="margin-top:6px">Assigned: Track ${escapeHtml(result.track)} &middot; Est. ${escapeHtml(result.estimatedCefr)}</h2>
            <p class="modal-sub">${escapeHtml(result.summaryText)}</p>
          </div>
        </div>

        <div class="summary-stats">
          ${bandRows}
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-dr="dash">View Dashboard</button>
          <button type="button" class="btn btn-primary btn-lg" data-dr="run">Start First Run (~4 min)</button>
        </div>
      </div>
    `;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeActiveModal();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.closeActiveModal();
        this.startRun();
      }
    };
    window.addEventListener('keydown', onKey);

    backdrop.querySelector('[data-dr="dash"]')?.addEventListener('click', () => {
      this.closeActiveModal();
    });
    backdrop.querySelector('[data-dr="run"]')?.addEventListener('click', () => {
      this.closeActiveModal();
      this.startRun();
    });

    this.overlayRoot.appendChild(backdrop);
    this.activeModalCleanup = () => {
      window.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
  }

  // =========================================================================
  // 4-Wave Signal-Breaker Active Run Flow
  // =========================================================================

  startRun(): void {
    this.clearActiveView();
    const { prompt, hud } = this.controller.startRun();
    this.mountRunShell();
    this.presentPrompt(prompt, hud);
  }

  private mountRunShell(): void {
    const shell = document.createElement('div');
    shell.className = 'run-shell';

    this.hudView = new HudView({
      onToggleCnHints: () => {
        void this.setCnHints(!this.controller.getShowCnGlossInStage2());
      },
      onToggleMute: () => {
        void this.toggleMute();
      },
      onPause: () => this.openPauseModal(),
      onOpenBackup: () => this.openBackupModal(),
    });

    this.promptView = new PromptView({
      onSubmit: (sub) => this.handlePromptSubmit(sub),
      onAdvanceReady: () => this.handlePromptAdvanceReady(),
      onReplayAudio: (wordId) => {
        const item = this.controller.bankById.get(wordId);
        if (item) {
          void this.audio.playWord(item.id, item.headword);
        }
      },
      onSwiftSkip: () => this.handleSwiftSkip(),
      onTimerTick: (progress, urgency) => this.vfx.setTimer(progress, urgency),
    });

    shell.appendChild(this.hudView.element);
    shell.appendChild(this.promptView.element);
    this.viewRoot.appendChild(shell);
  }

  private presentPrompt(prompt: GamePrompt, hud: HudSnapshot): void {
    this.hudView?.update(hud);
    this.promptView?.showPrompt(prompt, hud.muted);
    this.vfx.setCombo(
      hud.combo,
      hud.overclockPct / 100,
      hud.wave === 'mixed_overdrive' || hud.overclockPct >= 100
    );
    window.requestAnimationFrame(() => this.updateVfxAnchor());

    // Dual-coding UK pronunciation auto-play on Stage 1 prompt load (1A + 1B)
    if (!hud.muted && prompt.stage === 1) {
      void this.audio.playWord(prompt.item.id, prompt.item.headword);
    }
  }

  private handlePromptSubmit(sub: PromptSubmission): void {
    const evaluation = sub.timedOut
      ? this.controller.submitTimeout()
      : sub.choiceId !== undefined
        ? this.controller.submitChoiceAnswer(sub.choiceId, {
            rtMs: sub.rtMs,
            usedHint: sub.usedHint,
          })
        : this.controller.submitProductionAnswer(sub.typedAnswer ?? '', {
            rtMs: sub.rtMs,
            usedHint: sub.usedHint,
          });

    const hud = this.controller.getHudSnapshot();
    this.hudView?.update(hud);
    this.vfx.setCombo(
      hud.combo,
      hud.overclockPct / 100,
      hud.wave === 'mixed_overdrive' || hud.overclockPct >= 100
    );

    const origin = this.getPromptCenterPoint();
    if (evaluation.correct) {
      const tier: HitTier =
        evaluation.bossDamage > 0
          ? 'boss'
          : evaluation.isCrit
            ? 'crit'
            : evaluation.velocityFastTracked
              ? 'fast'
              : 'normal';
      this.vfx.triggerHit(origin, tier);
      if (evaluation.quarantinePurged) {
        this.vfx.triggerPurge(this.hudView?.getQuarantineTargetPoint() ?? undefined);
      }
    } else {
      this.vfx.triggerMiss(origin, this.hudView?.getQuarantineTargetPoint() ?? undefined);
    }

    this.pendingLeechItem =
      evaluation.triggerLeechCard && evaluation.leechItem ? evaluation.leechItem : null;

    this.promptView?.showEvaluation(evaluation, sub.choiceId);
  }

  private handlePromptAdvanceReady(): void {
    if (this.pendingLeechItem) {
      const leechItem = this.pendingLeechItem;
      this.pendingLeechItem = null;
      this.openLeechCardModal(leechItem);
      return;
    }
    this.advanceRunStep();
  }

  private openLeechCardModal(item: VocabItem): void {
    this.closeActiveModal();
    this.vfx.setTimer(0, 'paused');
    if (!this.audio.isMuted()) {
      void this.audio.playWord(item.id, item.headword);
    }

    const modal = new LeechCardModal(item, {
      onPlayAudio: (wordId) => {
        const it = this.controller.bankById.get(wordId);
        if (it) void this.audio.playWord(it.id, it.headword);
      },
      onContinue: () => {
        this.activeModalCleanup = null;
        this.controller.acknowledgeLeechCard(item.id);
        this.advanceRunStep();
      },
    });
    this.overlayRoot.appendChild(modal.element);
    this.activeModalCleanup = () => modal.destroy();
  }

  private handleSwiftSkip(): void {
    const res = this.controller.swiftSkipCurrent();
    if (!res) return;
    this.audio.playSfx('tick', 2);
    this.showToast(`"${res.headword}" fast-skipped -> Stage 2 verify next run`);
    this.applyAdvanceOutcome(res.nextStep, this.controller.getHudSnapshot().wave);
  }

  private advanceRunStep(): void {
    const prevWave = this.controller.getHudSnapshot().wave;
    const next = this.controller.advanceAfterFeedback();
    this.applyAdvanceOutcome(next, prevWave);
  }

  private applyAdvanceOutcome(
    next: {
      wave: WaveKind;
      prompt: GamePrompt | null;
      relicOptions?: RelicDef[];
      summary?: RunSummary;
      hud: HudSnapshot;
    },
    prevWave: WaveKind
  ): void {
    if (next.wave !== prevWave) {
      this.vfx.triggerWaveClear(next.wave === 'run_complete');
    }

    this.hudView?.update(next.hud);

    if (next.wave === 'relic_draft') {
      this.vfx.setTimer(0, 'idle');
      const options = next.relicOptions ?? this.controller.getRelicDraftOptions();
      this.openRelicDraftModal(options);
      return;
    }

    if (next.wave === 'run_complete') {
      this.vfx.setTimer(0, 'idle');
      const summary = next.summary ?? this.controller.getLastRunSummary();
      if (summary) {
        this.openRunSummaryModal(summary);
      } else {
        this.showDashboard();
      }
      return;
    }

    if (next.prompt) {
      this.presentPrompt(next.prompt, next.hud);
    } else {
      this.showDashboard();
    }
  }

  private openRelicDraftModal(options: RelicDef[]): void {
    this.closeActiveModal();
    const modal = new RelicDraftModal(options, {
      onSelect: (relicId) => {
        this.activeModalCleanup = null;
        this.handleSelectRelic(relicId);
      },
    });
    this.overlayRoot.appendChild(modal.element);
    this.activeModalCleanup = () => modal.destroy();
  }

  private handleSelectRelic(relicId: RelicId | null): void {
    this.closeActiveModal();
    const prevWave = this.controller.getHudSnapshot().wave;
    const next = this.controller.chooseRelic(relicId);
    if (relicId) {
      const name = next.hud.activeRelic?.name ?? relicId;
      this.showToast(`Relic equipped: ${name}`);
    }
    this.applyAdvanceOutcome(next, prevWave);
  }

  private openPauseModal(): void {
    if (this.pauseModalOpen || this.controller.getMode() !== 'run') return;
    this.closeActiveModal();
    this.pauseModalOpen = true;
    this.promptView?.setPaused(true);

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Run paused');

    const hud = this.controller.getHudSnapshot();
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:440px">
        <div class="modal-header">
          <div>
            <span class="badge badge-cyan">Run Paused</span>
            <h2 class="modal-title" style="margin-top:6px">${escapeHtml(hud.waveLabel)}</h2>
            <p class="modal-sub">Retrievals so far: ${hud.totalRetrievals} &middot; Score: ${hud.score.toLocaleString()}</p>
          </div>
        </div>
        <div class="modal-actions" style="justify-content:stretch;flex-direction:column">
          <button type="button" class="btn btn-primary btn-lg" style="width:100%" data-pause="resume">
            Resume Run <span class="kbd">Esc</span>
          </button>
          <button type="button" class="btn btn-ghost" style="width:100%" data-pause="backup">
            Export / Backup Progress
          </button>
          <button type="button" class="btn btn-danger" style="width:100%" data-pause="quit">
            End Run &amp; Return to Dashboard
          </button>
        </div>
      </div>
    `;

    const resume = () => {
      this.closeActiveModal();
      this.promptView?.setPaused(false);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        resume();
      }
    };
    window.addEventListener('keydown', onKey);

    backdrop.querySelector('[data-pause="resume"]')?.addEventListener('click', resume);
    backdrop.querySelector('[data-pause="backup"]')?.addEventListener('click', () => {
      this.openBackupModal();
    });
    backdrop.querySelector('[data-pause="quit"]')?.addEventListener('click', () => {
      this.closeActiveModal();
      this.controller.abandonRun();
      this.showDashboard();
    });

    this.overlayRoot.appendChild(backdrop);
    this.activeModalCleanup = () => {
      window.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
  }

  private openRunSummaryModal(summary: RunSummary): void {
    this.closeActiveModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Run complete summary');

    const accPct = Math.round(summary.accuracy * 100);
    const durMin = Math.floor(summary.durationMs / 60_000);
    const durSec = Math.round((summary.durationMs % 60_000) / 1000);
    const durStr = durMin > 0 ? `${durMin}m ${durSec}s` : `${durSec}s`;

    backdrop.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <span class="badge ${summary.bossCleared ? 'badge-green' : 'badge-amber'}">
              ${summary.bossCleared ? 'Examiner Boss Cleared' : 'Run Completed'}
            </span>
            <h2 class="modal-title" style="margin-top:6px">Signal-Breaker Debrief</h2>
            <p class="modal-sub">Duration: ${escapeHtml(durStr)} &middot; All FSRS-5 intervals updated &amp; saved locally.</p>
          </div>
        </div>

        <div class="summary-stats">
          <div class="summary-box">
            <div class="summary-val accent-cyan">${summary.arpm.toFixed(1)}</div>
            <div class="summary-lbl">ARPM Throughput</div>
          </div>
          <div class="summary-box">
            <div class="summary-val accent-green">${accPct}%</div>
            <div class="summary-lbl">${summary.correct}/${summary.retrievals} Accurate</div>
          </div>
          <div class="summary-box">
            <div class="summary-val accent-violet">${summary.score.toLocaleString()}</div>
            <div class="summary-lbl">Max Combo x${summary.maxCombo}</div>
          </div>
          <div class="summary-box">
            <div class="summary-val accent-amber">${summary.quarantinedCleared}</div>
            <div class="summary-lbl">Quarantine Purged</div>
          </div>
        </div>

        <div class="leech-section">
          <div class="leech-section-title">Mastery Gains This Run</div>
          <div class="contrast-row">
            Stage Promotions: <strong class="accent-cyan">${summary.stagePromotions}</strong> &middot;
            Exam-Locked: <strong class="accent-green">${summary.examLockedCount}</strong> &middot;
            Fast-Tracked: <strong>${summary.fastTrackedCount}</strong> &middot;
            Leeches Reviewed: <strong>${summary.leechesCount}</strong>
          </div>
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-sum="dash">Dashboard</button>
          <button type="button" class="btn btn-primary btn-lg" data-sum="again">Start Next Run</button>
        </div>
      </div>
    `;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeActiveModal();
        this.showDashboard();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.closeActiveModal();
        this.startRun();
      }
    };
    window.addEventListener('keydown', onKey);

    backdrop.querySelector('[data-sum="dash"]')?.addEventListener('click', () => {
      this.closeActiveModal();
      this.showDashboard();
    });
    backdrop.querySelector('[data-sum="again"]')?.addEventListener('click', () => {
      this.closeActiveModal();
      this.startRun();
    });

    this.overlayRoot.appendChild(backdrop);
    this.activeModalCleanup = () => {
      window.removeEventListener('keydown', onKey);
      backdrop.remove();
    };
  }

  /** Reconciles DOM UI after programmatic `window.__omGame.sendAction()` mutations. */
  private syncUiFromController(): void {
    const mode = this.controller.getMode();
    if (mode === 'dashboard') {
      this.showDashboard();
      return;
    }
    if (mode === 'run') {
      if (!this.hudView || !this.promptView) {
        this.clearActiveView();
        this.mountRunShell();
      }
      const hud = this.controller.getHudSnapshot();
      const prompt = this.controller.getCurrentPrompt();
      this.hudView?.update(hud);

      if (hud.wave === 'relic_draft') {
        this.openRelicDraftModal(this.controller.getRelicDraftOptions());
      } else if (hud.wave === 'run_complete') {
        const summary = this.controller.getLastRunSummary();
        if (summary) this.openRunSummaryModal(summary);
      } else if (prompt) {
        this.closeActiveModal();
        if (this.promptView?.getCurrentPrompt()?.uid === prompt.uid) {
          this.promptView.refreshCnCue(prompt);
        } else {
          this.presentPrompt(prompt, hud);
        }
      }
    }
  }
}

const appRoot = document.getElementById('app');
const canvasEl = document.getElementById('vfx-canvas') as HTMLCanvasElement | null;

if (appRoot && canvasEl) {
  const app = new SignalBreakerApp(appRoot, canvasEl);
  void app.boot();
}
