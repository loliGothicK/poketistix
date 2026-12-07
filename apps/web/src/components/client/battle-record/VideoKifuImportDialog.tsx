"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  alpha,
  Badge,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  LinearProgress,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import Close from "@mui/icons-material/Close";
import PlayArrow from "@mui/icons-material/PlayArrow";
import UploadFile from "@mui/icons-material/UploadFile";
import VideoFile from "@mui/icons-material/VideoFile";
import WarningAmberRounded from "@mui/icons-material/WarningAmberRounded";
import { useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import type { TrainedPokemon } from "@/store/team/team";
import type { BattleRecordDraft } from "./formState";
import {
  analysisSummaryToBattleRecordDraft,
  analyzeBattleVideoMatches,
  buildChampionsDictionaries,
  parsePbnToAnalysisSummary,
  type VideoAnalysisProgress,
  type VideoKifuAnalysisSummary,
} from "@/services/videoKifuAnalyzer";
import { flexRowCenter, sectionLabel } from "@/theme/sx";

export interface VideoBatchImportEntry {
  readonly matchIndex: number;
  readonly draft: BattleRecordDraft;
  readonly pbnText: string;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
}

interface VideoKifuImportDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly teamId: string | null;
  readonly teamMembers: readonly TrainedPokemon[];
  readonly regulation?: string;
  readonly onApplyDraft: (draft: BattleRecordDraft, pbnText: string) => void;
  readonly onImportBatch?: (
    entries: readonly VideoBatchImportEntry[],
    onEntrySaved?: (indexInBatch: number) => void,
  ) => Promise<void>;
}

interface EditableMatchState {
  readonly matchIndex: number;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
  readonly pbnText: string;
  readonly detectedRating: number | null;
  readonly error: string | null;
  readonly validationWarnings: readonly string[] | null;
  readonly selectedForImport: boolean;
}

const formatTimestampMs = (ms: number): string => {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};

