// Canonical TypeScript contracts for Signal-Breaker SG4
// Aligned with sg-sec4-vocab.md Draft 2020-12 schema & integration-blueprint.md

export type ItemType = 'word' | 'phrasal_verb' | 'collocation' | 'discourse_marker';
export type PriorityTier = 'Bridge' | 'P0' | 'P1' | 'P2';
export type CefrLevel = 'B1' | 'B2' | 'C1' | 'C2';
export type VocabCategory =
  | 'expository_academic'
  | 'narrative_descriptive'
  | 'tone_attitude'
  | 'summary_paraphrase'
  | 'phrasal_verb'
  | 'collocation'
  | 'confusable_editing'
  | 'uk_convention';

export type PaperTag =
  | 'P1_Editing'
  | 'P1_Situational'
  | 'P1_Continuous'
  | 'P2_Visual'
  | 'P2_Narrative'
  | 'P2_Summary_IYOW'
  | 'P3_Listening'
  | 'P4_Oral';

export type ThemeTag =
  | 'digital_ai'
  | 'environment'
  | 'ageing_health'
  | 'heritage_society'
  | 'education_resilience'
  | 'civic_community'
  | 'narrative_general';

export type PartOfSpeech = 'verb' | 'noun' | 'adj' | 'adv' | 'phrasal_verb' | 'phrase' | 'conj';
export type TrapType =
  | 'morphological'
  | 'phonetic'
  | 'semantic_near'
  | 'collocation_mismatch'
  | 'register_mismatch'
  | 'antonym';
export type RegisterType =
  | 'formal_academic'
  | 'neutral_standard'
  | 'literary_descriptive'
  | 'semi_formal_spoken';

export interface OlevelCloze {
  sentence: string;
  answer: string;
  accepted_forms: string[];
  hint_rationale: string;
}

export interface ConfusableDistractor {
  word: string;
  trap_type: TrapType;
  why_wrong: string;
}

export interface SynonymRegisterNotes {
  synonyms: string[];
  antonyms?: string[];
  register: RegisterType;
  paraphrase_bridge?: string;
  usage_note: string;
}

export interface VocabAudioMeta {
  uk_asset: string | null;
  tts_fallback_lang: 'en-GB';
}

export interface VocabItem {
  id: string;
  headword: string;
  item_type: ItemType;
  tier: PriorityTier;
  cefr: CefrLevel;
  category: VocabCategory;
  paper_tags: PaperTag[];
  themes?: ThemeTag[];
  uk_ipa: string;
  pos: PartOfSpeech;
  word_family?: string[];
  en_definition: string;
  cn_gloss: string;
  olevel_cloze: OlevelCloze;
  collocations: string[];
  confusable_distractors: ConfusableDistractor[];
  synonym_register_notes: SynonymRegisterNotes;
  uk_spelling_note?: string | null;
  audio?: VocabAudioMeta;
  license_attribution: string[];
}

export interface DiagnosticItem {
  id: string;
  band: 0 | 1 | 2 | 3 | 4;
  is_pseudoword: boolean;
  headword: string;
  uk_ipa: string;
  pos: string;
  correct_en: string;
  correct_cn: string;
  distractors_en: string[];
  distractors_cn: string[];
}

export interface DiagnosticDataset {
  version: number;
  items: DiagnosticItem[];
}

export interface PackManifestEntry {
  id: string;
  tier: PriorityTier;
  file: string;
  count: number;
}

export interface DataManifest {
  version: number;
  schema: string;
  license: string;
  packs: PackManifestEntry[];
  diagnostic: string;
  distractorIndex: string;
  ukUsVariants: string;
  audioManifest: string;
}

export interface DistractorIndex {
  version: number;
  byPos: Record<string, string[]>;
  byCategory: Record<string, string[]>;
  byTier: Record<string, string[]>;
}

export interface UkUsVariantsData {
  version: number;
  usToUk: Record<string, string>;
}

export interface AudioClipRef {
  sprite: string;
  start: number;
  dur: number;
}

export interface AudioManifest {
  version: number;
  sprites: Record<string, string>;
  clips: Record<string, AudioClipRef>;
}

// ---------- Persistent Learner State & FSRS-5 ----------

export type MasteryStage = 1 | 2 | 3;
export type FsrsRatingNum = 1 | 2 | 3 | 4; // 1=Again, 2=Hard, 3=Good, 4=Easy
export type CardLifecycleStatus =
  | 'new'
  | 'learning'
  | 'review'
  | 'exam_locked'
  | 'assumed_known'
  | 'skip_pending_verify';

