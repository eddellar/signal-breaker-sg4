import type {
  ConfusableDistractor,
  DistractorIndex,
  LearnerCard,
  PromptChoice,
  VocabItem,
} from '../types';

export function levenshteinDistance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (s === t) return 0;
  if (s.length === 0) return t.length;
  if (t.length === 0) return s.length;

  const prev = new Array<number>(t.length + 1);
  const curr = new Array<number>(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;

  for (let i = 1; i <= s.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j++) prev[j] = curr[j];
  }
  return prev[t.length];
}

export function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function recordConfusion(card: LearnerCard, confusedKey: string): LearnerCard {
  const cleanKey = confusedKey.trim().toLowerCase();
  if (!cleanKey || cleanKey === card.wordId.toLowerCase()) {
    return card;
  }
  return {
    ...card,
    confusedWith: {
      ...card.confusedWith,
      [cleanKey]: (card.confusedWith[cleanKey] ?? 0) + 1,
    },
  };
}

export interface DistractorEngineContext {
  bankById: Map<string, VocabItem>;
  bankList: VocabItem[];
  index: DistractorIndex;
}

/**
 * 4-Rule High-Signal Distractor Generator:
 * 1. Strict POS lock via precomputed DistractorIndex.
 * 2. Morphological / orthographic confusers (confusable_distractors + Levenshtein <= 4).
 * 3. Semantic field / category neighbors.
 * 4. Personal Confusion Matrix priority (surfaces previously confused words until cleanly separated).
 */
export class DistractorEngine {
  private readonly byHeadword = new Map<string, VocabItem>();

  constructor(private readonly ctx: DistractorEngineContext) {
    for (const item of ctx.bankList) {
      this.byHeadword.set(item.headword.toLowerCase(), item);
    }
  }

  private getSamePosPool(target: VocabItem): VocabItem[] {
    const ids = this.ctx.index.byPos[target.pos] ?? [];
    const resolved: VocabItem[] = [];
    for (const id of ids) {
      if (id === target.id) continue;
      const it = this.ctx.bankById.get(id);
      if (it) resolved.push(it);
    }
    if (resolved.length >= 3) return resolved;

    // Fallback scan across full bank matching POS first, then any remaining items
    const samePos = this.ctx.bankList.filter((it) => it.id !== target.id && it.pos === target.pos);
    if (samePos.length >= 3) return samePos;
    return this.ctx.bankList.filter((it) => it.id !== target.id);
  }

