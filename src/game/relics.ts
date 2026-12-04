import type { ActiveRelicState, RelicDef, RelicId } from '../types';

export const RELIC_CATALOG: Record<RelicId, RelicDef> = {
  root_lens: {
    id: 'root_lens',
    name: 'Root Lens',
    tag: 'MORPHOLOGY',
    description: 'Reveals word-family roots on your next 3 Stage 2–3 prompts without a Hard hint penalty.',
    charges: 3,
  },
  chrono_buffer: {
    id: 'chrono_buffer',
    name: 'Chrono Buffer',
    tag: 'FOCUS',
    description: 'Adds +1.5 s to Stage 2 & Stage 3 response timers for the rest of the run.',
    charges: 99,
  },
  combo_aegis: {
    id: 'combo_aegis',
    name: 'Combo Aegis',
    tag: 'SHIELD',
    description: 'Absorbs your next mistake without resetting your Combo Multiplier (word still enters Quarantine).',
    charges: 1,
  },
  listening_surge: {
    id: 'listening_surge',
    name: 'Listening Surge',
    tag: 'PAPER 3',
    description: '+40% score bonus on UK Audio-Only & Stage 3 prompts for the rest of the run.',
    charges: 99,
  },
};

export function draftRelicChoices(count = 3): RelicDef[] {
  const all = Object.values(RELIC_CATALOG);
  const shuffled = [...all];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, Math.min(count, shuffled.length));
}

export function activateRelic(id: RelicId): ActiveRelicState {
  const def = RELIC_CATALOG[id];
  return {
    id: def.id,
    name: def.name,
    tag: def.tag,
    remainingCharges: def.charges,
  };
}

export function getRelicBonusTimerMs(relic: ActiveRelicState | null, stage: 1 | 2 | 3): number {
  if (!relic || relic.remainingCharges <= 0) return 0;
  if (relic.id === 'chrono_buffer' && stage >= 2) {
    return 1500;
  }
  return 0;
}

export function getRelicScoreMultiplier(
  relic: ActiveRelicState | null,
  audioOnly: boolean,
  stage: 1 | 2 | 3,
): number {
  if (!relic || relic.remainingCharges <= 0) return 1;
  if (relic.id === 'listening_surge' && (audioOnly || stage === 3)) {
    return 1.4;
  }
  return 1;
}

export function tryConsumeAegis(relic: ActiveRelicState | null): boolean {
  if (!relic || relic.id !== 'combo_aegis' || relic.remainingCharges <= 0) {
    return false;
  }
  relic.remainingCharges -= 1;
  return true;
}

export function tryConsumeRootLens(relic: ActiveRelicState | null, stage: 1 | 2 | 3): boolean {
  if (!relic || relic.id !== 'root_lens' || relic.remainingCharges <= 0 || stage < 2) {
    return false;
  }
  relic.remainingCharges -= 1;
  return true;
}
