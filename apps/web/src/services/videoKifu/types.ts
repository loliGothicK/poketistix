import type { TrainedPokemon } from "@/store/team/team";
import type { BattleResult } from "@/store/battle-record/battleRecord";
import type { LocalizedEntityAlias } from "@/services/ocrText";

export type { LocalizedEntityAlias };

/** 『Pokémon Champions』 (1920x1080 基準) の正規化 ROI 矩形 `[0.0, 1.0]` */
export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 実機キャプチャ (`1920x1080`) からキャリブレーションした標準 ROI レイアウト */
export interface ChampionsRoiLayout {
  readonly p1PreviewCards: readonly [
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
  ];
  readonly p2PreviewCards: readonly [
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
    NormalizedRect,
  ];
  readonly battleHuds: readonly [NormalizedRect, NormalizedRect, NormalizedRect, NormalizedRect];
  readonly hpBars: readonly [NormalizedRect, NormalizedRect, NormalizedRect, NormalizedRect];
  readonly p1HpNumbers: readonly [NormalizedRect, NormalizedRect];
  readonly messageBox: NormalizedRect;
  readonly p1AbilityBanner: NormalizedRect;
  readonly p2AbilityBanner: NormalizedRect;
  readonly weatherFieldBadge: NormalizedRect;
  readonly moveMenuSlots: readonly [NormalizedRect, NormalizedRect, NormalizedRect, NormalizedRect];
  readonly targetSelectionPanelP1a: NormalizedRect;
  readonly targetSelectionPanel: NormalizedRect;
  readonly communicatingBox: NormalizedRect;
  readonly commandTimerBox: NormalizedRect;
  /** 試合後リザルトカード内のレート表示領域（マスターボール級・大会リザルト共通） */
  readonly resultRatingBox: NormalizedRect;
}

export type VideoScreenPhase =
  | "TeamPreview"
  | "VsSplash"
  | "CommandSelect"
  | "MoveSelect"
  | "Communicating"
  | "BattleAnimation"
  | "ResultScreen"
  | "Unknown";

export type HpBarColorZone = "Green" | "Yellow" | "Red" | "Empty" | "Hidden";

export interface HpBarMeasurement {
  readonly visible: boolean;
  readonly percent: number;
  readonly colorZone: HpBarColorZone;
  /** HUD 白文字数値の直接認識結果（P1 は実数値 curr、P2 は 1..100%） */
  readonly exactHp?: number | null;
}

export interface VideoFrameAnalysis {
  readonly timestampMs: number;
  readonly phase: VideoScreenPhase;
  readonly hpBars: readonly [
    HpBarMeasurement,
    HpBarMeasurement,
    HpBarMeasurement,
    HpBarMeasurement,
  ];
  readonly activeP1Slot: 0 | 1 | null;
  readonly selectedMoveIndex: 0 | 1 | 2 | 3 | null;
  readonly selectedTargetSlot?: "p2a" | "p2b" | "p1a" | "p1b" | null;
  readonly previewSelectedP1Indices: readonly number[];
  readonly messageBoxVisible: boolean;
  readonly commandTimerVisible: boolean;
  readonly isMoveTime45: boolean;
  readonly p1AbilityBannerVisible: boolean;
  readonly p2AbilityBannerVisible: boolean;
  readonly messageRoiHash: number;
  readonly abilityRoiHash: number;
  readonly targetSelectionRoiHash?: number;
  /** 対戦終了後の左右分割 WIN / LOST リザルト画面の検出結果（言語非依存） */
  readonly resultScreenOutcome?: "WIN" | "LOST" | null;
  /** 試合後のリザルトカード（レート表示領域）が画面に出ているか */
  readonly resultRatingBoxVisible?: boolean;
  readonly resultRatingRoiHash?: number;
}

export interface ChampionsEntityDictionaries {
  readonly species: readonly LocalizedEntityAlias[];
  readonly moves: readonly LocalizedEntityAlias[];
  readonly abilities: readonly LocalizedEntityAlias[];
  readonly items: readonly LocalizedEntityAlias[];
}

export interface VideoReviewEventItem {
  readonly id: string;
  readonly turnNumber: number | null;
  readonly lineText: string;
  readonly timestampMs: number | null;
  readonly needsReview: boolean;
}

