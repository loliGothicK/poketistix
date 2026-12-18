"use client";

import {
  Box,
  Chip,
  Collapse,
  IconButton,
  LinearProgress,
  Paper,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { useColorScheme, useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useState } from "react";
import { SurfaceCard } from "@/components/common/SurfaceCard";
import { moveByIdentifier } from "@/data/moves";
import { analyzeMultiHitKO, getMoveMechanics, type StatKey } from "@/lib/damage";
import { flexRowCenter } from "@/theme/sx";
import type { DamageCalcResult } from "./useDamageCalcPage";

type EvSet = { hp: number; atk: number; def: number; spa: number; spd: number; spe: number };

type CalcSummary = {
  readonly attackerName: string | null;
  readonly defenderName: string | null;
  readonly moveName: string | null;
  readonly attackerEvs: EvSet;
  readonly defenderEvs: EvSet;
  readonly weather: string | null;
  readonly terrain: string | null;
  readonly fairyAura: boolean;
  readonly wonderRoom: boolean;
  readonly isDoubles: boolean;
  readonly isCrit: boolean;
  readonly screens: { reflect: boolean; lightScreen: boolean; auroraVeil: boolean };
  readonly attackerItem: string | null;
  readonly defenderItem?: string | null;
  readonly attackerConditions: Readonly<Record<string, boolean>>;
  readonly defenderConditions: Readonly<Record<string, boolean>>;
};

type ResultPanelProps = {
  readonly result: DamageCalcResult;
  readonly isCrit: boolean;
  readonly critDisabled?: boolean;
  readonly onCritChange: (v: boolean) => void;
  readonly summary?: CalcSummary;
};

export function ResultPanel({
  result,
  isCrit,
  critDisabled,
  onCritChange,
  summary,
}: ResultPanelProps) {
  const { t } = useTranslation();
  const { output, analysis, isLoading, isError, missingReason } = result;

  // All hooks before any early return
  const { hitCount, hitCountAlreadyMerged } = result;
  const isMultiHit = hitCount !== undefined && hitCount.max > 1;
  const hitMin = hitCount?.min ?? 1;
  const hitMax = hitCount?.max ?? 1;
  const [userSelectedHits, setUserSelectedHits] = useState<number | null>(null);
  const [prevHitMax, setPrevHitMax] = useState(hitMax);
  const [showRolls, setShowRolls] = useState(false);

  if (prevHitMax !== hitMax) {
    setPrevHitMax(hitMax);
    setUserSelectedHits(null);
  }

  const selectedHits = userSelectedHits ?? hitMax;
  const setSelectedHits = setUserSelectedHits;

  const critToggle = (
    <CritToggle
      isCrit={isCrit}
      disabled={critDisabled}
      onChange={onCritChange}
      label={t("damageCalc.isCrit")}
    />
  );

  if (isLoading) {
    return (
      <SurfaceCard raised elevation={2} sx={{ px: { xs: 2, md: 3 }, py: 2 }}>
        <LinearProgress />
      </SurfaceCard>
    );
  }

  if (isError) {
    return (
      <SurfaceCard raised elevation={2} sx={{ px: { xs: 2, md: 3 }, py: 1.5 }}>
        <Stack direction="row" sx={{ justifyContent: "space-between", ...flexRowCenter }}>
          <Typography color="error" variant="body2">
            {t("damageCalc.calcError")}
          </Typography>
          {critToggle}
        </Stack>
      </SurfaceCard>
    );
  }

  if (!output) {
    const hint =
      missingReason === "attacker"
        ? t("damageCalc.hintSelectAttacker")
        : missingReason === "move"
          ? t("damageCalc.hintSelectMove")
          : missingReason === "defender"
            ? t("damageCalc.hintSelectDefender")
            : t("damageCalc.noResult");

    return (
      <SurfaceCard raised elevation={2} sx={{ px: { xs: 2, md: 3 }, py: 1.5 }}>
        <Stack direction="row" sx={{ justifyContent: "space-between", ...flexRowCenter }}>
          <Typography color="text.secondary" variant="body2">
            {hint}
          </Typography>
          {critToggle}
        </Stack>
      </SurfaceCard>
    );
  }

  const hasAnalysis = analysis !== undefined;

  const effectiveHits = hitCountAlreadyMerged ? hitMax : selectedHits;
  const displayHits = hitCountAlreadyMerged ? hitMin : effectiveHits;
  const defHp =
    result.defenderMaxHp ??
    (hasAnalysis && analysis.minPercent > 0
      ? Math.round((output.min / analysis.minPercent) * 100)
      : undefined);

  const koAnalysis =
    hasAnalysis && defHp !== undefined
      ? analyzeMultiHitKO({
          output,
          maxHp: defHp,
          hits: effectiveHits,
          hitCountAlreadyMerged,
          sitrus: result.sitrusBerry,
        })
      : null;

  const totalMin = koAnalysis
    ? koAnalysis.totalMin
    : hitCountAlreadyMerged
      ? output.min
      : output.min * effectiveHits;
  const totalMax = koAnalysis
    ? koAnalysis.totalMax
    : hitCountAlreadyMerged
      ? output.max
      : output.max * effectiveHits;
  const totalMinPercent = koAnalysis?.totalMinPercent;
  const totalMaxPercent = koAnalysis?.totalMaxPercent;

  const koLabel = koAnalysis
    ? getKOLabel(koAnalysis.minActionsToKO, koAnalysis.maxActionsToKO, koAnalysis.ohkoChance, t)
    : null;

  const koColor = (() => {
    if (!koAnalysis || !koLabel) return "default" as const;
    return koAnalysis.minActionsToKO === 1
      ? ("error" as const)
      : koAnalysis.minActionsToKO === 2
        ? ("warning" as const)
        : ("default" as const);
  })();

  const barMin = koAnalysis
    ? koAnalysis.effectiveMinPercent
    : hasAnalysis
      ? analysis.minPercent
      : 0;
  const barMax = koAnalysis
    ? koAnalysis.effectiveMaxPercent
    : hasAnalysis
      ? analysis.maxPercent
      : 0;

  const percentText =
    hasAnalysis && !isMultiHit
      ? t("damageCalc.percentRange", {
          minPercent: analysis.minPercent,
          maxPercent: analysis.maxPercent,
        })
      : hasAnalysis && isMultiHit && totalMinPercent !== undefined && totalMaxPercent !== undefined
        ? t("damageCalc.percentRange", {
            minPercent: totalMinPercent,
            maxPercent: totalMaxPercent,
          })
        : null;

  return (
    <SurfaceCard raised elevation={2} sx={{ px: { xs: 2, md: 3 }, py: { xs: 2, md: 2.5 } }}>
      <Stack spacing={2}>
        {/* Header: Matchup Summary (or Result title) + Crit toggle */}
        <Stack
          direction="row"
          sx={{ justifyContent: "space-between", alignItems: "flex-start", gap: 1.5 }}
        >
          <Box sx={{ flex: 1, minWidth: 0 }}>
            {summary ? (
              <CalcSummaryRow summary={summary} />
            ) : (
              <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                {t("damageCalc.result")}
              </Typography>
            )}
          </Box>
          <Box sx={{ flexShrink: 0 }}>{critToggle}</Box>
        </Stack>

        {/* Hero Result Block: KO Verdict + Large Damage Range & Percentage */}
        <Box
          sx={{
            bgcolor: "action.hover",
            borderRadius: 2,
            px: 2,
            py: 1.75,
          }}
        >
          <Stack spacing={1}>
            {hasAnalysis && koLabel && (
              <Stack direction="row" sx={{ alignItems: "center", flexWrap: "wrap", gap: 0.75 }}>
                <Chip
                  label={koLabel}
                  color={koColor}
                  size="medium"
                  sx={{ fontWeight: 800, fontSize: "0.9375rem", height: 30 }}
                />
                {koAnalysis?.sitrusActive && (
                  <Chip
                    label={t("damageCalc.sitrusBerryIncluded", {
                      heal: koAnalysis.sitrusHealAmount,
                    })}
                    size="small"
                    color="success"
                    variant="outlined"
                    sx={{ fontWeight: 600, fontSize: "0.75rem", height: 24 }}
                  />
                )}
              </Stack>
            )}
            <Stack
              direction="row"
              sx={{ alignItems: "baseline", flexWrap: "wrap", columnGap: 1.5, rowGap: 0.5 }}
            >
              <Typography
                variant="h4"
                sx={{
                  display: "inline-flex",
                  flexWrap: "wrap",
                  alignItems: "baseline",
                  columnGap: 0.75,
                  rowGap: 0.25,
                  fontWeight: 800,
                  fontVariantNumeric: "tabular-nums",
                  lineHeight: 1.15,
                }}
              >
                {isMultiHit ? (
                  <>
                    <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                      {t("damageCalc.totalDamageRange", { min: totalMin, max: totalMax })}
                    </Box>
                    <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                      {t("damageCalc.hitsSuffix", { hits: displayHits })}
                    </Box>
                  </>
                ) : (
                  <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                    {t("damageCalc.damageRange", { min: output.min, max: output.max })}
                  </Box>
                )}
              </Typography>
              {percentText && (
                <Typography
                  variant="h6"
                  color="text.secondary"
                  sx={{
                    fontWeight: 700,
                    fontVariantNumeric: "tabular-nums",
                    whiteSpace: "nowrap",
                  }}
                >
                  {percentText}
                </Typography>
              )}
            </Stack>

            {/* Multi-hit details: per-hit range + hit count selector */}
            {isMultiHit && (
              <Stack
                direction="row"
                sx={{ ...flexRowCenter, flexWrap: "wrap", columnGap: 1.5, rowGap: 0.75, pt: 0.5 }}
              >
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {t("damageCalc.damageRange", { min: output.min, max: output.max })}{" "}
                  {t("damageCalc.perHit")}
                </Typography>
                {!hitCountAlreadyMerged && (
                  <Stack direction="row" sx={{ ...flexRowCenter, gap: 1 }}>
                    <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>
                      {t("damageCalc.hitCount")}
                    </Typography>
                    <ToggleButtonGroup
                      value={selectedHits}
                      exclusive
                      size="small"
                      onChange={(_, v) => {
                        if (v !== null) setSelectedHits(v as number);
                      }}
                      sx={{ flexWrap: "wrap", gap: 0.5 }}
                    >
                      {Array.from({ length: hitMax - hitMin + 1 }, (_, i) => hitMin + i).map(
                        (n) => (
                          <ToggleButton
                            key={n}
                            value={n}
                            sx={{ px: 1.2, py: 0.2, fontSize: 12, minWidth: 30 }}
                          >
                            {n}
                          </ToggleButton>
                        ),
                      )}
                    </ToggleButtonGroup>
                  </Stack>
                )}
              </Stack>
            )}
          </Stack>
        </Box>

        {/* HP bar */}
        {hasAnalysis && <HpBar minPercent={barMin} maxPercent={barMax} />}

        {/* 16 Damage Rolls (collapsed by default so primary damage/KO info dominates) */}
        <Box sx={{ display: { xs: "none", md: "block" } }}>
          <Stack
            direction="row"
            role="button"
            tabIndex={0}
            aria-expanded={showRolls}
            onClick={() => setShowRolls((prev) => !prev)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setShowRolls((prev) => !prev);
              }
            }}
            sx={{
              alignItems: "center",
              justifyContent: "space-between",
              cursor: "pointer",
              py: 0.5,
              px: 0.75,
              mx: -0.75,
              borderRadius: 1,
              color: "text.secondary",
              "&:hover": { bgcolor: "action.hover", color: "text.primary" },
            }}
          >
            <Typography variant="caption" sx={{ fontWeight: 600 }}>
              {isMultiHit ? t("damageCalc.rollsPerHit") : t("damageCalc.rolls")}
            </Typography>
            {showRolls ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
          </Stack>
          <Collapse in={showRolls} unmountOnExit>
            <Box sx={{ pt: 0.5 }}>
              <DamageRollsList
                rolls={output.rolls}
                effectiveHits={effectiveHits}
                hitCountAlreadyMerged={hitCountAlreadyMerged}
                koThreshold={hasAnalysis ? defHp : undefined}
                rollIsOhko={koAnalysis?.rollIsOhko}
              />
            </Box>
          </Collapse>
        </Box>
      </Stack>
    </SurfaceCard>
  );
}

