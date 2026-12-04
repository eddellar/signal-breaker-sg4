import type {
  AudioModeKind,
  DashboardMetrics,
  ImportMergeSummary,
  LearnerProfile,
  PriorityTier,
  SprintMode,
  SprintTrack,
  StorageBackendKind,
} from '../types';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function trackDisplay(track: LearnerProfile['track']): string {
  switch (track) {
    case 'A':
      return 'Track A · China G9 → Sec 4 Ramp';
    case 'C':
      return 'Track C · Distinction Polish';
    default:
      return 'Track B · Standard O-Level';
  }
}

function storageBadgeMeta(
  kind: StorageBackendKind,
  portableSavePath: string | null,
  lastSavedAt: string | null
): { label: string; cls: string; title: string } {
  const savedNote = lastSavedAt ? ` · Last saved ${lastSavedAt.slice(11, 19)}` : '';
  switch (kind) {
    case 'portable-file': {
      const pathText = portableSavePath ?? 'userdata/save.json';
      return {
        label: `Portable Save · ${pathText}`,
        cls: 'badge-green',
        title: `Auto-saved directly inside portable folder (${pathText})${savedNote}`,
      };
    }
    case 'indexeddb':
      return {
        label: 'IndexedDB Local',
        cls: 'badge-neutral',
        title: `Stored locally in browser IndexedDB${savedNote}`,
      };
    case 'localstorage':
      return {
        label: 'LocalStorage',
        cls: 'badge-neutral',
        title: `Stored in browser LocalStorage${savedNote}`,
      };
    default:
      return {
        label: 'Memory Sandbox',
        cls: 'badge-amber',
        title: 'Sandboxed preview (in-memory only — export JSON to save)',
      };
  }
}

function audioBadgeMeta(
  mode: AudioModeKind,
  mappedClipCount: number,
  muted: boolean
): { label: string; cls: string; title: string } {
  if (muted) {
    return {
      label: 'UK Audio · Muted',
      cls: 'badge-coral',
      title: 'Audio is muted (press M or click speaker to enable)',
    };
  }
  if (mode === 'mp3-sprites' && mappedClipCount > 0) {
    return {
      label: `Offline UK MP3 (${mappedClipCount})`,
      cls: 'badge-cyan',
      title: `Pre-baked offline British RP MP3 sprites active (${mappedClipCount} words mapped)`,
    };
  }
  return {
    label: 'UK Web Speech (en-GB)',
    cls: 'badge-neutral',
    title: 'Using browser en-GB Web Speech synthesis fallback',
  };
}

function radarIconSvg(): string {
  return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="4"></circle><line x1="12" y1="12" x2="18.36" y2="5.64"></line></svg>`;
}

function backupIconSvg(): string {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`;
}

function audioIconSvg(muted: boolean): string {
  if (muted) {
    return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
  }
  return `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>`;
}

function trackQueueLabel(track: SprintTrack, includeBridge: boolean): string {
  if (track === 'A') {
    return includeBridge ? 'Bridge → P0 → P1 → P2' : 'P0 → P1 → P2';
  }
  if (track === 'C') {
    return includeBridge ? 'Bridge → P1 → P2 → P0' : 'P1 → P2 → P0';
  }
  return includeBridge ? 'Bridge → P0 → P1 → P2' : 'P0 → P1 → P2';
}

export interface DashboardRenderData {
  profile: LearnerProfile;
  metrics: DashboardMetrics;
  storageBackend: StorageBackendKind;
  isSandboxed: boolean;
  manifestLicense: string;
}

export interface DashboardCallbacks {
  onStartRun: () => void;
  onStartDiagnostic: () => void;
  onChangeSprintMode: (mode: SprintMode) => void;
  onChangeTrack: (track: SprintTrack) => void;
  onToggleBridge: (enabled: boolean) => void;
  onToggleCnHints: (enabled: boolean) => void;
  onToggleMute: () => void;
  onOpenBackup: () => void;
}

