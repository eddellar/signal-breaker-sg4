import type { AudioManifest, AudioModeKind } from '../types';

export type SfxKind =
  | 'hit'
  | 'crit'
  | 'miss'
  | 'shield_break'
  | 'boss_hit'
  | 'boss_clear'
  | 'relic'
  | 'tick';

// Pentatonic C-major intervals for pleasing ascending combo chimes
const COMBO_FREQS = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51];
const SLICE_FADE_SEC = 0.005; // 5 ms gain envelope prevents slice-boundary clicks

/**
 * Dual-mode British English Audio & Procedural Web Audio SFX Engine.
 * - Priority 1: Pre-baked mono MP3 audio sprites via Web Audio API (<20 ms latency, 5 ms fade).
 * - Priority 2: Browser Web Speech API locked to en-GB voice (silent no-op when muted/headless).
 * - SFX: 100% procedural Web Audio synthesis scheduled on ctx.currentTime (0 asset files).
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private manifest: AudioManifest = { version: 1, sprites: {}, clips: {} };
  private readonly rawSpriteBytes = new Map<string, ArrayBuffer>();
  private readonly rawSpriteFetching = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly spriteBuffers = new Map<string, AudioBuffer>();
  private readonly spriteDecoding = new Map<string, Promise<AudioBuffer | null>>();
  private activeVoiceSource: AudioBufferSourceNode | null = null;
  private activeVoiceGain: GainNode | null = null;
  private muted = false;
  private cachedUkVoice: SpeechSynthesisVoice | null = null;

  init(manifest: AudioManifest, muted = false): void {
    this.manifest = manifest;
    this.muted = muted;
    this.refreshUkVoice();
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = () => {
          this.refreshUkVoice();
        };
      }
    } catch {
      // Safe no-op in restricted browser/headless contexts
    }
  }

  getAudioMode(): AudioModeKind {
    const hasClips = Object.keys(this.manifest.clips ?? {}).length > 0;
    const hasSprites = Object.keys(this.manifest.sprites ?? {}).length > 0;
    return hasClips && hasSprites ? 'mp3-sprites' : 'web-speech';
  }

  getMappedClipCount(): number {
    return Object.keys(this.manifest.clips ?? {}).length;
  }

  getLoadedSpriteCount(): number {
    return this.spriteBuffers.size;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    try {
      if (!this.ctx && typeof window !== 'undefined') {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  unlock(): void {
    this.ensureContext();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopSpeech();
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private refreshUkVoice(): void {
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
        return;
      }
      const voices = window.speechSynthesis.getVoices();
      if (!voices || voices.length === 0) return;

      const gbVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('en-gb'));
      if (gbVoices.length > 0) {
        const preferred =
          gbVoices.find((v) => /sonia|ryan|libby|daniel|martha|hazel|george|google uk/i.test(v.name)) ??
          gbVoices[0];
        this.cachedUkVoice = preferred;
        return;
      }
      const sgOrAu = voices.find((v) => /^en-(sg|au|nz|ie)/i.test(v.lang));
      if (sgOrAu) {
        this.cachedUkVoice = sgOrAu;
        return;
      }
      this.cachedUkVoice = voices.find((v) => v.lang.toLowerCase().startsWith('en')) ?? null;
    } catch {
      this.cachedUkVoice = null;
    }
  }

  hasUkVoice(): boolean {
    if (!this.cachedUkVoice) this.refreshUkVoice();
    return Boolean(this.cachedUkVoice && this.cachedUkVoice.lang.toLowerCase().startsWith('en-gb'));
  }

  stopSpeech(): void {
    try {
      if (this.activeVoiceSource) {
        this.activeVoiceSource.stop();
        this.activeVoiceSource.disconnect();
        this.activeVoiceSource = null;
      }
      if (this.activeVoiceGain) {
        this.activeVoiceGain.disconnect();
        this.activeVoiceGain = null;
      }
    } catch {
      this.activeVoiceSource = null;
      this.activeVoiceGain = null;
    }
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
  }

  private fetchSpriteBytes(spriteId: string): Promise<ArrayBuffer | null> {
    const cached = this.rawSpriteBytes.get(spriteId);
    if (cached) return Promise.resolve(cached);

    const pending = this.rawSpriteFetching.get(spriteId);
    if (pending) return pending;

    const url = this.manifest.sprites[spriteId];
    if (!url || typeof fetch !== 'function') return Promise.resolve(null);

    const req = fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (buf) this.rawSpriteBytes.set(spriteId, buf);
        this.rawSpriteFetching.delete(spriteId);
        return buf;
      })
      .catch(() => {
        this.rawSpriteFetching.delete(spriteId);
        return null;
      });

    this.rawSpriteFetching.set(spriteId, req);
    return req;
  }

  private async loadSpriteBuffer(spriteId: string): Promise<AudioBuffer | null> {
    const cached = this.spriteBuffers.get(spriteId);
    if (cached) return cached;

    const pending = this.spriteDecoding.get(spriteId);
    if (pending) return pending;

    const ctx = this.ensureContext();
    if (!ctx) return null;

    const loader = this.fetchSpriteBytes(spriteId)
      .then((raw) => (raw ? ctx.decodeAudioData(raw.slice(0)) : null))
      .then((decoded) => {
        if (decoded) {
          this.spriteBuffers.set(spriteId, decoded);
          this.rawSpriteBytes.delete(spriteId); // free duplicate raw buffer once decoded
        }
        this.spriteDecoding.delete(spriteId);
        return decoded;
      })
      .catch(() => {
        this.spriteDecoding.delete(spriteId);
        return null;
      });

    this.spriteDecoding.set(spriteId, loader);
    return loader;
  }

  /**
   * Silently pre-warms the 1-2 MP3 sprites needed for an upcoming run so
   * playback latency stays under 20 ms from the very first prompt.
   */
  async preloadWords(wordIds: string[]): Promise<void> {
    if (this.getAudioMode() !== 'mp3-sprites' || wordIds.length === 0) return;

    const spriteIds = new Set<string>();
    for (const id of wordIds) {
      const clip = this.manifest.clips[id];
      if (clip && this.manifest.sprites[clip.sprite]) {
        spriteIds.add(clip.sprite);
      }
      if (spriteIds.size >= 2) break; // cap pre-warm to 1-2 active sprites (never fetch all 17 on boot)
    }

    if (spriteIds.size === 0) return;
    const tasks = Array.from(spriteIds).map(async (sid) => {
      if (this.ctx && !this.muted) {
        await this.loadSpriteBuffer(sid);
      } else {
        await this.fetchSpriteBytes(sid);
      }
    });
    await Promise.allSettled(tasks);
  }

  async playWord(wordId: string, fallbackText: string): Promise<void> {
    if (this.muted) return;

    // Tier 1: Pre-baked mono MP3 sprite slice via Web Audio API with 5 ms click-free envelope
    const clip = this.manifest.clips[wordId];
    if (clip && this.manifest.sprites[clip.sprite]) {
      const ctx = this.ensureContext();
      if (ctx) {
        const buffer = await this.loadSpriteBuffer(clip.sprite);
        if (buffer) {
          this.stopSpeech();
          try {
            const startSec = Math.max(0, Math.min(clip.start, Math.max(0, buffer.duration - 0.05)));
            const maxDur = Math.max(0.05, buffer.duration - startSec);
            const durSec = Math.min(maxDur, Math.max(0.08, clip.dur));
            const fade = Math.min(SLICE_FADE_SEC, durSec * 0.2);

            const src = ctx.createBufferSource();
            const gain = ctx.createGain();
            const t0 = ctx.currentTime;

            src.buffer = buffer;
            gain.gain.setValueAtTime(0.0001, t0);
            gain.gain.linearRampToValueAtTime(1.0, t0 + fade);
            gain.gain.setValueAtTime(1.0, Math.max(t0 + fade, t0 + durSec - fade));
            gain.gain.linearRampToValueAtTime(0.0001, t0 + durSec);

            src.connect(gain);
            gain.connect(ctx.destination);
            src.start(t0, startSec, durSec);

            this.activeVoiceSource = src;
            this.activeVoiceGain = gain;
            src.onended = () => {
              if (this.activeVoiceSource === src) {
                this.activeVoiceSource = null;
                this.activeVoiceGain = null;
              }
            };
            return;
          } catch {
            // Fall through cleanly to en-GB Web Speech API
          }
        }
      }
    }

    // Tier 2: Browser Web Speech API locked to en-GB (also handles Diagnostic items)
    try {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
        return;
      }
      if (!this.cachedUkVoice) this.refreshUkVoice();
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(fallbackText);
      utter.lang = 'en-GB';
      utter.rate = 0.96;
      utter.pitch = 1.0;
      if (this.cachedUkVoice) {
        utter.voice = this.cachedUkVoice;
      }
      window.speechSynthesis.speak(utter);
    } catch {
      // Silent no-op in headless/muted environments
    }
  }

  playSfx(kind: SfxKind, combo = 1): void {
    if (this.muted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const tone = (
        freq: number,
        startOffset: number,
        dur: number,
        type: OscillatorType,
        peakGain: number,
        endFreq?: number,
      ) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + startOffset);
        if (endFreq !== undefined) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + startOffset + dur);
        }
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.linearRampToValueAtTime(peakGain, now + startOffset + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + dur + 0.02);
      };

      const comboIdx = Math.min(COMBO_FREQS.length - 1, Math.max(0, combo - 1));
      const baseFreq = COMBO_FREQS[comboIdx];

      switch (kind) {
        case 'hit':
          tone(baseFreq, 0, 0.11, 'triangle', 0.12);
          break;
        case 'crit':
          tone(baseFreq, 0, 0.10, 'triangle', 0.14);
          tone(baseFreq * 1.5, 0.055, 0.14, 'sine', 0.12);
          break;
        case 'shield_break':
          tone(392, 0, 0.08, 'sawtooth', 0.08, 784);
          tone(784, 0.06, 0.16, 'triangle', 0.12);
          break;
        case 'boss_hit':
          tone(220, 0, 0.11, 'square', 0.09, 110);
          tone(baseFreq * 1.25, 0.04, 0.14, 'triangle', 0.13);
          break;
        case 'boss_clear':
          tone(523.25, 0, 0.14, 'triangle', 0.14);
          tone(659.25, 0.1, 0.14, 'triangle', 0.14);
          tone(783.99, 0.2, 0.16, 'triangle', 0.14);
          tone(1046.5, 0.3, 0.28, 'sine', 0.16);
          break;
        case 'relic':
          tone(440, 0, 0.09, 'sine', 0.1);
          tone(659.25, 0.07, 0.15, 'sine', 0.11);
          break;
        case 'miss':
          tone(185, 0, 0.17, 'sine', 0.13, 120);
          break;
        case 'tick':
          tone(920, 0, 0.03, 'sine', 0.04);
          break;
      }
    } catch {
      // Safe no-op
    }
  }
}