  private rankCandidates(target: VocabItem, card?: LearnerCard, preferOrthographic = false): VocabItem[] {
    const pool = this.getSamePosPool(target);
    const confusableWords = new Set(
      target.confusable_distractors.map((d) => d.word.toLowerCase()),
    );
    const confusedMap = card?.confusedWith ?? {};

    const scored = pool.map((cand) => {
      let score = Math.random() * 1.5; // slight variety across retries
      const lw = cand.headword.toLowerCase();

      // Rule 4: Personal Confusion Matrix (highest signal)
      const personalHits = (confusedMap[cand.id] ?? 0) + (confusedMap[lw] ?? 0);
      if (personalHits > 0) score += 25 + personalHits * 5;

      // Rule 2: Curated confusable present in bank
      if (confusableWords.has(lw)) score += 16;

      // Rule 2b: Orthographic proximity
      const editDist = levenshteinDistance(target.headword, cand.headword);
      if (editDist <= 3) score += preferOrthographic ? 14 : 7;
      else if (editDist <= 5 && preferOrthographic) score += 6;

      // Rule 3: Same semantic / lexical category & tier
      if (cand.category === target.category) score += 8;
      if (cand.tier === target.tier) score += 2;

      return { cand, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.cand);
  }

  /**
   * Stage 1A: Visual + UK Audio -> EN definition + CN gloss (4 choices).
   * Early exposures (reviewCount <= 1) mix 1 close confuser + 2 medium same-POS distractors
   * to prevent initial false-memory interference.
   */
  buildStage1MeaningChoices(target: VocabItem, card?: LearnerCard): PromptChoice[] {
    const ranked = this.rankCandidates(target, card, false);
    const earlyExposure = (card?.reviewCount ?? 0) <= 1;

    const chosen: VocabItem[] = [];
    if (earlyExposure && ranked.length >= 6) {
      chosen.push(ranked[0]);
      const midPool = shuffle(ranked.slice(2, Math.min(ranked.length, 14)));
      chosen.push(...midPool.slice(0, 2));
    } else {
      chosen.push(...ranked.slice(0, 3));
    }

    const choices: PromptChoice[] = [
      {
        id: target.id,
        wordId: target.id,
        label: target.en_definition,
        subLabel: target.cn_gloss,
        isCorrect: true,
      },
      ...chosen.slice(0, 3).map((d) => ({
        id: d.id,
        wordId: d.id,
        label: d.en_definition,
        subLabel: d.cn_gloss,
        isCorrect: false,
        whyWrong: `"${d.headword}" means: ${d.en_definition} (${d.cn_gloss})`,
      })),
    ];

    return shuffle(choices);
  }

  /**
   * Stage 1B: Audio-Only -> Pick exact headword (Paper 3 Listening alignment).
   * Prioritizes phonetic & morphological confusables.
   */
  buildStage1AudioWordChoices(target: VocabItem, card?: LearnerCard): PromptChoice[] {
    const seen = new Set<string>([target.headword.toLowerCase()]);
    const distractors: PromptChoice[] = [];

    const phoneticFirst = [...target.confusable_distractors].sort((a, b) => {
      const pa = a.trap_type === 'phonetic' || a.trap_type === 'morphological' ? 0 : 1;
      const pb = b.trap_type === 'phonetic' || b.trap_type === 'morphological' ? 0 : 1;
      return pa - pb;
    });

    for (const cd of phoneticFirst) {
      if (distractors.length >= 2) break;
      const lw = cd.word.toLowerCase();
      if (seen.has(lw)) continue;
      seen.add(lw);
      const bankMatch = this.byHeadword.get(lw);
      distractors.push({
        id: bankMatch?.id ?? `conf_${lw}`,
        wordId: bankMatch?.id ?? lw,
        label: cd.word,
        subLabel: bankMatch?.uk_ipa,
        isCorrect: false,
        whyWrong: cd.why_wrong,
      });
    }

    const orthoBank = this.rankCandidates(target, card, true);
    for (const cand of orthoBank) {
      if (distractors.length >= 3) break;
      const lw = cand.headword.toLowerCase();
      if (seen.has(lw)) continue;
      seen.add(lw);
      distractors.push({
        id: cand.id,
        wordId: cand.id,
        label: cand.headword,
        subLabel: cand.uk_ipa,
        isCorrect: false,
        whyWrong: `"${cand.headword}" (${cand.cn_gloss}) — ${cand.en_definition}`,
      });
    }

    return shuffle([
      {
        id: target.id,
        wordId: target.id,
        label: target.headword,
        subLabel: target.uk_ipa,
        isCorrect: true,
      },
      ...distractors.slice(0, 3),
    ]);
  }

  /**
   * Stage 2A Cloze & Stage 3B Nuance Trap choices using curated confusable_distractors
   * ordered by Personal Confusion Matrix hits, topped up with same-POS items if needed.
   */
  buildContextualWordChoices(
    target: VocabItem,
    correctSurfaceForm: string,
    card?: LearnerCard,
    strictNuanceOnly = false,
  ): PromptChoice[] {
    const seen = new Set<string>([
      target.headword.toLowerCase(),
      correctSurfaceForm.toLowerCase(),
    ]);
    const confusedMap = card?.confusedWith ?? {};

    const orderedConfusables: ConfusableDistractor[] = [...target.confusable_distractors].sort(
      (a, b) => {
        const ca = confusedMap[a.word.toLowerCase()] ?? 0;
        const cb = confusedMap[b.word.toLowerCase()] ?? 0;
        if (cb !== ca) return cb - ca;
        if (strictNuanceOnly) {
          const scoreTrap = (t: ConfusableDistractor['trap_type']) =>
            t === 'semantic_near' || t === 'morphological' || t === 'phonetic' ? 0 : 1;
          return scoreTrap(a.trap_type) - scoreTrap(b.trap_type);
        }
        return 0;
      },
    );

    const distractors: PromptChoice[] = [];
    for (const cd of orderedConfusables) {
      if (distractors.length >= 3) break;
      const lw = cd.word.toLowerCase();
      if (seen.has(lw)) continue;
      seen.add(lw);
      const bankMatch = this.byHeadword.get(lw);
      distractors.push({
        id: bankMatch?.id ?? `conf_${lw}`,
        wordId: bankMatch?.id ?? lw,
        label: cd.word,
        isCorrect: false,
        whyWrong: cd.why_wrong,
      });
    }

    if (distractors.length < 3) {
      const samePos = this.rankCandidates(target, card, false);
      for (const cand of samePos) {
        if (distractors.length >= 3) break;
        const lw = cand.headword.toLowerCase();
        if (seen.has(lw)) continue;
        seen.add(lw);
        distractors.push({
          id: cand.id,
          wordId: cand.id,
          label: cand.headword,
          isCorrect: false,
          whyWrong: `"${cand.headword}" means ${cand.en_definition}`,
        });
      }
    }

    return shuffle([
      {
        id: target.id,
        wordId: target.id,
        label: correctSurfaceForm,
        isCorrect: true,
      },
      ...distractors.slice(0, 3),
    ]);
  }

  /**
   * Stage 2B Paper 2 IYOW Paraphrase choices: pick the tone-preserving synonym/target phrasing.
   */
  buildIyowParaphraseChoices(
    target: VocabItem,
    correctLabel: string,
    card?: LearnerCard,
  ): PromptChoice[] {
    const seen = new Set<string>([correctLabel.toLowerCase(), target.headword.toLowerCase()]);
    const distractors: PromptChoice[] = [];

    // Antonyms make sharpest Paper 2 polarity traps
    for (const ant of target.synonym_register_notes.antonyms ?? []) {
      if (distractors.length >= 1) break;
      if (seen.has(ant.toLowerCase())) continue;
      seen.add(ant.toLowerCase());
      distractors.push({
        id: `ant_${ant.toLowerCase()}`,
        wordId: ant.toLowerCase(),
        label: ant,
        isCorrect: false,
        whyWrong: `"${ant}" carries the opposite meaning to "${target.headword}".`,
      });
    }

    // Add curated confusable distractors (register/semantic traps)
    for (const cd of target.confusable_distractors) {
      if (distractors.length >= 3) break;
      const lw = cd.word.toLowerCase();
      if (seen.has(lw)) continue;
      seen.add(lw);
      distractors.push({
        id: `conf_${lw}`,
        wordId: lw,
        label: cd.word,
        isCorrect: false,
        whyWrong: cd.why_wrong,
      });
    }

    if (distractors.length < 3) {
      for (const cand of this.rankCandidates(target, card, false)) {
        if (distractors.length >= 3) break;
        const lw = cand.headword.toLowerCase();
        if (seen.has(lw)) continue;
        seen.add(lw);
        distractors.push({
          id: cand.id,
          wordId: cand.id,
          label: cand.headword,
          isCorrect: false,
          whyWrong: `"${cand.headword}" means ${cand.en_definition}`,
        });
      }
    }

    return shuffle([
      {
        id: target.id,
        wordId: target.id,
        label: correctLabel,
        isCorrect: true,
      },
      ...distractors.slice(0, 3),
    ]);
  }
}