export function renderDashboard(
  container: HTMLElement,
  data: DashboardRenderData,
  callbacks: DashboardCallbacks
): void {
  const { profile, metrics, storageBackend, manifestLicense } = data;
  const activeTotal = Math.max(1, metrics.activePoolTotal || metrics.totalBankItems);
  const lockedCount = metrics.examLockedCount;
  const seenCount =
    metrics.examLockedCount +
    metrics.stage3Count +
    metrics.stage2Count +
    metrics.stage1Count +
    metrics.assumedKnownCount;

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const lockedFrac = Math.min(1, lockedCount / activeTotal);
  const seenFrac = Math.min(1, seenCount / activeTotal);
  const lockedOffset = circumference * (1 - lockedFrac);
  const seenOffset = circumference * (1 - seenFrac);

  const retentionTarget = profile.sprintMode === '14d' ? '92%' : '90%';
  const hasDiagnostic = Boolean(profile.diagnostic);
  const arpmDisplay = metrics.avgArpm > 0 ? metrics.avgArpm.toFixed(1) : '--';
  const effectiveStorage = metrics.storageBackend ?? storageBackend;
  const storageBadge = storageBadgeMeta(
    effectiveStorage,
    metrics.portableSavePath,
    metrics.lastSavedAt
  );
  const audioBadge = audioBadgeMeta(metrics.audioMode, metrics.mappedClipCount, profile.muted);
  const footerRuntime =
    effectiveStorage === 'portable-file'
      ? `Portable Folder Save (${metrics.portableSavePath ?? 'userdata/save.json'})`
      : 'Offline Local FSRS-5';

  const tierMeta: Array<{
    tier: PriorityTier;
    title: string;
    subtitle: string;
    badgeCls: string;
  }> = [
    {
      tier: 'Bridge',
      title: 'Bridge',
      subtitle: 'China G9 → Sec 4 Ramp (B1–B2)',
      badgeCls: 'badge-amber',
    },
    {
      tier: 'P0',
      title: 'P0 Core',
      subtitle: 'O-Level Survival Essentials',
      badgeCls: 'badge-cyan',
    },
    {
      tier: 'P1',
      title: 'P1 Distinction',
      subtitle: 'Paper 1/2 Precision & IYOW',
      badgeCls: 'badge-green',
    },
    {
      tier: 'P2',
      title: 'P2 A1 Polish',
      subtitle: 'C1–C2 Nuance & Editing Traps',
      badgeCls: 'badge-violet',
    },
  ];

  const primaryTier: PriorityTier = metrics.includeBridge
    ? 'Bridge'
    : profile.track === 'C'
      ? 'P1'
      : 'P0';

  const tierCardsHtml = tierMeta
    .map(({ tier, title, subtitle, badgeCls }) => {
      const stats = metrics.tierBreakdown[tier] ?? { total: 0, locked: 0, active: 0, unseen: 0 };
      const isExcluded = tier === 'Bridge' && !metrics.includeBridge;
      const isPriority = tier === primaryTier && stats.total > 0;
      const denom = Math.max(1, stats.total);
      const lockedPct = stats.total > 0 ? Math.min(100, (stats.locked / denom) * 100) : 0;
      const activePct =
        stats.total > 0 ? Math.min(100 - lockedPct, (stats.active / denom) * 100) : 0;
      const statusLabel = isExcluded
        ? 'OFF'
        : stats.total === 0
          ? 'Pending'
          : isPriority
            ? 'Next'
            : 'Active';
      return `
        <div class="tier-card${isExcluded ? ' is-excluded' : ''}${isPriority ? ' is-priority' : ''}" data-tier-card="${tier}">
          <div class="tier-card-top">
            <span class="tier-card-name">${escapeHtml(title)}</span>
            <span class="badge ${isExcluded ? 'badge-neutral' : badgeCls}">${statusLabel}</span>
          </div>
          <div class="tier-card-sub">${escapeHtml(subtitle)}</div>
          <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(lockedPct)}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(title)} mastery">
            <div class="progress-fill-green" style="width:${lockedPct.toFixed(1)}%"></div>
            <div class="progress-fill-cyan" style="width:${activePct.toFixed(1)}%"></div>
          </div>
          <div class="tier-card-stats">
            <span>${stats.locked}/${stats.total} locked</span>
            <span>${stats.active} active</span>
          </div>
        </div>
      `;
    })
    .join('');

  const bridgeTotal = metrics.tierBreakdown.Bridge?.total ?? 0;
  const queueOrderText = trackQueueLabel(profile.track, metrics.includeBridge);

  const papers: Array<{ key: 'P1' | 'P2' | 'P3' | 'P4'; name: string }> = [
    { key: 'P1', name: 'Paper 1 · Writing & Editing' },
    { key: 'P2', name: 'Paper 2 · Comprehension & Summary' },
    { key: 'P3', name: 'Paper 3 · Listening (UK Audio)' },
    { key: 'P4', name: 'Paper 4 · Oral & Pronunciation' },
  ];

  const paperRowsHtml = papers
    .map(({ key, name }) => {
      const stat = metrics.paperCoverage[key];
      const pTotal = Math.max(1, stat.total);
      const masteredPct = Math.min(100, (stat.mastered / pTotal) * 100);
      const activeOnly = Math.max(0, stat.seen - stat.mastered);
      const seenPct = Math.min(100 - masteredPct, (activeOnly / pTotal) * 100);
      return `
        <div class="paper-row">
          <div class="paper-row-head">
            <span class="paper-name">${escapeHtml(name)}</span>
            <span class="paper-count">${stat.mastered} locked &middot; ${stat.seen}/${stat.total}</span>
          </div>
          <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(masteredPct)}" aria-valuemin="0" aria-valuemax="100" aria-label="${escapeHtml(name)}">
            <div class="progress-fill-green" style="width:${masteredPct.toFixed(1)}%"></div>
            <div class="progress-fill-cyan" style="width:${seenPct.toFixed(1)}%"></div>
          </div>
        </div>
      `;
    })
    .join('');

  const diagnosticNote = profile.diagnostic
    ? `${escapeHtml(profile.diagnostic.summaryText)} (Est. ${escapeHtml(profile.diagnostic.estimatedCefr)}, ${profile.diagnostic.assumedKnownBands.length} band(s) fast-tracked)`
    : 'Take the 3-minute 42-item adaptive placement test to skip words you already know and unlock your optimal O-Level track.';

  container.innerHTML = `
    <div class="dashboard-shell">
      <header class="dash-header">
        <div class="brand-lockup">
          <div class="brand-emblem">${radarIconSvg()}</div>
          <div>
            <h1 class="brand-title">SIGNAL-BREAKER <span class="accent-cyan">SG4</span></h1>
            <p class="brand-sub">Singapore Sec 4 &middot; GCE O-Level 1184 FSRS-5 Sprint</p>
          </div>
        </div>

        <div class="dash-header-actions">
          <div class="sprint-toggle" role="group" aria-label="Sprint mode">
            <button type="button" class="sprint-toggle-btn ${profile.sprintMode === '14d' ? 'is-active' : ''}" data-dash="mode-14d" aria-pressed="${profile.sprintMode === '14d'}">
              14-Day Cram
            </button>
            <button type="button" class="sprint-toggle-btn ${profile.sprintMode === '30d' ? 'is-active' : ''}" data-dash="mode-30d" aria-pressed="${profile.sprintMode === '30d'}">
              30-Day Mastery
            </button>
          </div>
          <button type="button" class="icon-btn" data-dash="backup" title="Export or Import JSON Save">
            ${backupIconSvg()} <span>Backup</span>
          </button>
          <button type="button" class="icon-btn ${profile.muted ? 'is-muted' : ''}" data-dash="mute" aria-label="Toggle audio mute" aria-pressed="${profile.muted}">
            ${audioIconSvg(profile.muted)}
          </button>
        </div>
      </header>

      <main class="dash-grid">
        <section class="panel panel-hero" aria-label="Sprint mastery overview">
          <div class="panel-title-row">
            <h2 class="panel-title">Exam-Locked Progress</h2>
            <span class="badge badge-cyan">${escapeHtml(trackDisplay(profile.track))}</span>
          </div>

          <div class="hero-body">
            <div class="progress-ring-wrap" aria-label="${lockedCount} of ${metrics.activePoolTotal} active pool words exam-locked">
              <svg class="progress-ring-svg" viewBox="0 0 124 124">
                <circle class="ring-track" cx="62" cy="62" r="${radius}"></circle>
                <circle class="ring-fill-stage" cx="62" cy="62" r="${radius}"
                  stroke-dasharray="${circumference.toFixed(1)}"
                  stroke-dashoffset="${seenOffset.toFixed(1)}"></circle>
                <circle class="ring-fill-locked" cx="62" cy="62" r="${radius}"
                  stroke-dasharray="${circumference.toFixed(1)}"
                  stroke-dashoffset="${lockedOffset.toFixed(1)}"></circle>
              </svg>
              <div class="ring-center">
                <div class="ring-value">${lockedCount}</div>
                <div class="ring-label">Locked / ${metrics.activePoolTotal}</div>
              </div>
            </div>

            <div class="hero-metrics">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="badge badge-green">Day ${metrics.sprintDay} / ${metrics.sprintTotalDays}</span>
                <span class="badge badge-neutral">${metrics.daysUntilExam}d to Exam Cap</span>
                <span class="badge ${storageBadge.cls}" data-dash="storage-badge" title="${escapeHtml(storageBadge.title)}">${escapeHtml(storageBadge.label)}</span>
                <span class="badge ${audioBadge.cls}" data-dash="audio-badge" title="${escapeHtml(audioBadge.title)}">${escapeHtml(audioBadge.label)}</span>
              </div>

              <div class="metric-strip">
                <div class="metric-box">
                  <div class="metric-num accent-cyan">${metrics.dueNowCount}</div>
                  <div class="metric-cap">FSRS Due</div>
                </div>
                <div class="metric-box">
                  <div class="metric-num accent-green">${metrics.todayNewIntroduced}/${metrics.todayNewCap}</div>
                  <div class="metric-cap">Today New</div>
                </div>
                <div class="metric-box">
                  <div class="metric-num accent-violet">${arpmDisplay}</div>
                  <div class="metric-cap">Avg ARPM</div>
                </div>
              </div>

              <div class="hero-cta-row">
                <button type="button" class="btn btn-primary btn-lg" data-dash="start-run">
                  Start Signal-Breaker Run (~4 min)
                </button>
                <button type="button" class="btn ${hasDiagnostic ? 'btn-ghost' : 'btn-amber'} btn-lg" data-dash="start-diagnostic">
                  ${hasDiagnostic ? 'Retest Diagnostic' : 'Start 42-Item Diagnostic'}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section class="panel" aria-label="O-Level Paper 1 to 4 coverage">
          <div class="panel-title-row">
            <h2 class="panel-title">O-Level 1184 Paper Breakdown</h2>
            <span class="badge badge-neutral">Target R &ge; ${retentionTarget}</span>
          </div>
          <div class="paper-list">
            ${paperRowsHtml}
          </div>
        </section>
      </main>

      <section class="panel tier-panel" aria-label="4-Tier vocabulary packs and track controls">
        <div class="tier-controls-row">
          <div class="tier-heading-group">
            <h2 class="panel-title">4-Tier Curriculum Bank (${metrics.totalBankItems.toLocaleString()} words)</h2>
            <span class="badge badge-cyan" data-dash="queue-order">Queue: ${escapeHtml(queueOrderText)}</span>
          </div>
          <div class="tier-actions-group">
            <div class="track-toggle" role="group" aria-label="Curriculum track selector">
              <button type="button" class="track-toggle-btn ${profile.track === 'A' ? 'is-active' : ''}" data-dash="track-A" aria-pressed="${profile.track === 'A'}" title="China Grade 9 to SG Sec 4 Ramp (auto-enables Bridge pack + Stage 2 CN hints)">
                Track A · G9&rarr;Sec4
              </button>
              <button type="button" class="track-toggle-btn ${profile.track === 'B' ? 'is-active' : ''}" data-dash="track-B" aria-pressed="${profile.track === 'B'}">
                Track B · Standard
              </button>
              <button type="button" class="track-toggle-btn ${profile.track === 'C' ? 'is-active' : ''}" data-dash="track-C" aria-pressed="${profile.track === 'C'}">
                Track C · Polish
              </button>
            </div>
            <div class="tier-pill-toggles">
              <button type="button" class="bridge-toggle-btn ${metrics.includeBridge ? 'is-on' : ''}" data-dash="toggle-bridge" aria-pressed="${metrics.includeBridge}" title="Include or exclude the China G9->Sec4 Foundation Bridge pack in active runs">
                <span class="bridge-dot" aria-hidden="true"></span>
                <span>Bridge Pack: ${metrics.includeBridge ? 'ON' : 'OFF'}${bridgeTotal > 0 ? ` (${bridgeTotal})` : ''}</span>
              </button>
              <button type="button" class="bridge-toggle-btn ${metrics.showCnGlossInStage2 ? 'is-on' : ''}" data-dash="toggle-cn-hints" aria-pressed="${metrics.showCnGlossInStage2}" title="Show bilingual Chinese gloss cues on Stage 2 cloze, IYOW &amp; collocation prompts">
                <span class="bridge-dot" aria-hidden="true"></span>
                <span>CN Hints: ${metrics.showCnGlossInStage2 ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>
        </div>
        <div class="tier-grid">
          ${tierCardsHtml}
        </div>
      </section>

      <section class="dash-subgrid" aria-label="Mastery ladder and sprint telemetry">
        <div class="mini-card">
          <div class="mini-card-label">Mastery Ladder</div>
          <div class="mini-card-value">
            S1: ${metrics.stage1Count} &middot; S2: ${metrics.stage2Count} &middot; S3: ${metrics.stage3Count}
          </div>
          <div class="mini-card-note">
            Exam-Locked: <strong class="accent-green">${metrics.examLockedCount}</strong> &middot;
            Assumed Known: <strong>${metrics.assumedKnownCount}</strong> &middot;
            Unseen: <strong>${metrics.newRemainingCount}</strong>
          </div>
        </div>

        <div class="mini-card">
          <div class="mini-card-label">Daily Cadence &amp; Leeches</div>
          <div class="mini-card-value">
            ${metrics.todayReviewsCompleted} retrievals today &middot; ${profile.currentStreakDays}d streak
          </div>
          <div class="mini-card-note">
            Runs completed: <strong>${profile.totalRunsCompleted}</strong> &middot;
            Active leeches: <strong class="${metrics.leechCount > 0 ? 'accent-amber' : 'accent-green'}">${metrics.leechCount}</strong>
          </div>
        </div>

        <div class="mini-card">
          <div class="mini-card-label">Diagnostic Calibration</div>
          <div class="mini-card-value">
            ${profile.diagnostic ? `Calibrated (${escapeHtml(profile.diagnostic.estimatedCefr)})` : 'Not Calibrated Yet'}
          </div>
          <div class="mini-card-note">${diagnosticNote}</div>
        </div>
      </section>

      <footer class="dash-footer">
        <span>Data License: ${escapeHtml(manifestLicense)} &middot; Sources: NGSL 1.2, NAWL 1.2, CEFR-J 1.6, Octanove, Wiktionary/Kaikki, OEWN, CC-CEDICT, BNC.</span>
        <span>British/Singapore Standard English (BrE) &middot; ${escapeHtml(footerRuntime)}</span>
      </footer>
    </div>
  `;

  container.querySelector('[data-dash="start-run"]')?.addEventListener('click', () => {
    callbacks.onStartRun();
  });
  container.querySelector('[data-dash="start-diagnostic"]')?.addEventListener('click', () => {
    callbacks.onStartDiagnostic();
  });
  container.querySelector('[data-dash="mode-14d"]')?.addEventListener('click', () => {
    callbacks.onChangeSprintMode('14d');
  });
  container.querySelector('[data-dash="mode-30d"]')?.addEventListener('click', () => {
    callbacks.onChangeSprintMode('30d');
  });
  container.querySelector('[data-dash="track-A"]')?.addEventListener('click', () => {
    callbacks.onChangeTrack('A');
  });
  container.querySelector('[data-dash="track-B"]')?.addEventListener('click', () => {
    callbacks.onChangeTrack('B');
  });
  container.querySelector('[data-dash="track-C"]')?.addEventListener('click', () => {
    callbacks.onChangeTrack('C');
  });
  container.querySelector('[data-dash="toggle-bridge"]')?.addEventListener('click', () => {
    callbacks.onToggleBridge(!metrics.includeBridge);
  });
  container.querySelector('[data-dash="toggle-cn-hints"]')?.addEventListener('click', () => {
    callbacks.onToggleCnHints(!metrics.showCnGlossInStage2);
  });
  container.querySelector('[data-dash="mute"]')?.addEventListener('click', () => {
    callbacks.onToggleMute();
  });
  container.querySelector('[data-dash="backup"]')?.addEventListener('click', () => {
    callbacks.onOpenBackup();
  });
}

