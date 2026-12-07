import { analyzeVideoFrameRgba } from "./frameSampling";
import type {
  DetectVideoMatchSegmentsOptions,
  VideoFrameAnalysis,
  VideoFrameSource,
  VideoMatchSegment,
} from "./types";

/** 見せ合いなしで途中開始した試合で、VS演出・先発繰り出し・入場時特性を取りこぼさない遡り秒数 */
const PRE_BATTLE_LEAD_MARGIN_SEC = 30;
/** リザルト／レート画面の最終検出から試合終了とみなす無信号秒数 */
const POST_RESULT_IDLE_SEC = 10;
/** リザルト画面を経由せずロビー等へ戻った場合に試合終了とみなす非バトル継続秒数 */
const MAX_NON_BATTLE_GAP_SEC = 90;
/** バトル未突入のまま見せ合いが途切れた際、マッチングやり直しとみなす空白秒数 */
const ABORTED_PREVIEW_GAP_SEC = 45;
/** リザルト未検出のままバトル中から次試合の見せ合いへ切り替えるために必要な連続 TeamPreview 秒数 */
const MIN_SUSTAINED_PREVIEW_SPLIT_SEC = 8;

interface OpenMatchSegment {
  startTimeSec: number;
  lastRelevantSec: number;
  hasTeamPreview: boolean;
  lastTeamPreviewSec: number | null;
  enteredBattle: boolean;
  lastBattleOrPreviewSec: number;
  sawResultScreen: boolean;
  lastResultScreenSec: number | null;
  pendingNextPreviewSec: number | null;
}

const isTeamPreviewFrame = (f: VideoFrameAnalysis): boolean => f.phase === "TeamPreview";

const isResultOutcomeFrame = (f: VideoFrameAnalysis): boolean =>
  f.resultScreenOutcome !== null && f.resultScreenOutcome !== undefined;

const isRatingCardFrame = (f: VideoFrameAnalysis): boolean => Boolean(f.resultRatingBoxVisible);

const isActiveBattleFrame = (f: VideoFrameAnalysis): boolean => {
  if (isTeamPreviewFrame(f) || isResultOutcomeFrame(f) || isRatingCardFrame(f)) return false;
  const visibleHuds = f.hpBars.filter((b) => b.visible).length;
  return (
    f.phase === "CommandSelect" ||
    f.phase === "MoveSelect" ||
    f.commandTimerVisible ||
    f.isMoveTime45 ||
    visibleHuds >= 2
  );
};

/**
 * ピクセル解析済みフレーム列から各試合の `[startTimeSec, endTimeSec]` 区間を抽出する純粋関数。
 */