/**
 * Substantial floating bottom Result card (~100px tall) for iPad (`md`: 900px–1199px).
 * Shows large damage range, %, KO badge, and full HP bar with labels at a glance;
 * click to expand matchup summary, multi-hit controls, and 16 rolls.
 */
export function ResultDock({
  result,
  isCrit,
  critDisabled,
  onCritChange,
  summary,
}: ResultPanelProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);

  const { output, analysis, isLoading, isError, missingReason, hitCount, hitCountAlreadyMerged } =
    result;
  const isMultiHit = hitCount !== undefined && hitCount.max > 1;
  const hitMin = hitCount?.min ?? 1;
  const hitMax = hitCount?.max ?? 1;
  const [userSelectedHits, setUserSelectedHits] = useState<number | null>(null);
  const [prevHitMax, setPrevHitMax] = useState(hitMax);

  if (prevHitMax !== hitMax) {
    setPrevHitMax(hitMax);
    setUserSelectedHits(null);
  }

  const selectedHits = userSelectedHits ?? hitMax;

  const critToggle = (
    <Box onClick={(e) => e.stopPropagation()} sx={{ flexShrink: 0 }}>
      <CritToggle
        isCrit={isCrit}
        disabled={critDisabled}
        onChange={onCritChange}
        label={t("damageCalc.isCrit")}
      />
    </Box>
  );

  const dockPaperSx = {
    mx: 2,
    mb: 1.5,
    border: "1px solid",
    borderColor: "divider",
    bgcolor: "background.paper",
    borderRadius: 3,
    overflow: "hidden",
    boxShadow: theme.shadows[8],
  } as const;

  if (isLoading) {
    return (
      <Paper elevation={0} sx={{ ...dockPaperSx, px: { xs: 2, md: 3 }, py: 1.5 }}>
        <Box sx={{ maxWidth: 1536, mx: "auto" }}>
          <LinearProgress />
        </Box>
      </Paper>
    );
  }

  if (isError) {
    return (
      <Paper elevation={0} sx={{ ...dockPaperSx, px: { xs: 2, md: 3 }, py: 1.25 }}>
        <Stack
          direction="row"
          sx={{ maxWidth: 1536, mx: "auto", justifyContent: "space-between", ...flexRowCenter }}
        >
          <Typography color="error" variant="body2">
            {t("damageCalc.calcError")}
          </Typography>
          {critToggle}
        </Stack>
      </Paper>
    );
  }

  if (!output) {
    const hint =
      missingReason === "attacker"
        ? t("damageCalc.hintSelectAttacker")
        : missingReason === "move"
          ? t("damageCalc.hintSelectMove")
          : missingReason === "defender"
            ? t("damageCalc.hintSelectDefender")
            : t("damageCalc.noResult");

    return (
      <Paper elevation={0} sx={{ ...dockPaperSx, px: { xs: 2, md: 3 }, py: 1.25 }}>
        <Stack
          direction="row"
          sx={{ maxWidth: 1536, mx: "auto", justifyContent: "space-between", ...flexRowCenter }}
        >
          <Typography color="text.secondary" variant="body2">
            {hint}
          </Typography>
          {critToggle}
        </Stack>
      </Paper>
    );
  }

  const hasAnalysis = analysis !== undefined;
  const effectiveHits = hitCountAlreadyMerged ? hitMax : selectedHits;
  const displayHits = hitCountAlreadyMerged ? hitMin : effectiveHits;
  const defHp =
    result.defenderMaxHp ??
    (hasAnalysis && analysis.minPercent > 0
      ? Math.round((output.min / analysis.minPercent) * 100)
      : undefined);

  const koAnalysis =
    hasAnalysis && defHp !== undefined
      ? analyzeMultiHitKO({
          output,
          maxHp: defHp,
          hits: effectiveHits,
          hitCountAlreadyMerged,
          sitrus: result.sitrusBerry,
        })
      : null;

  const totalMin = koAnalysis
    ? koAnalysis.totalMin
    : hitCountAlreadyMerged
      ? output.min
      : output.min * effectiveHits;
  const totalMax = koAnalysis
    ? koAnalysis.totalMax
    : hitCountAlreadyMerged
      ? output.max
      : output.max * effectiveHits;
  const totalMinPercent = koAnalysis?.totalMinPercent;
  const totalMaxPercent = koAnalysis?.totalMaxPercent;

  const koLabel = koAnalysis
    ? getKOLabel(koAnalysis.minActionsToKO, koAnalysis.maxActionsToKO, koAnalysis.ohkoChance, t)
    : null;

  const koColor = (() => {
    if (!koAnalysis || !koLabel) return "default" as const;
    return koAnalysis.minActionsToKO === 1
      ? ("error" as const)
      : koAnalysis.minActionsToKO === 2
        ? ("warning" as const)
        : ("default" as const);
  })();

  const barMin = koAnalysis
    ? koAnalysis.effectiveMinPercent
    : hasAnalysis
      ? analysis.minPercent
      : 0;
  const barMax = koAnalysis
    ? koAnalysis.effectiveMaxPercent
    : hasAnalysis
      ? analysis.maxPercent
      : 0;

  const percentText =
    hasAnalysis && !isMultiHit
      ? t("damageCalc.percentRange", {
          minPercent: analysis.minPercent,
          maxPercent: analysis.maxPercent,
        })
      : hasAnalysis && isMultiHit && totalMinPercent !== undefined && totalMaxPercent !== undefined
        ? t("damageCalc.percentRange", {
            minPercent: totalMinPercent,
            maxPercent: totalMaxPercent,
          })
        : null;

  return (
    <Paper elevation={0} sx={dockPaperSx}>
      {/* ── Expandable details (opens upward above the floating card) ── */}
      <Collapse in={expanded} unmountOnExit>
        <Box
          sx={{
            borderBottom: "1px solid",
            borderColor: "divider",
            px: 2.5,
            py: 1.75,
            maxHeight: "48vh",
            overflowY: "auto",
          }}
        >
          <Stack spacing={1.5}>
            {summary && <CalcSummaryRow summary={summary} />}

            {isMultiHit && (
              <Stack
                direction="row"
                sx={{ ...flexRowCenter, flexWrap: "wrap", columnGap: 1.5, rowGap: 0.75 }}
              >
                <Typography
                  variant="body2"
                  color="text.secondary"
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {t("damageCalc.damageRange", { min: output.min, max: output.max })}{" "}
                  {t("damageCalc.perHit")}
                </Typography>
                {!hitCountAlreadyMerged && (
                  <Stack direction="row" sx={{ ...flexRowCenter, gap: 1 }}>
                    <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary" }}>
                      {t("damageCalc.hitCount")}
                    </Typography>
                    <ToggleButtonGroup
                      value={selectedHits}
                      exclusive
                      size="small"
                      onChange={(_, v) => {
                        if (v !== null) setUserSelectedHits(v as number);
                      }}
                      sx={{ flexWrap: "wrap", gap: 0.5 }}
                    >
                      {Array.from({ length: hitMax - hitMin + 1 }, (_, i) => hitMin + i).map(
                        (n) => (
                          <ToggleButton
                            key={n}
                            value={n}
                            sx={{ px: 1.2, py: 0.2, fontSize: 12, minWidth: 30 }}
                          >
                            {n}
                          </ToggleButton>
                        ),
                      )}
                    </ToggleButtonGroup>
                  </Stack>
                )}
              </Stack>
            )}

            {/* 16 Damage Rolls (compact inline number list) */}
            <Box>
              <Typography
                variant="caption"
                sx={{ fontWeight: 600, color: "text.secondary", mb: 0.5, display: "block" }}
              >
                {isMultiHit ? t("damageCalc.rollsPerHit") : t("damageCalc.rolls")}
              </Typography>
              <DamageRollsList
                rolls={output.rolls}
                effectiveHits={effectiveHits}
                hitCountAlreadyMerged={hitCountAlreadyMerged}
                koThreshold={hasAnalysis ? defHp : undefined}
                rollIsOhko={koAnalysis?.rollIsOhko}
              />
            </Box>
          </Stack>
        </Box>
      </Collapse>

      {/* ── Always-visible floating Result summary (~100px, easy to read at a glance) ── */}
      <Box
        onClick={() => setExpanded((prev) => !prev)}
        sx={{
          px: 2.5,
          py: 1.5,
          cursor: "pointer",
          transition: "background-color 120ms ease",
          "&:hover": { bgcolor: "action.hover" },
        }}
      >
        <Stack spacing={1}>
          {/* Row 1: Large Damage + % + KO Chip + Crit & Expand controls */}
          <Stack
            direction="row"
            sx={{ alignItems: "center", justifyContent: "space-between", gap: 1.5 }}
          >
            <Stack
              direction="row"
              sx={{ alignItems: "baseline", gap: 1.25, flexWrap: "wrap", minWidth: 0 }}
            >
              <Typography
                variant="h5"
                sx={{
                  display: "inline-flex",
                  flexWrap: "wrap",
                  alignItems: "baseline",
                  columnGap: 0.75,
                  rowGap: 0.25,
                  fontWeight: 800,
                  fontVariantNumeric: "tabular-nums",
                  lineHeight: 1.15,
                }}
              >
                {isMultiHit ? (
                  <>
                    <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                      {t("damageCalc.totalDamageRange", { min: totalMin, max: totalMax })}
                    </Box>
                    <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                      {t("damageCalc.hitsSuffix", { hits: displayHits })}
                    </Box>
                  </>
                ) : (
                  <Box component="span" sx={{ whiteSpace: "nowrap" }}>
                    {t("damageCalc.damageRange", { min: output.min, max: output.max })}
                  </Box>
                )}
              </Typography>
              {percentText && (
                <Typography
                  variant="subtitle1"
                  color="text.secondary"
                  sx={{ fontWeight: 700, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
                >
                  {percentText}
                </Typography>
              )}
              {hasAnalysis && koLabel && (
                <Chip
                  label={koLabel}
                  color={koColor}
                  size="small"
                  sx={{ fontWeight: 800, fontSize: "0.875rem", height: 28, alignSelf: "center" }}
                />
              )}
              {koAnalysis?.sitrusActive && (
                <Chip
                  label={t("damageCalc.sitrusBerryIncluded", {
                    heal: koAnalysis.sitrusHealAmount,
                  })}
                  size="small"
                  color="success"
                  variant="outlined"
                  sx={{ fontWeight: 600, fontSize: "0.75rem", height: 24, alignSelf: "center" }}
                />
              )}
            </Stack>

            <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexShrink: 0 }}>
              {critToggle}
              <IconButton
                size="small"
                aria-label={t("damageCalc.result")}
                aria-expanded={expanded}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((prev) => !prev);
                }}
              >
                {expanded ? <ExpandMoreIcon /> : <ExpandLessIcon />}
              </IconButton>
            </Stack>
          </Stack>

          {/* Row 2: Full HP Bar with readable Remaining% / Damage% labels */}
          {hasAnalysis && <HpBar minPercent={barMin} maxPercent={barMax} />}
        </Stack>
      </Box>
    </Paper>
  );
}