export interface VideoAnalysisProgress {
  readonly currentTimeSec: number;
  readonly durationSec: number;
  readonly sampledFrames: number;
  readonly detectedTurns: number;
  readonly currentPhase: VideoScreenPhase;
  readonly stage?: "scanning" | "analyzing";
  readonly matchIndex?: number;
  readonly totalMatches?: number;
}

export interface VideoMatchSegment {
  readonly matchIndex: number;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
  readonly hasTeamPreview: boolean;
}

export interface VideoMatchAnalysisItem {
  readonly segment: VideoMatchSegment;
  readonly summary: VideoKifuAnalysisSummary | null;
  readonly error: string | null;
}

export interface DetectVideoMatchSegmentsOptions {
  /** スキャン間隔（秒）。デフォルトは 2.0 秒 */
  readonly scanStepSec?: number;
  readonly onProgress?: (progress: VideoAnalysisProgress) => void;
  readonly signal?: AbortSignal;
}

export interface VideoKifuAnalysisSummary {
  readonly pbnText: string;
  readonly result: BattleResult;
  readonly detectedRating: number | null;
  readonly p1Selection: readonly number[];
  readonly opponentSlugs: readonly string[];
  readonly opponentLeadSlugs: readonly string[];
  readonly opponentBackSlugs: readonly string[];
  readonly revealedMovesByOpponent: Readonly<Record<string, readonly string[]>>;
  readonly revealedAbilityByOpponent: Readonly<Record<string, string>>;
  readonly revealedItemByOpponent: Readonly<Record<string, string>>;
  readonly reviewEvents: readonly VideoReviewEventItem[];
  readonly turnTimestamps: Readonly<Record<number, number>>;
  readonly totalSampledFrames: number;
  readonly detectedTurnCount: number;
  readonly validationErrors?: readonly string[];
}

export type RoiOcrHint = "species" | "move" | "ability" | "message" | "hp" | "result";

export type DetectedVideoLanguage = "ja" | "en";

export type RoiOcrProvider = (
  croppedCanvas: HTMLCanvasElement,
  hint: RoiOcrHint,
) => Promise<string | null>;

export interface VideoFrameCaptured {
  readonly rgba: Uint8ClampedArray | Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly timestampMs: number;
}

export interface VideoFrameSource {
  readonly durationSec: number;
  /** 事前プリスキャンで自動判定された動画のゲーム言語（未判定・判別不能時は null/undefined） */
  readonly detectedLanguage?: DetectedVideoLanguage | null;
  seek(timeSec: number): Promise<void>;
  captureFrame(): Promise<VideoFrameCaptured>;
  recognizeRoiText(rect: NormalizedRect, hint: RoiOcrHint): Promise<string | null>;
  prefetchSchedule?(
    upcomingTimesSec: readonly number[],
    options?: { readonly skipSpeculativeOcr?: boolean },
  ): void;
  dispose?(): Promise<void> | void;
}

export interface VideoKifuAnalyzerOptions {
  readonly myTeam: readonly TrainedPokemon[];
  readonly dictionaries: ChampionsEntityDictionaries;
  /** レギュレーション識別子（省略時は `@poketistix/data` の最新レギュレーション） */
  readonly regulation?: string;
  /** 動画のゲーム言語を明示指定する場合（未指定時は frameSource.detectedLanguage または日英自動） */
  readonly language?: DetectedVideoLanguage;
  /** サンプリング間隔（秒）。デフォルトは 1.0 秒 */
  readonly sampleStepSec?: number;
  /** 解析開始時刻（秒）。省略時は 0 */
  readonly startTimeSec?: number;
  /** 解析終了時刻（秒）。省略時は動画末尾 */
  readonly endTimeSec?: number;
  /** 連続試合の区間検出スキャン間隔（秒）。デフォルトは 2.0 秒 */
  readonly scanStepSec?: number;
  readonly onProgress?: (progress: VideoAnalysisProgress) => void;
  readonly signal?: AbortSignal;
}

export interface AnalyzeBattleVideoOptions extends VideoKifuAnalyzerOptions {
  readonly file: File;
  readonly ocrProvider?: RoiOcrProvider;
}