export function segmentFramesIntoMatches(
  frames: readonly VideoFrameAnalysis[],
  durationSec: number,
  scanStepSec = 2.0,
): readonly VideoMatchSegment[] {
  if (durationSec <= 0 || frames.length === 0) return [];

  const segments: VideoMatchSegment[] = [];
  let lastClosedEndSec = 0;
  let open: OpenMatchSegment | null = null;

  const finalizeOpen = (seg: OpenMatchSegment, maxEndSec: number, isEof = false): void => {
    const isValid = seg.enteredBattle || (seg.hasTeamPreview && seg.sawResultScreen);
    if (!isValid) return;

    const tailMargin = Math.max(2, scanStepSec);
    const desiredEnd =
      isEof && !seg.sawResultScreen && durationSec - seg.lastRelevantSec <= 15
        ? durationSec
        : seg.lastRelevantSec + tailMargin;
    const endTimeSec = Math.max(seg.startTimeSec, Math.min(durationSec, maxEndSec, desiredEnd));
    if (endTimeSec <= seg.startTimeSec) return;

    segments.push({
      matchIndex: segments.length,
      startTimeSec: seg.startTimeSec,
      endTimeSec,
      hasTeamPreview: seg.hasTeamPreview,
    });
    lastClosedEndSec = endTimeSec;
  };

  const openFromPreview = (firstPreviewSec: number, currentSec: number): OpenMatchSegment => ({
    startTimeSec: Math.max(lastClosedEndSec, firstPreviewSec - scanStepSec),
    lastRelevantSec: currentSec,
    hasTeamPreview: true,
    lastTeamPreviewSec: currentSec,
    enteredBattle: false,
    lastBattleOrPreviewSec: currentSec,
    sawResultScreen: false,
    lastResultScreenSec: null,
    pendingNextPreviewSec: null,
  });

  const openFromBattle = (currentSec: number): OpenMatchSegment => ({
    startTimeSec: Math.max(lastClosedEndSec, currentSec - PRE_BATTLE_LEAD_MARGIN_SEC),
    lastRelevantSec: currentSec,
    hasTeamPreview: false,
    lastTeamPreviewSec: null,
    enteredBattle: true,
    lastBattleOrPreviewSec: currentSec,
    sawResultScreen: false,
    lastResultScreenSec: null,
    pendingNextPreviewSec: null,
  });

  for (const frame of frames) {
    const tSec = frame.timestampMs / 1000;

    if (!open) {
      if (isTeamPreviewFrame(frame)) {
        open = openFromPreview(tSec, tSec);
      } else if (isActiveBattleFrame(frame)) {
        open = openFromBattle(tSec);
      }
      continue;
    }

    if (isTeamPreviewFrame(frame)) {
      if (open.sawResultScreen) {
        const boundarySec = Math.max(open.startTimeSec, tSec - 0.5);
        finalizeOpen(open, boundarySec);
        open = openFromPreview(tSec, tSec);
      } else if (open.enteredBattle) {
        // リザルト未通過のバトル中は、死に出し選択画面や演出による 1〜数フレームの誤検出で分割しないよう
        // 連続した TeamPreview が MIN_SUSTAINED_PREVIEW_SPLIT_SEC 以上続いた場合のみ別試合とみなす
        if (open.pendingNextPreviewSec === null) {
          open.pendingNextPreviewSec = tSec;
        } else if (tSec - open.pendingNextPreviewSec >= MIN_SUSTAINED_PREVIEW_SPLIT_SEC) {
          const firstPreviewSec = open.pendingNextPreviewSec;
          const boundarySec = Math.max(open.startTimeSec, firstPreviewSec - 0.5);
          finalizeOpen(open, boundarySec);
          open = {
            ...openFromPreview(firstPreviewSec, tSec),
            startTimeSec: Math.max(lastClosedEndSec, firstPreviewSec),
          };
        }
      } else if (
        open.lastTeamPreviewSec !== null &&
        tSec - open.lastTeamPreviewSec >= ABORTED_PREVIEW_GAP_SEC
      ) {
        // バトル未突入のまま見せ合いが中断され、別マッチングの見せ合いが始まった場合はリセット
        open = openFromPreview(tSec, tSec);
      } else {
        open.hasTeamPreview = true;
        open.lastTeamPreviewSec = tSec;
        open.lastBattleOrPreviewSec = tSec;
        open.lastRelevantSec = tSec;
      }
      continue;
    }

    open.pendingNextPreviewSec = null;

    if (isResultOutcomeFrame(frame)) {
      open.sawResultScreen = true;
      open.lastResultScreenSec = tSec;
      open.lastRelevantSec = tSec;
      continue;
    }

    // レート表示カードは WIN / LOSE リザルト通過後のみ延長シグナルとして扱う
    // （バトル中の青背景演出による誤発火で試合を途中分断しないため）
    if (open.sawResultScreen && isRatingCardFrame(frame)) {
      open.lastResultScreenSec = tSec;
      open.lastRelevantSec = tSec;
      continue;
    }

    if (isActiveBattleFrame(frame)) {
      if (!open.sawResultScreen) {
        open.enteredBattle = true;
        open.lastBattleOrPreviewSec = tSec;
        open.lastRelevantSec = tSec;
        continue;
      }
      // WIN / LOSE 表示から十分経過した後に次試合のバトルへ直接突入した場合のみ分割
      // （WIN → レートカード間の遷移 1 フレーム誤検出で分割しない）
      if (
        open.lastResultScreenSec !== null &&
        tSec - open.lastResultScreenSec >= POST_RESULT_IDLE_SEC
      ) {
        const boundarySec = Math.max(open.startTimeSec, tSec - 0.5);
        finalizeOpen(open, boundarySec);
        open = {
          ...openFromBattle(tSec),
          startTimeSec: Math.max(lastClosedEndSec, tSec - scanStepSec),
        };
      }
      continue;
    }

    if (
      !open.sawResultScreen &&
      (frame.messageBoxVisible || frame.p1AbilityBannerVisible || frame.p2AbilityBannerVisible) &&
      tSec - open.lastBattleOrPreviewSec <= 30
    ) {
      open.lastRelevantSec = tSec;
    }

    if (
      open.sawResultScreen &&
      open.lastResultScreenSec !== null &&
      tSec - open.lastResultScreenSec >= POST_RESULT_IDLE_SEC
    ) {
      finalizeOpen(open, durationSec);
      open = null;
    } else if (
      !open.sawResultScreen &&
      tSec - open.lastBattleOrPreviewSec >= MAX_NON_BATTLE_GAP_SEC
    ) {
      finalizeOpen(open, durationSec);
      open = null;
    }
  }

  if (open) {
    finalizeOpen(open, durationSec, true);
  }

  return segments;
}

/**
 * OCR を一切実行せず、ピクセル特徴量のみで動画全体を高速スキャンして全試合の区間を検出する（Pass 1）。
 */
export async function detectVideoMatchSegments(
  frameSource: VideoFrameSource,
  options: DetectVideoMatchSegmentsOptions = {},
): Promise<readonly VideoMatchSegment[]> {
  const { scanStepSec = 2.0, onProgress, signal } = options;
  const durationSec = frameSource.durationSec;
  if (durationSec <= 0) return [];

  const step = Math.max(0.5, scanStepSec);
  const analyzedFrames: VideoFrameAnalysis[] = [];
  let sampledFrames = 0;

  onProgress?.({
    currentTimeSec: 0,
    durationSec,
    sampledFrames: 0,
    detectedTurns: 0,
    currentPhase: "Unknown",
    stage: "scanning",
  });

  frameSource.prefetchSchedule?.([0, step, step * 2, step * 3], { skipSpeculativeOcr: true });

  for (let tSec = 0; tSec <= durationSec; tSec += step) {
    if (signal?.aborted) {
      throw new Error("Video analysis aborted");
    }

    frameSource.prefetchSchedule?.(
      [tSec + step, tSec + step * 2, tSec + step * 3, tSec + step * 4],
      { skipSpeculativeOcr: true },
    );

    await frameSource.seek(tSec);
    const captured = await frameSource.captureFrame();
    const frame = analyzeVideoFrameRgba(
      captured.rgba,
      captured.width,
      captured.height,
      Math.round(tSec * 1000),
    );
    analyzedFrames.push(frame);
    sampledFrames += 1;

    onProgress?.({
      currentTimeSec: tSec,
      durationSec,
      sampledFrames,
      detectedTurns: 0,
      currentPhase: frame.phase,
      stage: "scanning",
    });
  }

  return segmentFramesIntoMatches(analyzedFrames, durationSec, step);
}