// ---------------------------------------------------------------------------
// Compact 16 Damage Rolls list (2-line inline tabular-nums, no bulky chips)
// ---------------------------------------------------------------------------

function DamageRollsList({
  rolls,
  effectiveHits,
  hitCountAlreadyMerged,
  koThreshold,
  rollIsOhko,
}: {
  readonly rolls: readonly number[];
  readonly effectiveHits: number;
  readonly hitCountAlreadyMerged: boolean;
  readonly koThreshold?: number;
  readonly rollIsOhko?: readonly boolean[];
}) {
  return (
    <Typography
      variant="caption"
      component="div"
      sx={{
        bgcolor: "action.hover",
        borderRadius: 1.5,
        px: 1.25,
        py: 0.75,
        fontSize: 12,
        lineHeight: 1.6,
        fontVariantNumeric: "tabular-nums",
        color: "text.secondary",
      }}
    >
      {rolls.map((roll, i) => {
        const totalRoll = hitCountAlreadyMerged ? roll : roll * effectiveHits;
        const isKoRoll =
          rollIsOhko !== undefined
            ? (rollIsOhko[i] ?? false)
            : koThreshold !== undefined && totalRoll >= koThreshold;
        const isEdge = i === 0 || i === rolls.length - 1;
        return (
          <span key={i}>
            <Box
              component="span"
              sx={{
                color: isKoRoll ? "error.main" : isEdge ? "text.primary" : "inherit",
                fontWeight: isKoRoll || isEdge ? 700 : 400,
              }}
            >
              {roll}
            </Box>
            {i < rolls.length - 1 ? ", " : ""}
          </span>
        );
      })}
    </Typography>
  );
}