export interface SerializedFsrsCard {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: 0 | 1 | 2 | 3;
  last_review?: string;
}

export interface LearnerCard {
  wordId: string;
  stage: MasteryStage;
  stageStreak: number;
  stage2FormatsCleared: string[];
  status: CardLifecycleStatus;
  fsrs: SerializedFsrsCard;
  avgRtMs: number;
  reviewCount: number;
  isLeech: boolean;
  confusedWith: Record<string, number>;
  firstSeenDate?: string;
  lastReviewedAt?: string;
  lastStage1GoodAt?: string;
}

export type SprintTrack = 'A' | 'B' | 'C';
export type SprintMode = '14d' | '30d';

export interface BandDiagnosticSummary {
  correct: number;
  total: number;
  accuracy: number;
  avgRtMs: number;
  skipped: boolean;
}

export interface DiagnosticResponse {
  itemId: string;
  band: 0 | 1 | 2 | 3 | 4;
  isPseudoword: boolean;
  /** True when user picked the exact meaning, or picked "Not a real word / Don't know" on a pseudoword. */
  correct: boolean;
  /** True when user claimed to know a pseudoword (picked a fake definition instead of "Not a real word"). */
  bluffedPseudoword: boolean;
  rtMs: number;
}

export interface DiagnosticResult {
  completedAt: string;
  track: SprintTrack;
  bandScores: Record<1 | 2 | 3 | 4, BandDiagnosticSummary>;
  pseudowordBluffs: number;
  pseudowordTotal: number;
  assumedKnownBands: (1 | 2 | 3 | 4)[];
  estimatedCefr: 'B1' | 'B2' | 'C1';
  summaryText: string;
}

export interface LearnerProfile {
  schemaVersion: 1;
  createdAt: string;
  updatedAt: string;
  sprintMode: SprintMode;
  sprintStartDate: string;
  examDate?: string;
  track: SprintTrack;
  includeBridge: boolean;
  dailyNewTarget: number;
  muted: boolean;
  showCnGlossInStage2: boolean;
  diagnostic?: DiagnosticResult;
  totalRunsCompleted: number;
  totalRetrievals: number;
  currentStreakDays: number;
  lastActiveDate?: string;
  dailyNewIntroduced: Record<string, string[]>;
}

export type UserProfile = LearnerProfile;

export interface SessionLog {
  id: string;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  retrievals: number;
  correct: number;
  arpm: number;
  score: number;
  maxCombo: number;
  bossCleared: boolean;
  wordsMastered: number;
  leechesTriggered: number;
}

export interface PersistedState {
  version: 1;
  exportedAt: string;
  profile: LearnerProfile;
  cards: Record<string, LearnerCard>;
  sessions: SessionLog[];
}

export type StorageBackendKind = 'portable-file' | 'indexeddb' | 'localstorage' | 'memory';
export type AudioModeKind = 'mp3-sprites' | 'web-speech';

export interface ImportMergeSummary {
  cardsMerged: number;
  cardsAdded: number;
  sessionsAdded: number;
}

// ---------- Game Loop, Prompts, Relics, Quarantine, HUD ----------

export type WaveKind =
  | 'signal_sweep'
  | 'context_shield'
  | 'relic_draft'
  | 'mixed_overdrive'
  | 'boss_redemption'
  | 'boss_strike'
  | 'run_complete';

export type PromptFormat =
  | '1A_recog'
  | '1B_audio'
  | '2A_cloze'
  | '2B_iyow'
  | '2C_collocation'
  | '3A_typing'
  | '3B_nuance'
  | '3C_summary';

export interface PromptChoice {
  id: string;
  label: string;
  subLabel?: string;
  isCorrect: boolean;
  wordId?: string;
  whyWrong?: string;
}

export interface GamePrompt {
  uid: string;
  wordId: string;
  item: VocabItem;
  stage: MasteryStage;
  format: PromptFormat;
  wave: WaveKind;
  isQuarantineRetry: boolean;
  quarantineStep?: 1 | 2 | 3;
  isSkipVerification?: boolean;
  isProbe?: boolean;
  timeBudgetMs: number;
  badgeText: string;
  instruction: string;
  stemPrimary: string;
  stemSecondary?: string;
  audioOnly?: boolean;
  inputMode: 'choice' | 'production';
  choices?: PromptChoice[];
  expectedAnswer?: string;
  acceptedForms?: string[];
  prefixMask?: string;
  letterTiles?: string[];
  cnCue?: string;
  rootHint?: string;
}

