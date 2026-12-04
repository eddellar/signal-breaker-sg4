import { GAME_CONFIG } from '../config';
import type {
  ImportMergeSummary,
  LearnerCard,
  LearnerProfile,
  PersistedState,
  SessionLog,
  StorageBackendKind,
} from '../types';
import { toIsoDate } from './fsrs';

const IDB_STORE_STATE = 'kv';
const IDB_KEY_MAIN = 'state_v1';
const PORTABLE_PROBE_TIMEOUT_MS = 900;

interface PortableHealthResponse {
  ok?: boolean;
  app?: string;
  storage?: string;
  savePath?: string;
}

export function createDefaultProfile(now: Date = new Date()): LearnerProfile {
  const isoNow = now.toISOString();
  const today = toIsoDate(now);
  return {
    schemaVersion: 1,
    createdAt: isoNow,
    updatedAt: isoNow,
    sprintMode: '14d',
    sprintStartDate: today,
    track: 'B',
    includeBridge: false,
    dailyNewTarget: GAME_CONFIG.sprint.dailyNewTargetByMode['14d'],
    muted: false,
    showCnGlossInStage2: false,
    totalRunsCompleted: 0,
    totalRetrievals: 0,
    currentStreakDays: 0,
    dailyNewIntroduced: {},
  };
}

/**
 * Normalizes v1.0 legacy profiles (missing `includeBridge`) cleanly to v2.0 shape
 * without losing any FSRS cards, sessions, or user settings.
 */
export function normalizePersistedState(raw: PersistedState): PersistedState {
  const prof = raw.profile as Partial<LearnerProfile>;
  const track = prof.track === 'A' || prof.track === 'B' || prof.track === 'C' ? prof.track : 'B';
  const includeBridge =
    typeof prof.includeBridge === 'boolean' ? prof.includeBridge : track === 'A';
  const showCnGlossInStage2 =
    typeof prof.showCnGlossInStage2 === 'boolean' ? prof.showCnGlossInStage2 : track === 'A';
  const defaults = createDefaultProfile();
  return {
    version: 1,
    exportedAt: raw.exportedAt || defaults.updatedAt,
    profile: {
      ...defaults,
      ...prof,
      schemaVersion: 1,
      track,
      includeBridge,
      showCnGlossInStage2,
      dailyNewIntroduced: prof.dailyNewIntroduced ?? {},
    },
    cards: raw.cards ?? {},
    sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
  };
}

export function createEmptyPersistedState(now: Date = new Date()): PersistedState {
  return {
    version: 1,
    exportedAt: now.toISOString(),
    profile: createDefaultProfile(now),
    cards: {},
    sessions: [],
  };
}

function isValidPersistedState(val: unknown): val is PersistedState {
  if (!val || typeof val !== 'object') return false;
  const obj = val as Record<string, unknown>;
  if (obj.version !== 1) return false;
  if (!obj.profile || typeof obj.profile !== 'object') return false;
  if (!obj.cards || typeof obj.cards !== 'object') return false;
  if (!Array.isArray(obj.sessions)) return false;
  return true;
}

function isOpaqueSandboxContext(): boolean {
  try {
    if (typeof window === 'undefined' || !window.location) return false;
    const origin = window.origin ?? window.location.origin;
    if (!origin || origin === 'null') return true;
    if (window.location.protocol === 'file:') return true;
    return false;
  } catch {
    return true;
  }
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T | null> {
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function openIdbSafe(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 1200);

      const req = indexedDB.open(GAME_CONFIG.storage.idbName, GAME_CONFIG.storage.idbVersion);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_STATE)) {
          db.createObjectStore(IDB_STORE_STATE);
        }
      };
      req.onsuccess = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(req.result);
      };
      req.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      };
      req.onblocked = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