export function VideoKifuImportDialog({
  open,
  onClose,
  teamId,
  teamMembers,
  regulation,
  onApplyDraft,
  onImportBatch,
}: VideoKifuImportDialogProps) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [batchSaving, setBatchSaving] = useState(false);
  const [progress, setProgress] = useState<VideoAnalysisProgress | null>(null);
  const [matches, setMatches] = useState<readonly EditableMatchState[]>([]);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [manualPbnText, setManualPbnText] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isBusy = analyzing || batchSaving;

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  const dictionaries = useMemo(() => {
    const tEn = i18n.getFixedT("en");
    const tJa = i18n.getFixedT("ja");
    return buildChampionsDictionaries(
      (key) => tEn(key),
      (key) => tJa(key),
    );
  }, [i18n]);

  const parsedSummariesByMatch = useMemo<readonly (VideoKifuAnalysisSummary | null)[]>(() => {
    return matches.map((m) => {
      if (m.pbnText.trim().length === 0) return null;
      const base = parsePbnToAnalysisSummary(m.pbnText);
      return {
        ...base,
        detectedRating: m.detectedRating ?? base.detectedRating,
      };
    });
  }, [matches]);

  const activeMatch = matches[activeMatchIdx] ?? null;
  const activePbnText = activeMatch ? activeMatch.pbnText : manualPbnText;
  const activeValidationWarnings = activeMatch?.validationWarnings ?? null;
  const activeMatchError = activeMatch?.error ?? null;

  const parsedSummary = useMemo<VideoKifuAnalysisSummary | null>(() => {
    if (matches.length > 0) {
      return parsedSummariesByMatch[activeMatchIdx] ?? null;
    }
    if (manualPbnText.trim().length === 0) return null;
    return parsePbnToAnalysisSummary(manualPbnText);
  }, [matches.length, parsedSummariesByMatch, activeMatchIdx, manualPbnText]);

  const selectedBatchEntries = useMemo<readonly VideoBatchImportEntry[]>(() => {
    if (!onImportBatch) return [];
    const entries: VideoBatchImportEntry[] = [];
    matches.forEach((m, idx) => {
      if (!m.selectedForImport) return;
      const summary = parsedSummariesByMatch[idx];
      if (!summary) return;
      const draft = analysisSummaryToBattleRecordDraft(summary, {
        teamId,
        myTeam: teamMembers,
      });
      entries.push({
        matchIndex: m.matchIndex,
        draft,
        pbnText: m.pbnText,
        startTimeSec: m.startTimeSec,
        endTimeSec: m.endTimeSec,
      });
    });
    return entries;
  }, [matches, onImportBatch, parsedSummariesByMatch, teamId, teamMembers]);

  const selectableMatchCount = useMemo(
    () => parsedSummariesByMatch.filter((s) => s !== null).length,
    [parsedSummariesByMatch],
  );

  const allValidSelected =
    selectableMatchCount > 0 && selectedBatchEntries.length === selectableMatchCount;

  const handleSeekTo = (timestampMs: number | null) => {
    if (timestampMs === null || !previewVideoRef.current) return;
    previewVideoRef.current.currentTime = Math.max(0, timestampMs / 1000);
  };

  const handleSelectFile = (file: File | null) => {
    if (!file) return;
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    const nextUrl = URL.createObjectURL(file);
    previewUrlRef.current = nextUrl;
    setVideoPreviewUrl(nextUrl);
    setVideoFile(file);
    setMatches([]);
    setActiveMatchIdx(0);
    setErrorMessage(null);
  };

  const handleStartAnalysis = async () => {
    if (!videoFile || isBusy) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setAnalyzing(true);
    setErrorMessage(null);
    setProgress(null);

    try {
      const items = await analyzeBattleVideoMatches({
        file: videoFile,
        myTeam: teamMembers,
        dictionaries,
        regulation,
        sampleStepSec: 1.0,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });

      if (items.length === 0) {
        setMatches([]);
        setActiveMatchIdx(0);
        setErrorMessage(t("battleRecord.videoImport.noMatchesDetected"));
        return;
      }

      const nextMatches: EditableMatchState[] = items.map((item) => ({
        matchIndex: item.segment.matchIndex,
        startTimeSec: item.segment.startTimeSec,
        endTimeSec: item.segment.endTimeSec,
        pbnText: item.summary?.pbnText ?? "",
        detectedRating: item.summary?.detectedRating ?? null,
        error: item.error,
        validationWarnings: item.summary?.validationErrors ?? null,
        selectedForImport: item.summary !== null,
      }));

      const firstValidIdx = nextMatches.findIndex((m) => m.error === null);
      const initialIdx = firstValidIdx >= 0 ? firstValidIdx : 0;
      setMatches(nextMatches);
      setActiveMatchIdx(initialIdx);
      const initialStart = nextMatches[initialIdx]?.startTimeSec;
      if (initialStart !== undefined) {
        handleSeekTo(initialStart * 1000);
      }
    } catch (err: unknown) {
      if (!controller.signal.aborted) {
        const msg =
          err instanceof Error ? err.message : t("battleRecord.videoImport.analysisFailed");
        setErrorMessage(msg || t("battleRecord.videoImport.analysisFailed"));
      }
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePbnChange = (nextText: string) => {
    if (matches.length === 0) {
      setManualPbnText(nextText);
      return;
    }
    setMatches((prev) =>
      prev.map((m, idx) =>
        idx === activeMatchIdx
          ? {
              ...m,
              pbnText: nextText,
              error: nextText.trim().length > 0 ? null : m.error,
            }
          : m,
      ),
    );
  };

  const handleToggleMatchSelected = (idx: number) => {
    if (isBusy) return;
    setMatches((prev) =>
      prev.map((m, i) => (i === idx ? { ...m, selectedForImport: !m.selectedForImport } : m)),
    );
  };

  const handleToggleAllMatches = () => {
    if (isBusy) return;
    const nextVal = !allValidSelected;
    setMatches((prev) =>
      prev.map((m, idx) =>
        parsedSummariesByMatch[idx] !== null ? { ...m, selectedForImport: nextVal } : m,
      ),
    );
  };

  const handleSelectActiveMatch = (idx: number) => {
    setActiveMatchIdx(idx);
    const target = matches[idx];
    if (target) {
      handleSeekTo(target.startTimeSec * 1000);
    }
  };

  const handleApplyToForm = () => {
    if (!parsedSummary) return;
    const draft = analysisSummaryToBattleRecordDraft(parsedSummary, {
      teamId,
      myTeam: teamMembers,
    });
    onApplyDraft(draft, activePbnText);
  };

  const handleBatchSave = async () => {
    if (!onImportBatch || selectedBatchEntries.length === 0 || isBusy) return;
    const batchSnapshot = [...selectedBatchEntries];
    setBatchSaving(true);
    setErrorMessage(null);
    try {
      await onImportBatch(batchSnapshot, (savedIdx) => {
        const savedMatchIndex = batchSnapshot[savedIdx]?.matchIndex;
        if (savedMatchIndex === undefined) return;
        setMatches((prev) =>
          prev.map((m) =>
            m.matchIndex === savedMatchIndex ? { ...m, selectedForImport: false } : m,
          ),
        );
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t("battleRecord.saveFailed");
      setErrorMessage(msg || t("battleRecord.saveFailed"));
    } finally {
      setBatchSaving(false);
    }
  };

  const progressPct =
    progress && progress.durationSec > 0
      ? Math.min(100, Math.round((progress.currentTimeSec / progress.durationSec) * 100))
      : 0;

  const progressText = (() => {
    if (!progress || progress.durationSec <= 0) {
      return t("battleRecord.videoImport.initializing");
    }
    if (progress.stage === "scanning") {
      return t("battleRecord.videoImport.scanningSegments", {
        current: Math.round(progress.currentTimeSec),
        total: Math.round(progress.durationSec),
      });
    }
    if (progress.stage === "analyzing" && (progress.totalMatches ?? 0) > 1) {
      return t("battleRecord.videoImport.analyzingMatch", {
        match: (progress.matchIndex ?? 0) + 1,
        totalMatches: progress.totalMatches,
        current: Math.round(progress.currentTimeSec),
        total: Math.round(progress.durationSec),
        turns: progress.detectedTurns,
      });
    }
    return t("battleRecord.videoImport.analyzing", {
      current: Math.round(progress.currentTimeSec),
      total: Math.round(progress.durationSec),
      turns: progress.detectedTurns,
    });
  })();

  const isMultiMatchMode = matches.length > 1;

  return (
    <Dialog
      open={open}
      onClose={isBusy ? undefined : onClose}
      maxWidth="md"
      fullWidth
      scroll="paper"
    >
      <DialogTitle sx={{ px: 3, py: 2 }}>
        <Stack direction="row" sx={{ ...flexRowCenter, justifyContent: "space-between" }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
            <VideoFile color="primary" />
            <Typography variant="h6" sx={{ fontWeight: 800 }}>
              {t("battleRecord.videoImport.title")}
            </Typography>
            <Badge
              badgeContent={t("common.preview")}
              color="primary"
              sx={{
                "& .MuiBadge-badge": {
                  position: "static",
                  transform: "none",
                  padding: "0 6px",
                  height: 20,
                },
              }}
            />
          </Stack>
          <IconButton
            size="small"
            onClick={onClose}
            disabled={isBusy}
            aria-label={t("common.close")}
          >
            <Close />
          </IconButton>
        </Stack>
      </DialogTitle>
      <Divider />

      <DialogContent sx={{ py: 2.5 }}>
        <Stack spacing={2.5}>
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/webm,video/quicktime,video/*"
            hidden
            onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
          />

          {/* 動画選択 / プレビュー領域 */}
          {!videoFile ? (
            <Box
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleSelectFile(e.dataTransfer.files?.[0] ?? null);
              }}
              sx={{
                border: "2px dashed",
                borderColor: alpha(theme.palette.primary.main, 0.4),
                borderRadius: 2,
                p: 4,
                textAlign: "center",
                cursor: "pointer",
                bgcolor: alpha(theme.palette.primary.main, 0.04),
                "&:hover": {
                  borderColor: theme.palette.primary.main,
                  bgcolor: alpha(theme.palette.primary.main, 0.08),
                },
              }}
            >
              <UploadFile sx={{ fontSize: 40, color: "primary.main", mb: 1 }} />
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {t("battleRecord.videoImport.dropPrompt")}
              </Typography>
              <Button variant="outlined" size="small">
                {t("battleRecord.videoImport.selectFile")}
              </Button>
            </Box>
          ) : (
            <Stack spacing={1.5}>
              <Stack
                direction={{ xs: "column", sm: "row" }}
                spacing={1.5}
                sx={{
                  alignItems: { xs: "stretch", sm: "center" },
                  justifyContent: "space-between",
                }}
              >
                <Typography variant="body2" sx={{ fontWeight: 700, wordBreak: "break-all" }}>
                  {videoFile.name} ({(videoFile.size / (1024 * 1024)).toFixed(1)} MB)
                </Typography>
                <Stack direction="row" spacing={1}>
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={isBusy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {t("battleRecord.videoImport.changeFile")}
                  </Button>
                  <Button
                    size="small"
                    variant="contained"
                    disabled={isBusy}
                    startIcon={<PlayArrow />}
                    onClick={() => void handleStartAnalysis()}
                  >
                    {t("battleRecord.videoImport.startAnalysis")}
                  </Button>
                </Stack>
              </Stack>

              {videoPreviewUrl && (
                <Box
                  sx={{
                    width: "100%",
                    maxHeight: 280,
                    bgcolor: "#000",
                    borderRadius: 1.5,
                    overflow: "hidden",
                    display: "flex",
                    justifyContent: "center",
                  }}
                >
                  <video
                    ref={previewVideoRef}
                    src={videoPreviewUrl}
                    controls
                    muted
                    playsInline
                    style={{ width: "100%", maxHeight: 280, objectFit: "contain" }}
                  />
                </Box>
              )}

              {/* 連続録画時の検出試合セレクタ */}
              {isMultiMatchMode && (
                <Box sx={{ mt: 0.5 }}>
                  <Stack
                    direction="row"
                    spacing={1}
                    sx={{ alignItems: "center", justifyContent: "space-between", mb: 0.75 }}
                  >
                    <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
                      {t("battleRecord.videoImport.detectedMatchesTitle", {
                        matchCount: matches.length,
                      })}
                    </Typography>
                    {onImportBatch && selectableMatchCount > 0 && (
                      <Button
                        size="small"
                        variant="text"
                        disabled={isBusy}
                        onClick={handleToggleAllMatches}
                        sx={{ py: 0, minHeight: 24, fontSize: "0.75rem" }}
                      >
                        {allValidSelected
                          ? t("battleRecord.videoImport.deselectAll")
                          : t("battleRecord.videoImport.selectAll")}
                      </Button>
                    )}
                  </Stack>

                  <Stack
                    direction="row"
                    spacing={1}
                    sx={{ flexWrap: "wrap", gap: 1, maxHeight: 160, overflowY: "auto", pr: 0.5 }}
                  >
                    {matches.map((m, idx) => {
                      const summary = parsedSummariesByMatch[idx];
                      const isSelectedActive = idx === activeMatchIdx;
                      const hasNeedsReview =
                        Boolean(m.validationWarnings?.length) ||
                        Boolean(summary?.reviewEvents.some((ev) => ev.needsReview));
                      const resultChipColor =
                        summary?.result === "win"
                          ? "success"
                          : summary?.result === "loss"
                            ? "error"
                            : "default";

                      return (
                        <Box
                          key={m.matchIndex}
                          onClick={() => handleSelectActiveMatch(idx)}
                          role="button"
                          aria-pressed={isSelectedActive}
                          sx={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 0.75,
                            px: 1.25,
                            py: 0.75,
                            borderRadius: 1.5,
                            border: "2px solid",
                            borderColor: isSelectedActive
                              ? theme.palette.primary.main
                              : theme.palette.divider,
                            bgcolor: isSelectedActive
                              ? alpha(theme.palette.primary.main, 0.08)
                              : "background.paper",
                            cursor: "pointer",
                            transition: "border-color 0.15s, background-color 0.15s",
                            "&:hover": {
                              borderColor: theme.palette.primary.main,
                            },
                          }}
                        >
                          {onImportBatch && (
                            <Checkbox
                              size="small"
                              checked={m.selectedForImport && summary !== null}
                              disabled={isBusy || summary === null}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => handleToggleMatchSelected(idx)}
                              sx={{ p: 0.25 }}
                            />
                          )}
                          <Box>
                            <Typography
                              variant="caption"
                              sx={{ fontWeight: 800, display: "block", lineHeight: 1.2 }}
                            >
                              {t("battleRecord.videoImport.matchNumber", { number: idx + 1 })}
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{ fontSize: "0.68rem", display: "block", lineHeight: 1.2 }}
                            >
                              {formatTimestampMs(m.startTimeSec * 1000)} -{" "}
                              {formatTimestampMs(m.endTimeSec * 1000)}
                            </Typography>
                          </Box>

                          {summary ? (
                            <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
                              <Chip
                                size="small"
                                color={resultChipColor}
                                label={t(`battleRecord.result.${summary.result}`).toUpperCase()}
                                sx={{ height: 20, fontSize: "0.68rem", fontWeight: 800 }}
                              />
                              {summary.detectedRating !== null && (
                                <Chip
                                  size="small"
                                  variant="outlined"
                                  label={`R${summary.detectedRating}`}
                                  sx={{ height: 20, fontSize: "0.68rem", fontWeight: 700 }}
                                />
                              )}
                              {hasNeedsReview && (
                                <WarningAmberRounded color="warning" sx={{ fontSize: 16 }} />
                              )}
                            </Stack>
                          ) : (
                            <Chip
                              size="small"
                              color="error"
                              variant="outlined"
                              label={t("battleRecord.videoImport.matchFailedBadge")}
                              sx={{ height: 20, fontSize: "0.68rem", fontWeight: 700 }}
                            />
                          )}
                        </Box>
                      );
                    })}
                  </Stack>
                </Box>
              )}

              {/* ターン別ジャンプナビゲーション */}
              {parsedSummary && Object.keys(parsedSummary.turnTimestamps).length > 0 && (
                <Box sx={{ mt: 0.5 }}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: "block", mb: 0.75, fontWeight: 700 }}
                  >
                    {t("battleRecord.videoImport.jumpToTurn")}
                  </Typography>
                  <Stack direction="row" spacing={0.75} sx={{ flexWrap: "wrap", gap: 0.75 }}>
                    {Object.entries(parsedSummary.turnTimestamps).map(([tNumStr, tMs]) => {
                      const tNum = Number.parseInt(tNumStr, 10);
                      const label =
                        tNum === 0
                          ? `Lead (${formatTimestampMs(tMs)})`
                          : `T${tNum} (${formatTimestampMs(tMs)})`;
                      return (
                        <Chip
                          key={tNum}
                          size="small"
                          label={label}
                          onClick={() => handleSeekTo(tMs)}
                          icon={<PlayArrow sx={{ fontSize: "14px !important" }} />}
                          clickable
                          variant="outlined"
                          color="primary"
                          sx={{ fontWeight: 700 }}
                        />
                      );
                    })}
                  </Stack>
                </Box>
              )}
            </Stack>
          )}

          {analyzing && (
            <Box>
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", mb: 0.5 }}
              >
                {progressText}
              </Typography>
              <LinearProgress
                variant={progress && progress.durationSec > 0 ? "determinate" : "indeterminate"}
                value={progressPct}
              />
            </Box>
          )}

          {errorMessage && <Alert severity="error">{errorMessage}</Alert>}

          {activeMatchError && <Alert severity="error">{activeMatchError}</Alert>}

          {activeValidationWarnings && activeValidationWarnings.length > 0 && (
            <Alert severity="warning">
              <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>
                {t("battleRecord.videoImport.validationWarningTitle")}
              </Typography>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {activeValidationWarnings.map((w, idx) => (
                  <li key={idx}>
                    <Typography variant="caption">{w}</Typography>
                  </li>
                ))}
              </ul>
            </Alert>
          )}

          {/* PBN エディタ & タイムスタンプ付きレビューリスト */}
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "1.2fr 1fr" },
              gap: 2,
              alignItems: "start",
            }}
          >
            <Box>
              <Typography variant="overline" sx={{ ...sectionLabel, display: "block", mb: 0.75 }}>
                {t("battleRecord.videoImport.pbnLabel")}
              </Typography>
              <TextField
                value={activePbnText}
                onChange={(e) => handlePbnChange(e.target.value)}
                multiline
                minRows={10}
                maxRows={16}
                fullWidth
                slotProps={{
                  htmlInput: {
                    style: {
                      fontFamily: "monospace",
                      fontSize: "0.78rem",
                      lineHeight: 1.45,
                    },
                  },
                }}
              />
            </Box>

            <Box>
              <Typography variant="overline" sx={{ ...sectionLabel, display: "block", mb: 0.75 }}>
                {t("battleRecord.videoImport.reviewListTitle")}
              </Typography>
              {!parsedSummary || parsedSummary.reviewEvents.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  {t("battleRecord.videoImport.reviewEmpty")}
                </Typography>
              ) : (
                <Stack
                  spacing={0.75}
                  sx={{
                    maxHeight: 340,
                    overflowY: "auto",
                    pr: 0.5,
                  }}
                >
                  {parsedSummary.reviewEvents.map((ev) => (
                    <Box
                      key={ev.id}
                      onClick={() => handleSeekTo(ev.timestampMs)}
                      sx={{
                        p: 1,
                        borderRadius: 1.5,
                        border: "1px solid",
                        borderColor: ev.needsReview
                          ? alpha(theme.palette.warning.main, 0.6)
                          : theme.palette.divider,
                        bgcolor: ev.needsReview
                          ? alpha(theme.palette.warning.main, 0.08)
                          : "background.paper",
                        cursor: ev.timestampMs !== null ? "pointer" : "default",
                      }}
                    >
                      <Stack
                        direction="row"
                        spacing={1}
                        sx={{ alignItems: "center", justifyContent: "space-between", mb: 0.25 }}
                      >
                        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                          {ev.timestampMs !== null && (
                            <Tooltip title={t("battleRecord.videoImport.jumpToTime")}>
                              <Chip
                                size="small"
                                label={formatTimestampMs(ev.timestampMs)}
                                sx={{ height: 20, fontSize: "0.7rem", fontWeight: 700 }}
                              />
                            </Tooltip>
                          )}
                        </Stack>
                        {ev.needsReview && (
                          <Chip
                            size="small"
                            color="warning"
                            icon={<WarningAmberRounded />}
                            label={t("battleRecord.videoImport.needsReviewBadge")}
                            sx={{ height: 20, fontSize: "0.68rem", fontWeight: 700 }}
                          />
                        )}
                      </Stack>
                      <Typography
                        variant="caption"
                        sx={{ fontFamily: "monospace", display: "block", wordBreak: "break-all" }}
                      >
                        {ev.lineText}
                      </Typography>
                    </Box>
                  ))}
                </Stack>
              )}
            </Box>
          </Box>
        </Stack>
      </DialogContent>
      <Divider />
      <DialogActions sx={{ px: 3, py: 1.5 }}>
        <Button onClick={onClose} disabled={isBusy}>
          {t("common.cancel")}
        </Button>
        {isMultiMatchMode && onImportBatch ? (
          <>
            <Button
              variant="outlined"
              disabled={isBusy || !parsedSummary}
              onClick={handleApplyToForm}
            >
              {t("battleRecord.videoImport.applyCurrentToForm")}
            </Button>
            <Button
              variant="contained"
              disabled={isBusy || selectedBatchEntries.length === 0}
              onClick={() => void handleBatchSave()}
            >
              {batchSaving ? (
                <>
                  <CircularProgress size={16} color="inherit" sx={{ mr: 1 }} />
                  {t("battleRecord.videoImport.savingBatch")}
                </>
              ) : (
                t("battleRecord.videoImport.saveBatch", {
                  matchCount: selectedBatchEntries.length,
                })
              )}
            </Button>
          </>
        ) : (
          <Button
            variant="contained"
            disabled={isBusy || !parsedSummary}
            onClick={handleApplyToForm}
          >
            {t("battleRecord.videoImport.applyToForm")}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
