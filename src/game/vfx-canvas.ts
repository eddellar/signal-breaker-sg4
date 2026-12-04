/**
 * Standalone 60 fps Ambient Tactical Signal VFX Canvas.
 * Zero engine dependencies, zero input locks, bursts strictly <= 250 ms.
 */

export type TimerUrgency = 'idle' | 'normal' | 'warning' | 'critical' | 'paused';
export type HitTier = 'normal' | 'fast' | 'crit' | 'boss';

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
}

interface Shockwave {
  x: number;
  y: number;
  age: number;
  life: number;
  maxRadius: number;
  color: string;
  lineWidth: number;
}

interface QuarantineOrb {
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  age: number;
  life: number;
}

interface ScanSweep {
  age: number;
  life: number;
  color: string;
}

export interface Point2D {
  x: number;
  y: number;
}

const COLORS = {
  bg: '#0B1120',
  cyan: '#22D3EE',
  green: '#10B981',
  amber: '#F59E0B',
  coral: '#F43F5E',
  violet: '#A78BFA',
};

export class VfxCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private rafId: number | null = null;
  private lastTs = 0;
  private elapsed = 0;
  private hitStopMs = 0;
  private reducedMotion = false;
  private destroyed = false;

  // Ambient & HUD-synced states
  private timerProgress = 0; // 0 = full remaining, 1 = expired
  private timerUrgency: TimerUrgency = 'idle';
  private timerCenter: Point2D | null = null;
  private timerRadius = 150;

  private combo = 0;
  private overclock = 0; // 0..1
  private isOverdrive = false;
  private flashAlpha = 0;
  private flashColor = COLORS.cyan;

  // Active short-lived bursts (<= 250 ms)
  private sparks: Spark[] = [];
  private waves: Shockwave[] = [];
  private orbs: QuarantineOrb[] = [];
  private sweeps: ScanSweep[] = [];

  private readonly onResizeBound: () => void;
  private readonly onVisibilityBound: () => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.onResizeBound = () => this.resize();
    this.onVisibilityBound = () => this.handleVisibility();

    this.resize();
    window.addEventListener('resize', this.onResizeBound, { passive: true });
    document.addEventListener('visibilitychange', this.onVisibilityBound);
  }

  start(): void {
    if (this.destroyed || this.rafId !== null || !this.ctx) return;
    this.lastTs = performance.now();
    const tick = (now: number) => {
      if (this.destroyed) return;
      const rawDt = Math.min(50, Math.max(0, now - this.lastTs));
      this.lastTs = now;
      this.update(rawDt);
      this.render();
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stop();
    window.removeEventListener('resize', this.onResizeBound);
    document.removeEventListener('visibilitychange', this.onVisibilityBound);
  }

  resize(): void {
    const w = Math.max(1, window.innerWidth || 1280);
    const h = Math.max(1, window.innerHeight || 720);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  /** Syncs the radial timer ring around the active prompt core. */
  setTimer(progressElapsed01: number, urgency: TimerUrgency): void {
    this.timerProgress = Math.max(0, Math.min(1, progressElapsed01));
    this.timerUrgency = urgency;
  }

  /** Anchors the subtle radial ring to a DOM element (e.g., prompt card center). */
  setTimerAnchor(rect: DOMRect | null): void {
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      this.timerCenter = null;
      return;
    }
    this.timerCenter = {
      x: rect.left + rect.width * 0.5,
      y: rect.top + rect.height * 0.5,
    };
    this.timerRadius = Math.max(110, Math.min(Math.max(rect.width, rect.height) * 0.56, 360));
  }

  /** Updates combo aura and overclock pulse intensity. */
  setCombo(combo: number, overclock01: number, isOverdrive = false): void {
    this.combo = Math.max(0, combo);
    this.overclock = Math.max(0, Math.min(1, overclock01));
    this.isOverdrive = isOverdrive;
  }

  /** Crisp hit burst + brief visual-only hit-stop (never blocks DOM input). */
  triggerHit(origin?: Point2D, tier: HitTier = 'normal'): void {
    if (this.reducedMotion) return;
    const cx = origin?.x ?? this.timerCenter?.x ?? this.width * 0.5;
    const cy = origin?.y ?? this.timerCenter?.y ?? this.height * 0.45;

    const color =
      tier === 'boss'
        ? COLORS.violet
        : tier === 'crit' || tier === 'fast'
          ? COLORS.cyan
          : COLORS.green;

    const sparkCount = tier === 'boss' ? 24 : tier === 'crit' ? 18 : 12;
    const life = tier === 'boss' ? 245 : 210;

    // Brief visual-only micro hit-stop (40-75 ms)
    this.hitStopMs = tier === 'boss' ? 75 : tier === 'crit' ? 50 : 35;
    this.flashColor = color;
    this.flashAlpha = tier === 'boss' ? 0.16 : 0.1;

    this.waves.push({
      x: cx,
      y: cy,
      age: 0,
      life,
      maxRadius: tier === 'boss' ? 210 : 145,
      color,
      lineWidth: tier === 'boss' ? 3 : 2,
    });

    for (let i = 0; i < sparkCount; i++) {
      const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.35;
      const speed = 220 + Math.random() * (tier === 'boss' ? 340 : 240);
      this.sparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        life: 160 + Math.random() * 85,
        size: 2 + Math.random() * 2.5,
        color,
      });
    }
  }

  /** Calm coral ripple + glowing amber quarantine orb flying into the tray. */
  triggerMiss(origin?: Point2D, quarantineTarget?: Point2D): void {
    if (this.reducedMotion) return;
    const sx = origin?.x ?? this.timerCenter?.x ?? this.width * 0.5;
    const sy = origin?.y ?? this.timerCenter?.y ?? this.height * 0.48;
    const tx = quarantineTarget?.x ?? this.width * 0.5;
    const ty = quarantineTarget?.y ?? 76;

    this.flashColor = COLORS.coral;
    this.flashAlpha = 0.12;

    this.waves.push({
      x: sx,
      y: sy,
      age: 0,
      life: 220,
      maxRadius: 110,
      color: COLORS.coral,
      lineWidth: 2,
    });

    this.orbs.push({
      sx,
      sy,
      cx: (sx + tx) * 0.5 + (sx < this.width * 0.5 ? -40 : 40),
      cy: Math.min(sy, ty) - 45,
      tx,
      ty,
      age: 0,
      life: 240,
    });
  }

  /** Emerald cleanse burst when a Quarantine word is redeemed. */
  triggerPurge(origin?: Point2D): void {
    if (this.reducedMotion) return;
    const cx = origin?.x ?? this.width * 0.5;
    const cy = origin?.y ?? 80;
    this.waves.push({
      x: cx,
      y: cy,
      age: 0,
      life: 230,
      maxRadius: 96,
      color: COLORS.green,
      lineWidth: 2.5,
    });
    for (let i = 0; i < 12; i++) {
      const a = (Math.PI * 2 * i) / 12;
      const spd = 140 + Math.random() * 140;
      this.sparks.push({
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        age: 0,
        life: 180 + Math.random() * 60,
        size: 2.2,
        color: COLORS.green,
      });
    }
  }

  /** Full-width signal sweep on wave or boss completion (<= 250 ms). */
  triggerWaveClear(isBoss = false): void {
    if (this.reducedMotion) return;
    this.sweeps.push({
      age: 0,
      life: 245,
      color: isBoss ? COLORS.green : COLORS.cyan,
    });
  }

  private handleVisibility(): void {
    if (document.hidden) {
      this.stop();
    } else if (!this.destroyed) {
      this.start();
    }
  }

  private update(dtMs: number): void {
    if (this.hitStopMs > 0) {
      this.hitStopMs = Math.max(0, this.hitStopMs - dtMs);
      // Still decay flash slightly so visuals never look frozen
      this.flashAlpha = Math.max(0, this.flashAlpha - dtMs * 0.0005);
      return;
    }

    const dtSec = dtMs * 0.001;
    this.elapsed += dtSec;
    this.flashAlpha = Math.max(0, this.flashAlpha - dtMs * 0.0009);

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dtMs;
      if (s.age >= s.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.x += s.vx * dtSec;
      s.y += s.vy * dtSec;
      s.vx *= 0.92;
      s.vy *= 0.92;
    }

    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      w.age += dtMs;
      if (w.age >= w.life) {
        this.waves.splice(i, 1);
      }
    }

    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i];
      o.age += dtMs;
      if (o.age >= o.life) {
        this.orbs.splice(i, 1);
      }
    }

    for (let i = this.sweeps.length - 1; i >= 0; i--) {
      const sw = this.sweeps[i];
      sw.age += dtMs;
      if (sw.age >= sw.life) {
        this.sweeps.splice(i, 1);
      }
    }
  }

  private render(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.width;
    const h = this.height;

    // 1. Deep Tactical Navy Backdrop
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    // 2. Subtle Perspective Signal Grid
    const gridGap = w < 520 ? 38 : 48;
    const driftY = this.reducedMotion ? 0 : (this.elapsed * 7) % gridGap;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += gridGap) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, h);
    }
    for (let y = driftY - gridGap; y <= h; y += gridGap) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
    }
    ctx.stroke();

    // 3. Ambient Combo / Overclock Aura Vignette
    const comboEnergy = Math.min(1, this.combo / 8);
    if (comboEnergy > 0.05 || this.isOverdrive) {
      const cx = this.timerCenter?.x ?? w * 0.5;
      const cy = this.timerCenter?.y ?? h * 0.45;
      const pulse = this.reducedMotion ? 0 : Math.sin(this.elapsed * (this.isOverdrive ? 6 : 3)) * 0.04;
      const alpha = (this.isOverdrive ? 0.14 : 0.04 + comboEnergy * 0.07) + pulse;
      const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, Math.max(w, h) * 0.58);
      grad.addColorStop(0, this.isOverdrive ? `rgba(167, 139, 250, ${alpha})` : `rgba(34, 211, 238, ${alpha})`);
      grad.addColorStop(1, 'rgba(11, 17, 32, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 4. Radial Countdown Ring behind Prompt Core (when active)
    if (this.timerUrgency !== 'idle') {
      const cx = this.timerCenter?.x ?? w * 0.5;
      const cy = this.timerCenter?.y ?? h * 0.48;
      const r = this.timerRadius;
      const remaining = Math.max(0, 1 - this.timerProgress);
      const ringColor =
        this.timerUrgency === 'critical'
          ? COLORS.coral
          : this.timerUrgency === 'warning'
            ? COLORS.amber
            : this.isOverdrive
              ? COLORS.violet
              : COLORS.cyan;

      ctx.save();
      // Subtle outer track
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Active arc
      const startAngle = -Math.PI * 0.5;
      const endAngle = startAngle + Math.PI * 2 * remaining;
      ctx.beginPath();
      ctx.arc(cx, cy, r, startAngle, endAngle);
      ctx.strokeStyle = ringColor;
      ctx.globalAlpha = this.timerUrgency === 'paused' ? 0.14 : 0.24;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Subtle overclock outer accent ticks
      if (this.overclock > 0.05) {
        ctx.beginPath();
        ctx.arc(cx, cy, r + 9, startAngle, startAngle + Math.PI * 2 * this.overclock);
        ctx.strokeStyle = COLORS.violet;
        ctx.globalAlpha = 0.18;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 5. Edge Feedback Flash (subtle, never harsh)
    if (this.flashAlpha > 0.004) {
      ctx.save();
      ctx.globalAlpha = this.flashAlpha;
      ctx.strokeStyle = this.flashColor;
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, w - 10, h - 10);
      ctx.restore();
    }

    // 6. Shockwaves
    for (const wave of this.waves) {
      const t = Math.min(1, wave.age / wave.life);
      const easeOut = 1 - (1 - t) * (1 - t);
      const radius = 24 + wave.maxRadius * easeOut;
      ctx.save();
      ctx.beginPath();
      ctx.arc(wave.x, wave.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = wave.color;
      ctx.globalAlpha = (1 - t) * 0.65;
      ctx.lineWidth = wave.lineWidth * (1 - t * 0.5);
      ctx.stroke();
      ctx.restore();
    }

    // 7. Sparks
    for (const s of this.sparks) {
      const t = Math.min(1, s.age / s.life);
      ctx.save();
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * (1 - t * 0.4), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 8. Quarantine Orbs (quadratic Bezier flight into Quarantine Tray)
    for (const o of this.orbs) {
      const t = Math.min(1, o.age / o.life);
      const inv = 1 - t;
      const x = inv * inv * o.sx + 2 * inv * t * o.cx + t * t * o.tx;
      const y = inv * inv * o.sy + 2 * inv * t * o.cy + t * t * o.ty;
      ctx.save();
      ctx.globalAlpha = 0.9 * (1 - t * 0.25);
      ctx.fillStyle = COLORS.amber;
      ctx.beginPath();
      ctx.arc(x, y, 6 - t * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#FEF3C7';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    // 9. Wave Clear Signal Sweeps
    for (const sw of this.sweeps) {
      const t = Math.min(1, sw.age / sw.life);
      const y = h * (1 - t);
      ctx.save();
      const grad = ctx.createLinearGradient(0, y - 36, 0, y + 36);
      grad.addColorStop(0, 'rgba(34, 211, 238, 0)');
      grad.addColorStop(0.5, sw.color);
      grad.addColorStop(1, 'rgba(34, 211, 238, 0)');
      ctx.globalAlpha = (1 - t) * 0.28;
      ctx.fillStyle = grad;
      ctx.fillRect(0, y - 36, w, 72);
      ctx.restore();
    }
  }
}