function readIdb(db: IDBDatabase): Promise<PersistedState | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_STATE, 'readonly');
      const store = tx.objectStore(IDB_STORE_STATE);
      const req = store.get(IDB_KEY_MAIN);
      req.onsuccess = () => {
        const raw = req.result;
        resolve(isValidPersistedState(raw) ? normalizePersistedState(raw) : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeIdb(db: IDBDatabase, state: PersistedState): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_STATE, 'readwrite');
      const store = tx.objectStore(IDB_STORE_STATE);
      store.put(state, IDB_KEY_MAIN);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function probeLocalStorage(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const probeKey = '__sg4_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * 4-Tier Portable & Sandbox-Safe Storage Service:
 * 1. portable-file (./api/save -> userdata/save.json, mirrored to IndexedDB + sendBeacon flush)
 * 2. indexeddb
 * 3. localstorage
 * 4. memory (zero SecurityError / zero 404 in OpenGame opaque iframe sandbox)
 */
export class StorageService {
  private db: IDBDatabase | null = null;
  private backend: StorageBackendKind = 'memory';
  private isSandboxed = false;
  private portableSavePath: string | null = null;
  private lastSavedAt: string | null = null;
  private latestState: PersistedState | null = null;
  private memoryStore = new Map<string, PersistedState>();
  private beaconListenersBound = false;
  private saveInFlight: Promise<void> = Promise.resolve();

  getBackendKind(): StorageBackendKind {
    return this.backend;
  }

  getIsSandboxed(): boolean {
    return this.isSandboxed;
  }

  getPortableSavePath(): string | null {
    return this.portableSavePath;
  }

  getLastSavedAt(): string | null {
    return this.lastSavedAt;
  }

  async probePortableHealth(healthUrl = './api/health'): Promise<PortableHealthResponse | null> {
    if (isOpaqueSandboxContext()) return null;
    if (typeof window === 'undefined' || !window.location) return null;
    const proto = window.location.protocol;
    if (proto !== 'http:' && proto !== 'https:') return null;

    const health = await fetchJsonWithTimeout<PortableHealthResponse>(
      healthUrl,
      PORTABLE_PROBE_TIMEOUT_MS,
    );
    if (
      health &&
      health.ok === true &&
      health.app === 'signal-breaker-sg4' &&
      health.storage === 'portable-file'
    ) {
      return health;
    }
    return null;
  }

  private async readPortableFile(): Promise<PersistedState | null> {
    const raw = await fetchJsonWithTimeout<unknown>('./api/save', PORTABLE_PROBE_TIMEOUT_MS * 2);
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (obj.exists === false) return null;
    if (isValidPersistedState(raw)) return normalizePersistedState(raw);
    if (obj.state && isValidPersistedState(obj.state)) return normalizePersistedState(obj.state);
    return null;
  }

  private async writePortableFile(state: PersistedState): Promise<boolean> {
    if (typeof fetch !== 'function') return false;
    try {
      const res = await fetch('./api/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
        keepalive: true,
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => null)) as { savedAt?: string } | null;
      this.lastSavedAt = body?.savedAt ?? new Date().toISOString();
      return true;
    } catch {
      return false;
    }
  }

  private bindFlushListeners(): void {
    if (this.beaconListenersBound || typeof window === 'undefined') return;
    this.beaconListenersBound = true;

    const flushBeacon = () => {
      if (this.backend !== 'portable-file' || !this.latestState) return;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          const payload = JSON.stringify(this.latestState);
          const blob = new Blob([payload], { type: 'application/json' });
          navigator.sendBeacon('./api/save', blob);
        }
      } catch {
        // Silent no-op on unload
      }
    };

    window.addEventListener('pagehide', flushBeacon);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flushBeacon();
        }
      });
    }
  }

  async init(): Promise<{
    backend: StorageBackendKind;
    isSandboxed: boolean;
    portableSavePath: string | null;
    state: PersistedState;
  }> {
    // Opaque sandbox (e.g. OpenGame Studio iframe without allow-same-origin) -> skip probes cleanly
    if (isOpaqueSandboxContext()) {
      this.backend = 'memory';
      this.isSandboxed = true;
      this.portableSavePath = null;
      const existing = this.memoryStore.get(IDB_KEY_MAIN);
      const initial = existing ?? createEmptyPersistedState();
      this.memoryStore.set(IDB_KEY_MAIN, initial);
      this.latestState = initial;
      return { backend: this.backend, isSandboxed: true, portableSavePath: null, state: initial };
    }

    // Probe IndexedDB + localStorage first (needed both as Tier 2/3 AND for merging with portable-file!)
    const db = await openIdbSafe();
    this.db = db;
    let localState: PersistedState | null = null;
    if (db) {
      localState = await readIdb(db);
    }
    if (!localState && probeLocalStorage()) {
      localState = this.tryReadLocalStorage();
    }

    // Tier 1: Portable local folder save (./api/health + ./api/save -> userdata/save.json)
    const health = await this.probePortableHealth();
    if (health) {
      this.backend = 'portable-file';
      this.isSandboxed = false;
      this.portableSavePath = health.savePath ?? 'userdata/save.json';
      this.bindFlushListeners();

      const fileState = await this.readPortableFile();
      let resolved: PersistedState;
      let needsSyncToFile = false;

      if (fileState && localState) {
        const { merged } = this.mergeImportedState(fileState, localState);
        resolved = merged;
        needsSyncToFile = true;
      } else if (fileState) {
        resolved = fileState;
        this.lastSavedAt = fileState.exportedAt;
      } else if (localState) {
        resolved = localState;
        needsSyncToFile = true;
      } else {
        resolved = createEmptyPersistedState();
        needsSyncToFile = true;
      }

      this.latestState = resolved;
      if (db) await writeIdb(db, resolved);
      if (needsSyncToFile) {
        await this.writePortableFile(resolved);
      }

      return {
        backend: this.backend,
        isSandboxed: false,
        portableSavePath: this.portableSavePath,
        state: resolved,
      };
    }

    // Tier 2: IndexedDB
    if (db) {
      this.backend = 'indexeddb';
      this.isSandboxed = false;
      this.portableSavePath = null;
      const initial = localState ?? createEmptyPersistedState();
      this.latestState = initial;
      await writeIdb(db, initial);
      this.lastSavedAt = initial.exportedAt;
      return { backend: this.backend, isSandboxed: false, portableSavePath: null, state: initial };
    }

    // Tier 3: localStorage
    if (probeLocalStorage()) {
      this.backend = 'localstorage';
      this.isSandboxed = false;
      this.portableSavePath = null;
      const initial = localState ?? createEmptyPersistedState();
      this.latestState = initial;
      this.tryWriteLocalStorage(initial);
      this.lastSavedAt = initial.exportedAt;
      return { backend: this.backend, isSandboxed: false, portableSavePath: null, state: initial };
    }

    // Tier 4: Memory fallback
    this.backend = 'memory';
    this.isSandboxed = true;
    this.portableSavePath = null;
    const existing = this.memoryStore.get(IDB_KEY_MAIN);
    const initial = existing ?? createEmptyPersistedState();
    this.memoryStore.set(IDB_KEY_MAIN, initial);
    this.latestState = initial;
    return { backend: this.backend, isSandboxed: true, portableSavePath: null, state: initial };
  }

  private tryReadLocalStorage(): PersistedState | null {
    try {
      const raw = window.localStorage.getItem(GAME_CONFIG.storage.localStorageKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isValidPersistedState(parsed) ? normalizePersistedState(parsed) : null;
    } catch {
      return null;
    }
  }

  private tryWriteLocalStorage(state: PersistedState): boolean {
    try {
      window.localStorage.setItem(GAME_CONFIG.storage.localStorageKey, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  async saveState(state: PersistedState): Promise<void> {
    const nowIso = new Date().toISOString();
    const stamped: PersistedState = {
      ...state,
      exportedAt: nowIso,
      profile: {
        ...state.profile,
        updatedAt: nowIso,
      },
      sessions: state.sessions.slice(-GAME_CONFIG.storage.maxSessionLogs),
    };
    this.latestState = stamped;

    const persistTask = async () => {
      if (this.backend === 'portable-file') {
        if (this.db) {
          await writeIdb(this.db, stamped);
        } else if (probeLocalStorage()) {
          this.tryWriteLocalStorage(stamped);
        }
        const ok = await this.writePortableFile(stamped);
        if (ok) return;
      }

      if (this.db) {
        const ok = await writeIdb(this.db, stamped);
        if (ok) {
          this.lastSavedAt = nowIso;
          return;
        }
      }
      if (this.backend === 'localstorage' || probeLocalStorage()) {
        if (this.tryWriteLocalStorage(stamped)) {
          this.lastSavedAt = nowIso;
          return;
        }
      }
      this.memoryStore.set(IDB_KEY_MAIN, stamped);
    };

    // Serialize overlapping writes so rapid card hits never race out-of-order on save.json
    this.saveInFlight = this.saveInFlight.then(persistTask, persistTask);
    return this.saveInFlight;
  }

  async resetAll(): Promise<PersistedState> {
    const fresh = createEmptyPersistedState();
    await this.saveState(fresh);
    return fresh;
  }

  exportBackupJson(state: PersistedState): string {
    const payload: PersistedState = {
      ...state,
      exportedAt: new Date().toISOString(),
    };
    return JSON.stringify(payload, null, 2);
  }

  exportTransferCode(state: PersistedState): string {
    const compact = JSON.stringify({
      ...state,
      exportedAt: new Date().toISOString(),
    });
    const bytes = new TextEncoder().encode(compact);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return `SG4B1:${btoa(binary)}`;
  }

  parseBackupPayload(raw: string): PersistedState {
    const trimmed = raw.trim();
    let jsonText = trimmed;
    if (trimmed.startsWith('SG4B1:')) {
      const b64 = trimmed.slice(6).trim();
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      jsonText = new TextDecoder().decode(bytes);
    }

    const parsed: unknown = JSON.parse(jsonText);
    if (!isValidPersistedState(parsed)) {
      throw new Error('Invalid Signal-Breaker SG4 backup format.');
    }
    return normalizePersistedState(parsed);
  }

  mergeImportedState(
    current: PersistedState,
    incoming: PersistedState,
  ): { merged: PersistedState; summary: ImportMergeSummary } {
    const mergedCards: Record<string, LearnerCard> = { ...current.cards };
    let cardsAdded = 0;
    let cardsMerged = 0;

    for (const [wordId, inCard] of Object.entries(incoming.cards)) {
      const curCard = mergedCards[wordId];
      if (!curCard) {
        mergedCards[wordId] = inCard;
        cardsAdded += 1;
        continue;
      }
      const curTime = curCard.lastReviewedAt ? new Date(curCard.lastReviewedAt).getTime() : 0;
      const inTime = inCard.lastReviewedAt ? new Date(inCard.lastReviewedAt).getTime() : 0;
      if (inTime > curTime || (inTime === curTime && inCard.reviewCount > curCard.reviewCount)) {
        const mergedConf: Record<string, number> = { ...curCard.confusedWith };
        for (const [k, v] of Object.entries(inCard.confusedWith)) {
          mergedConf[k] = Math.max(mergedConf[k] ?? 0, v);
        }
        mergedCards[wordId] = {
          ...inCard,
          confusedWith: mergedConf,
        };
        cardsMerged += 1;
      }
    }

    const sessionMap = new Map<string, SessionLog>();
    for (const s of current.sessions) sessionMap.set(s.id, s);
    let sessionsAdded = 0;
    for (const s of incoming.sessions) {
      if (!sessionMap.has(s.id)) {
        sessionMap.set(s.id, s);
        sessionsAdded += 1;
      }
    }
    const mergedSessions = Array.from(sessionMap.values())
      .sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime())
      .slice(-GAME_CONFIG.storage.maxSessionLogs);

    const curProfTime = new Date(current.profile.updatedAt).getTime();
    const inProfTime = new Date(incoming.profile.updatedAt).getTime();
    const chosenProfile = inProfTime > curProfTime ? incoming.profile : current.profile;

    const mergedDailyNew: Record<string, string[]> = { ...current.profile.dailyNewIntroduced };
    for (const [day, ids] of Object.entries(incoming.profile.dailyNewIntroduced ?? {})) {
      const set = new Set([...(mergedDailyNew[day] ?? []), ...ids]);
      mergedDailyNew[day] = Array.from(set);
    }

    const merged: PersistedState = {
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: {
        ...chosenProfile,
        totalRunsCompleted: Math.max(
          current.profile.totalRunsCompleted,
          incoming.profile.totalRunsCompleted,
        ),
        totalRetrievals: Math.max(
          current.profile.totalRetrievals,
          incoming.profile.totalRetrievals,
        ),
        dailyNewIntroduced: mergedDailyNew,
        diagnostic: chosenProfile.diagnostic ?? current.profile.diagnostic ?? incoming.profile.diagnostic,
        updatedAt: new Date().toISOString(),
      },
      cards: mergedCards,
      sessions: mergedSessions,
    };

    return {
      merged: normalizePersistedState(merged),
      summary: { cardsMerged, cardsAdded, sessionsAdded },
    };
  }
}