export interface QuarantineEntry {
  wordId: string;
  headword: string;
  missesInRun: number;
  stageAtMiss: MasteryStage;
  step: 1 | 2 | 3; // 1=+30s, 2=+2m, 3=Boss Redemption
  dueAfterPromptCount: number;
  dueAtMs: number;
  leechShown: boolean;
}

export interface QuarantineHudItem {
  wordId: string;
  headword: string;
  step: 1 | 2 | 3;
  readyInSec: number;
  isDue: boolean;
}

export type RelicId = 'root_lens' | 'chrono_buffer' | 'combo_aegis' | 'listening_surge';

export interface RelicDef {
  id: RelicId;
  name: string;
  tag: string;
  description: string;
  charges: number;
}

export interface ActiveRelicState {
  id: RelicId;
  name: string;
  tag: string;
  remainingCharges: number;
}

export interface SoftUsSpellingWarning {
  entered: string;
  expectedUk: string;
  note: string;
}

export interface AnswerEvaluation {
  correct: boolean;
  softUsSpellingWarning?: SoftUsSpellingWarning;
  rating: FsrsRatingNum;
  rtMs: number;
  pointsDelta: number;
  combo: number;
  isCrit: boolean;
  velocityFastTracked: boolean;
  aegisAbsorbed: boolean;
  enteredQuarantine: boolean;
  quarantinePurged: boolean;
  triggerLeechCard: boolean;
  leechItem?: VocabItem;
  correctDisplay: string;
  explanation: string;
  ukAudioWordId: string;
  stagePromotedTo?: MasteryStage;
  examLockedNow?: boolean;
  bossDamage: number;
}

export interface RunSummary {
  durationMs: number;
  retrievals: number;
  correct: number;
  accuracy: number;
  arpm: number;
  score: number;
  maxCombo: number;
  bossCleared: boolean;
  quarantinedCleared: number;
  fastTrackedCount: number;
  stagePromotions: number;
  examLockedCount: number;
  leechesCount: number;
  missedWordIds: string[];
}

export interface HudSnapshot {
  mode: 'dashboard' | 'diagnostic' | 'run';
  wave: WaveKind;
  waveNumber: number;
  waveLabel: string;
  wavePromptIndex: number;
  wavePromptTotal: number;
  totalRetrievals: number;
  correctCount: number;
  score: number;
  combo: number;
  maxCombo: number;
  overclockPct: number;
  bossHp: number;
  bossMaxHp: number;
  quarantine: QuarantineHudItem[];
  activeRelic: ActiveRelicState | null;
  muted: boolean;
  showCnGlossInStage2: boolean;
  audioMode: AudioModeKind;
  mappedClipCount: number;
  isSandboxed: boolean;
  storageBackend: StorageBackendKind;
  elapsedMs: number;
}

export interface TierBreakdownStats {
  total: number;
  locked: number;
  active: number;
  unseen: number;
}

export interface DashboardMetrics {
  totalBankItems: number;
  activePoolTotal: number;
  includeBridge: boolean;
  showCnGlossInStage2: boolean;
  tierBreakdown: Record<PriorityTier, TierBreakdownStats>;
  examLockedCount: number;
  stage3Count: number;
  stage2Count: number;
  stage1Count: number;
  assumedKnownCount: number;
  newRemainingCount: number;
  dueNowCount: number;
  leechCount: number;
  todayNewIntroduced: number;
  todayNewCap: number;
  todayReviewsCompleted: number;
  avgArpm: number;
  sprintDay: number;
  sprintTotalDays: number;
  daysUntilExam: number;
  storageBackend: StorageBackendKind;
  portableSavePath: string | null;
  lastSavedAt: string | null;
  audioMode: AudioModeKind;
  mappedClipCount: number;
  paperCoverage: Record<'P1' | 'P2' | 'P3' | 'P4', { mastered: number; seen: number; total: number }>;
}

// ---------- OpenGame QA Bridge Contract ----------

export interface OmSelfTestResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface OmGameBridge {
  getState: () => Record<string, unknown>;
  getStats: () => Record<string, unknown>;
  sendAction: (action: { type: string; payload?: unknown }) => Record<string, unknown>;
  runSelfTests: () => { passed: boolean; count: number; results: OmSelfTestResult[] };
}