// ---------------------------------------------------------------------------
// Calc settings summary
// ---------------------------------------------------------------------------

// Reuse existing damageCalc.* stat labels (Atk / Def / SpA / SpD / Spe / HP).
const EV_KEY_TO_LABEL_KEY: Record<keyof EvSet, string> = {
  hp: "damageCalc.hp",
  atk: "damageCalc.attack",
  def: "damageCalc.defense",
  spa: "damageCalc.spAttack",
  spd: "damageCalc.spDefense",
  spe: "damageCalc.speed",
};
const EV_ORDER: readonly (keyof EvSet)[] = ["hp", "atk", "def", "spa", "spd", "spe"];

/** Compact "HP32 / Def32" string — only non-zero EVs among the relevant stats are shown. */
function formatEvs(
  evs: EvSet,
  t: (key: string) => string,
  allowedStats: readonly StatKey[] = EV_ORDER,
): string | null {
  const parts = allowedStats
    .filter((k) => evs[k] > 0)
    .map((k) => `${t(EV_KEY_TO_LABEL_KEY[k])}${evs[k]}`);
  return parts.length > 0 ? parts.join(" / ") : null;
}

function getRelevantStats(moveName: string | null): {
  attackerStats: readonly StatKey[];
  defenderStats: readonly StatKey[];
} {
  const moveData = moveName ? moveByIdentifier.get(moveName) : undefined;
  const mechanics =
    moveData && moveData.category !== "status"
      ? getMoveMechanics(moveData.identifier, moveData.category)
      : null;

  if (!mechanics) {
    return {
      attackerStats: ["atk", "spa"],
      defenderStats: ["hp", "def", "spd"],
    };
  }

  const attackerStats: StatKey[] = [];
  if (!mechanics.useTargetAttack) attackerStats.push(mechanics.offensiveStat);
  for (const extra of mechanics.attackerExtraStats) {
    if (!attackerStats.includes(extra)) attackerStats.push(extra);
  }

  const defenderStats: StatKey[] = ["hp", mechanics.defensiveStat];
  for (const extra of mechanics.defenderExtraStats) {
    if (!defenderStats.includes(extra)) defenderStats.push(extra);
  }

  return { attackerStats, defenderStats };
}