export interface BackupModalCallbacks {
  getExportJson: () => string;
  getTransferCode: () => string;
  portableSavePath?: string | null;
  lastSavedAt?: string | null;
  onImportJson: (rawJson: string) => Promise<ImportMergeSummary>;
  onClose: () => void;
}

/**
 * Zero-Server Portability Modal:
 * Download JSON file, copy JSON string, or paste/upload JSON for timestamp-based merge.
 */
export class BackupModal {
  readonly element: HTMLElement;
  private readonly callbacks: BackupModalCallbacks;
  private readonly onKeyBound: (e: KeyboardEvent) => void;
  private statusEl!: HTMLElement;
  private textareaEl!: HTMLTextAreaElement;

  constructor(callbacks: BackupModalCallbacks) {
    this.callbacks = callbacks;
    this.element = document.createElement('div');
    this.element.className = 'modal-backdrop';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-modal', 'true');
    this.element.setAttribute('aria-label', 'Export or import FSRS backup');

    this.onKeyBound = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    };

    this.render();
    window.addEventListener('keydown', this.onKeyBound);
  }

  private render(): void {
    const exported = this.callbacks.getExportJson();
    const portableNotice = this.callbacks.portableSavePath
      ? `<div class="status-note">Portable mode active: auto-saving to <strong>${escapeHtml(this.callbacks.portableSavePath)}</strong>${this.callbacks.lastSavedAt ? ` (last saved ${escapeHtml(this.callbacks.lastSavedAt.slice(0, 19).replace('T', ' '))})` : ''}. Copy the entire folder to move PCs, or export below to sync with mobile.</div>`
      : '';
    this.element.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <div>
            <span class="badge badge-cyan">Zero-Server Portability</span>
            <h2 class="modal-title" style="margin-top:6px">Backup &amp; Merge FSRS Progress</h2>
            <p class="modal-sub">Export your progress to transfer between PC and phone, or merge a JSON backup by newest review timestamp.</p>
          </div>
          <button type="button" class="icon-btn" data-bk="close" aria-label="Close backup modal">&times;</button>
        </div>

        ${portableNotice}

        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-primary btn-sm" data-bk="download">Download .json Backup</button>
          <button type="button" class="btn btn-sm" data-bk="copy">Copy JSON</button>
          <button type="button" class="btn btn-sm" data-bk="copy-code">Copy Transfer Code</button>
          <label class="btn btn-sm" style="margin:0">
            Load .json File
            <input type="file" accept=".json,application/json" data-bk="file" style="display:none" />
          </label>
        </div>

        <div>
          <label for="sg4-backup-json" style="display:block;font-size:0.78rem;color:var(--text-muted);margin-bottom:5px">
            Current Save JSON (or paste JSON / SG4B1 transfer code to Import &amp; Merge):
          </label>
          <textarea id="sg4-backup-json" class="backup-textarea" data-bk="text" spellcheck="false"></textarea>
        </div>

        <div class="status-note" data-bk="status" style="display:none"></div>

        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-bk="close-btn">Close</button>
          <button type="button" class="btn btn-success" data-bk="import">Import &amp; Merge</button>
        </div>
      </div>
    `;

    this.textareaEl = this.element.querySelector('[data-bk="text"]')!;
    this.statusEl = this.element.querySelector('[data-bk="status"]')!;
    this.textareaEl.value = exported;

    this.element.querySelector('[data-bk="close"]')?.addEventListener('click', () => this.close());
    this.element.querySelector('[data-bk="close-btn"]')?.addEventListener('click', () => this.close());
    this.element.addEventListener('click', (e) => {
      if (e.target === this.element) this.close();
    });

    this.element.querySelector('[data-bk="download"]')?.addEventListener('click', () => {
      const json = this.callbacks.getExportJson();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sg4-progress-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.showStatus(`Downloaded sg4-progress-${stamp}.json`, false);
    });

    this.element.querySelector('[data-bk="copy"]')?.addEventListener('click', async () => {
      const json = this.callbacks.getExportJson();
      this.textareaEl.value = json;
      try {
        await navigator.clipboard.writeText(json);
        this.showStatus('Copied save JSON to clipboard.', false);
      } catch {
        this.textareaEl.select();
        this.showStatus('Selected JSON — press Ctrl+C to copy.', false);
      }
    });

    this.element.querySelector('[data-bk="copy-code"]')?.addEventListener('click', async () => {
      const code = this.callbacks.getTransferCode();
      this.textareaEl.value = code;
      try {
        await navigator.clipboard.writeText(code);
        this.showStatus('Copied SG4B1 transfer code to clipboard (paste on mobile/desktop to merge).', false);
      } catch {
        this.textareaEl.select();
        this.showStatus('Selected SG4B1 transfer code — press Ctrl+C to copy.', false);
      }
    });

    const fileInput = this.element.querySelector<HTMLInputElement>('[data-bk="file"]');
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        this.textareaEl.value = text;
        await this.performImport(text);
      } catch (err) {
        this.showStatus(`Failed to read file: ${String(err)}`, true);
      }
    });

    this.element.querySelector('[data-bk="import"]')?.addEventListener('click', async () => {
      await this.performImport(this.textareaEl.value);
    });
  }

  private async performImport(raw: string): Promise<void> {
    if (!raw.trim()) {
      this.showStatus('Paste valid Signal-Breaker JSON first.', true);
      return;
    }
    try {
      const res = await this.callbacks.onImportJson(raw);
      this.showStatus(
        `Merged backup: +${res.cardsAdded} new cards, ${res.cardsMerged} updated, +${res.sessionsAdded} sessions.`,
        false
      );
    } catch (err) {
      this.showStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  private showStatus(msg: string, isError: boolean): void {
    this.statusEl.style.display = 'block';
    this.statusEl.textContent = msg;
    this.statusEl.classList.toggle('is-error', isError);
  }

  private close(): void {
    this.destroy();
    this.callbacks.onClose();
  }

  destroy(): void {
    window.removeEventListener('keydown', this.onKeyBound);
    this.element.remove();
  }
}