function CalcSummaryRow({ summary }: { readonly summary: CalcSummary }) {
  const { t } = useTranslation();

  // --- Primary: Pokémon / move / EVs (only stats relevant to the active move) ---
  const attackerLabel = summary.attackerName
    ? t(`pokemon.${summary.attackerName}.name`, summary.attackerName)
    : null;
  const defenderLabel = summary.defenderName
    ? t(`pokemon.${summary.defenderName}.name`, summary.defenderName)
    : null;
  const moveLabel = summary.moveName ? t(`moves.${summary.moveName}.name`, summary.moveName) : null;
  const { attackerStats, defenderStats } = getRelevantStats(summary.moveName);
  const attackerEvsLabel = formatEvs(summary.attackerEvs, t, attackerStats);
  const defenderEvsLabel = formatEvs(summary.defenderEvs, t, defenderStats);

  const hasPrimary = attackerLabel || defenderLabel || moveLabel;

  // --- Secondary: everything else (item, field, conditions) as small tags ---
  const tags: string[] = [];
  if (summary.attackerItem && summary.attackerItem !== "none") {
    tags.push(
      summary.attackerItem === "type-boost"
        ? t("damageCalc.typeBoostItem")
        : t(`items.${summary.attackerItem}.name`),
    );
  }
  if (summary.defenderItem && summary.defenderItem !== "none") {
    tags.push(
      summary.defenderItem === "type-boost"
        ? t("damageCalc.typeBoostItem")
        : t(`items.${summary.defenderItem}.name`),
    );
  }
  if (summary.weather)
    tags.push(
      t(`damageCalc.weather${summary.weather.charAt(0).toUpperCase()}${summary.weather.slice(1)}`),
    );
  if (summary.terrain) {
    const key = summary.terrain.charAt(0).toUpperCase() + summary.terrain.slice(1);
    tags.push(t(`damageCalc.terrain${key}`));
  }
  if (summary.fairyAura) tags.push(t("damageCalc.fairyAura"));
  if (summary.wonderRoom) tags.push(t("damageCalc.wonderRoom"));
  if (summary.isDoubles) tags.push(t("damageCalc.doubles"));
  if (summary.isCrit) tags.push(t("damageCalc.isCrit"));
  if (summary.screens.reflect) tags.push(t("damageCalc.reflect"));
  if (summary.screens.lightScreen) tags.push(t("damageCalc.lightScreen"));
  if (summary.screens.auroraVeil) tags.push(t("damageCalc.auroraVeil"));

  const condLabels: Record<string, string> = {
    burn: "damageCalc.burn",
    helpingHand: "damageCalc.helpingHand",
    charge: "damageCalc.charge",
    tailwind: "damageCalc.tailwind",
    paralysis: "damageCalc.paralysis",
    powerTrick: "damageCalc.powerTrick",
    protect: "damageCalc.protect",
    tarShot: "damageCalc.tarShot",
  };
  for (const [key, labelKey] of Object.entries(condLabels)) {
    if (summary.attackerConditions[key] || summary.defenderConditions[key]) {
      tags.push(t(labelKey));
    }
  }

  if (!hasPrimary && tags.length === 0) return null;

  return (
    <Stack spacing={0.5}>
      {/* Move name */}
      {moveLabel && (
        <Typography
          variant="subtitle2"
          sx={{ fontWeight: 700, color: "primary.main", lineHeight: 1.3 }}
        >
          {moveLabel}
        </Typography>
      )}

      {/* Attacker + EVs */}
      {attackerLabel && (
        <Stack direction="row" sx={{ alignItems: "baseline", gap: 0.75, flexWrap: "wrap" }}>
          <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>
            {attackerLabel}
          </Typography>
          {attackerEvsLabel && (
            <Typography
              variant="caption"
              sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}
            >
              {attackerEvsLabel}
            </Typography>
          )}
        </Stack>
      )}

      {/* → Defender + EVs */}
      {defenderLabel && (
        <Stack direction="row" sx={{ alignItems: "baseline", gap: 0.75, flexWrap: "wrap" }}>
          <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: "nowrap" }}>
            <Box component="span" sx={{ color: "text.secondary", fontWeight: 500, mr: 0.5 }}>
              →
            </Box>
            {defenderLabel}
          </Typography>
          {defenderEvsLabel && (
            <Typography
              variant="caption"
              sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums" }}
            >
              {defenderEvsLabel}
            </Typography>
          )}
        </Stack>
      )}

      {/* Secondary: field / item / conditions — compact legible tags */}
      {tags.length > 0 && (
        <Stack direction="row" sx={{ flexWrap: "wrap", gap: 0.5 }}>
          {tags.map((tag, i) => (
            <Typography
              key={i}
              variant="caption"
              sx={{
                bgcolor: "action.selected",
                color: "text.secondary",
                fontSize: 11,
                lineHeight: 1.4,
                whiteSpace: "nowrap",
                borderRadius: 1,
                py: 0.25,
                px: 1,
              }}
            >
              {tag}
            </Typography>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// HP bar
// ---------------------------------------------------------------------------
// At CSS position x%, remaining HP = (100 - x)%.
//
// Sections (example: minDmg=63%, maxDmg=76%):
//
//   x=0        x=24%       x=37%                     x=100%
//   |← color →|← stripe →|←────────── gray ─────────|
//              ↑           ↑
//           (100-76)     (100-63)
//
// Remaining HP  : x = 0           .. (100-maxDmg)  — color by remaining %
// Random range  : x = (100-maxDmg).. (100-minDmg)  — diagonal stripe, no color
// Confirmed dmg : x = (100-minDmg).. 100            — gray
// ---------------------------------------------------------------------------

function hpColor(remainingPct: number, isDark: boolean): string {
  if (remainingPct > 50) return isDark ? "#4caf50" : "#388e3c";
  if (remainingPct > 20) return isDark ? "#ffc107" : "#f9a825";
  return isDark ? "#f44336" : "#c62828";
}

export function HpBar({
  minPercent,
  maxPercent,
  compact = false,
}: {
  readonly minPercent: number;
  readonly maxPercent: number;
  readonly compact?: boolean;
}) {
  const { mode } = useColorScheme();
  const isDark = mode === "dark";
  const { t } = useTranslation();

  const minDmg = Math.min(100, Math.max(0, minPercent));
  const maxDmg = Math.min(100, Math.max(0, maxPercent));

  // CSS left % positions
  const remainingEnd = 100 - maxDmg; // right edge of remaining HP section
  const stripeEnd = 100 - minDmg; // right edge of random range (stripe) section

  const remainingWidth = remainingEnd;
  const stripeWidth = stripeEnd - remainingEnd; // = maxDmg - minDmg
  const grayWidth = 100 - stripeEnd; // = minDmg

  const remainingColor = hpColor(remainingWidth, isDark);
  const gray = isDark ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.22)";
  const barBg = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.06)";
  const stripe = isDark ? "rgba(0,0,0,0.45)" : "rgba(0,0,0,0.25)";

  return (
    <Box>
      <Tooltip title={`${minPercent.toFixed(1)}%〜${maxPercent.toFixed(1)}%`} placement="top" arrow>
        <Box
          sx={{
            position: "relative",
            height: compact ? 12 : 20,
            bgcolor: barBg,
            overflow: "hidden",
            cursor: "default",
            borderRadius: compact ? 1.5 : 2,
          }}
        >
          {/* Random range — colour tint (split at HP thresholds) + diagonal stripe */}
          {stripeWidth > 0 &&
            (() => {
              const thresholds = [50, 80].filter((d) => d > minDmg && d < maxDmg);
              const splits = [minDmg, ...thresholds, maxDmg];
              return splits.slice(0, -1).map((dStart, i) => {
                const dEnd = splits[i + 1];
                const x = 100 - dEnd;
                const w = dEnd - dStart;
                const midHp = 100 - (dStart + dEnd) / 2;
                return (
                  <Box key={i}>
                    <Box
                      sx={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${x}%`,
                        width: `${w}%`,
                        bgcolor: hpColor(midHp, isDark),
                        opacity: 0.35,
                      }}
                    />
                    <Box
                      sx={{
                        position: "absolute",
                        top: 0,
                        bottom: 0,
                        left: `${x}%`,
                        width: `${w}%`,
                        background: `repeating-linear-gradient(-45deg, ${stripe}, ${stripe} 3px, transparent 3px, transparent 7px)`,
                      }}
                    />
                  </Box>
                );
              });
            })()}

          {/* Confirmed damage — gray */}
          {grayWidth > 0 && (
            <Box
              sx={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${stripeEnd}%`,
                width: `${grayWidth}%`,
                bgcolor: gray,
              }}
            />
          )}

          {/* Remaining HP — color by remaining % — rendered last so it sits on top */}
          {remainingWidth > 0 && (
            <Box
              sx={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: 0,
                width: `${remainingWidth}%`,
                bgcolor: remainingColor,
              }}
            />
          )}

          {/* Max damage marker */}
          {remainingEnd > 0 && remainingEnd < 100 && (
            <Box
              sx={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${remainingEnd}%`,
                width: 2,
                bgcolor: isDark ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.55)",
                transform: "translateX(-1px)",
              }}
            />
          )}

          {/* Min damage marker */}
          {stripeEnd > 0 && stripeEnd < 100 && stripeWidth > 0 && (
            <Box
              sx={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${stripeEnd}%`,
                width: 2,
                bgcolor: isDark ? "rgba(255,255,255,0.55)" : "rgba(0,0,0,0.38)",
                transform: "translateX(-1px)",
              }}
            />
          )}
        </Box>
      </Tooltip>

      {!compact && (
        <Stack direction="row" sx={{ justifyContent: "space-between", mt: 0.5, px: 0.25 }}>
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              fontSize: 12,
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {maxDmg >= 100
              ? t("damageCalc.hpKO")
              : `${t("damageCalc.hpRemaining")}: ${(100 - maxDmg).toFixed(1)}%〜${(100 - minDmg).toFixed(1)}%`}
          </Typography>
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              fontSize: 12,
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {`${t("damageCalc.hpDamage")}: ${minDmg.toFixed(1)}%〜${maxDmg.toFixed(1)}%`}
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

// ---------------------------------------------------------------------------

function CritToggle({
  isCrit,
  disabled,
  onChange,
  label,
}: {
  readonly isCrit: boolean;
  readonly disabled?: boolean;
  readonly onChange: (v: boolean) => void;
  readonly label: string;
}) {
  return (
    <ToggleButton
      value="crit"
      selected={isCrit}
      disabled={disabled}
      onChange={() => onChange(!isCrit)}
      size="small"
      color="warning"
      sx={{ px: 1.5, py: 0.25, fontSize: 12, lineHeight: 1.4, textTransform: "none" }}
    >
      {label}
    </ToggleButton>
  );
}

function getKOLabel(minHits: number, maxHits: number, ohkoChance: number, t: TFunction): string {
  if (minHits === Infinity) return t("damageCalc.immune");
  if (minHits === 1 && ohkoChance === 1) return t("damageCalc.ohko");
  if (minHits === 1 && ohkoChance > 0)
    return t("damageCalc.ohkoChance", { chance: Math.round(ohkoChance * 100) });
  if (minHits === maxHits) return t("damageCalc.guaranteedKO", { n: minHits });
  return t("damageCalc.possibleKO", { n: minHits });
}
