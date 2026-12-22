"use client";

import {
  Alert,
  alpha,
  Box,
  Button,
  ButtonGroup,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme, useColorScheme } from "@mui/material/styles";
import { championsPokemonByIdentifier, type ChampionsPokemon } from "@/data/champions-pokemon";
import { abilityById } from "@/data/abilities";
import { moveById } from "@/data/moves";
import { type EV } from "@/types/pokemon";
import { type TrainedPokemon } from "@/store/team/team";
import {
  evaluateOffenseAtEv,
  optimizeOffense,
  type OffenseCandidate,
  type OffenseOptimizationResult,
  type OffenseStatKey,
  type OffenseTuningContext,
} from "@/data/utility/offenseCalc";
import { calcHp } from "@/data/utility/training";
import { VARIABLE_POWER_MOVES, type Terrain, type Weather } from "@/lib/damage";
import type { PokemonPanelState, ResolveContext } from "@/lib/damage/resolve";
import { PokemonPanel, type ScreenState } from "@/components/client/damage-calc/PokemonPanel";
import { FieldConditionsPanel } from "@/components/client/damage-calc/FieldConditionsPanel";
import { loadPokemonFromBox } from "@/components/client/damage-calc/loadPokemonFromBox";

const STAT_SHORT_LABEL: Record<OffenseStatKey, string> = {
  atk: "A",
  spa: "C",
  def: "B",
};

function createDefaultDefender(): PokemonPanelState {
  const defaultMon = championsPokemonByIdentifier.get("incineroar");
  const defaultAbility =
    defaultMon && typeof defaultMon.abilities[0] === "string" ? defaultMon.abilities[0] : null;
  return {
    identifier: defaultMon?.identifier ?? null,
    move: null,
    ability: defaultAbility,
    item: null,
    boosts: {},
    evHp: 32,
    evAtk: 0,
    evDef: 0,
    evSpa: 0,
    evSpd: 0,
    evSpe: 0,
    hpPercent: 100,
    conditions: {},
    moveConditions: {},
    itemConditions: {},
    natures: {},
  };
}

function buildInitialAttacker(
  ongoing: TrainedPokemon,
  activePokemon: ChampionsPokemon,
  displayedAbilityId: number | null,
  learnedAttackMoveIds: readonly number[],
): PokemonPanelState {
  const loaded = loadPokemonFromBox(ongoing, "attacker");
  const abilitySlug =
    displayedAbilityId !== null
      ? (abilityById.get(displayedAbilityId)?.identifier ?? loaded.ability)
      : loaded.ability;

  const allowedMoveSlugs = new Set(
    learnedAttackMoveIds
      .map((id) => moveById.get(id)?.identifier)
      .filter((slug): slug is string => Boolean(slug)),
  );
  const validMove =
    loaded.move && allowedMoveSlugs.has(loaded.move)
      ? loaded.move
      : learnedAttackMoveIds.length > 0
        ? (moveById.get(learnedAttackMoveIds[0])?.identifier ?? null)
        : null;

  return {
    ...loaded,
    identifier: activePokemon.identifier,
    ability: abilitySlug,
    move: validMove,
  };
}

interface OffenseTuningModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onApply: (stat: OffenseStatKey, ev: EV) => void;
  readonly ongoing: TrainedPokemon;
  readonly activePokemon: ChampionsPokemon;
  readonly displayedAbilityId: number | null;
  readonly remainingEvs: number;
}

export function OffenseTuningModal({
  open,
  onClose,
  onApply,
  ongoing,
  activePokemon,
  displayedAbilityId,
  remainingEvs,
}: OffenseTuningModalProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { mode } = useColorScheme();
  const isDark = mode === "dark";

  // 覚えている攻撃技の ID 一覧（重複排除）
  const learnedAttackMoveIds = useMemo(() => {
    const seen = new Set<number>();
    const ids: number[] = [];
    for (const id of ongoing.moves) {
      if (id === null || seen.has(id)) continue;
      seen.add(id);
      const move = moveById.get(id);
      if (!move || move.category === "status") continue;
      if (VARIABLE_POWER_MOVES.has(move.identifier) || (move.power !== null && move.power > 0)) {
        ids.push(id);
      }
    }
    return ids;
  }, [ongoing.moves]);

  // 攻撃側（自分）と防御側（仮想敵）のパネル状態（/damage-calc と完全共通）
  const [attacker, setAttacker] = useState<PokemonPanelState>(() =>
    buildInitialAttacker(ongoing, activePokemon, displayedAbilityId, learnedAttackMoveIds),
  );
  const [defender, setDefender] = useState<PokemonPanelState>(createDefaultDefender);

  // モーダルを開いたときに最新の編集中ポケモンを同期
  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setAttacker(
        buildInitialAttacker(ongoing, activePokemon, displayedAbilityId, learnedAttackMoveIds),
      );
    });
  }, [open, ongoing, activePokemon, displayedAbilityId, learnedAttackMoveIds]);

  // 倒しライン（目標確定数 & 撃破確率）
  const [targetHits, setTargetHits] = useState<1 | 2>(1);
  const [minKoRate, setMinKoRate] = useState<number>(1.0);

  // 環境設定（/damage-calc と完全共通）
  const [weather, setWeather] = useState<Weather>("none");
  const [terrain, setTerrain] = useState<Terrain>("none");
  const [fairyAura, setFairyAura] = useState<boolean>(false);
  const [wonderRoom, setWonderRoom] = useState<boolean>(false);
  const [gravity, setGravity] = useState<boolean>(false);
  const [isDoubles, setIsDoubles] = useState<boolean>(true);
  const [isCrit, setIsCrit] = useState<boolean>(false);
  const [screens, setScreens] = useState<ScreenState>({
    reflect: false,
    lightScreen: false,
    auroraVeil: false,
  });

  // 最適化計算結果
  const [calcResult, setCalcResult] = useState<OffenseOptimizationResult | null>(null);
  const [currentStatus, setCurrentStatus] = useState<OffenseCandidate | null>(null);
  const [isCalculating, setIsCalculating] = useState<boolean>(false);

  const canCalculate = Boolean(attacker.identifier && attacker.move && defender.identifier);

  useEffect(() => {
    if (!open || !canCalculate || !defender.identifier) {
      return;
    }

    const defenderPokemon = championsPokemonByIdentifier.get(defender.identifier);
    if (!defenderPokemon) return;

    const defenderMaxHp = calcHp(defenderPokemon.status[0], defender.evHp);

    const resolveContext: ResolveContext = {
      attacker,
      defender,
      weather,
      terrain,
      fairyAura,
      wonderRoom,
      gravity,
      screens,
      isDoubles,
      isCrit,
    };

    const currentEvMap: Record<OffenseStatKey, number> = {
      atk: ongoing.evs?.atk ?? 0,
      spa: ongoing.evs?.spa ?? 0,
      def: ongoing.evs?.def ?? 0,
    };

    const baseCtx: Omit<OffenseTuningContext, "availablePool" | "options"> = {
      resolveContext,
      attackerBaseStats: {
        atk: activePokemon.status[1],
        def: activePokemon.status[2],
        spa: activePokemon.status[3],
      },
      defenderMaxHp,
    };

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setIsCalculating(true);
    });

    void (async () => {
      try {
        // 技に応じた対象ステータスに合わせて利用可能プールを計算
        const probeCtx: OffenseTuningContext = {
          ...baseCtx,
          availablePool:
            Math.max(currentEvMap.atk, currentEvMap.spa, currentEvMap.def) + remainingEvs,
          options: { targetHits, minKoRate },
        };
        const firstPass = await optimizeOffense(probeCtx);
        if (cancelled) return;

        const actualCurrentEv = currentEvMap[firstPass.targetStat];
        const exactPool = actualCurrentEv + remainingEvs;
        const res =
          exactPool === probeCtx.availablePool
            ? firstPass
            : await optimizeOffense({
                ...baseCtx,
                availablePool: exactPool,
                options: { targetHits, minKoRate },
              });
        if (cancelled) return;

        setCalcResult(res);

        const curCandidate = await evaluateOffenseAtEv(
          baseCtx,
          res.targetStat,
          actualCurrentEv,
          targetHits,
        );
        if (!cancelled) {
          setCurrentStatus(curCandidate);
          setIsCalculating(false);
        }
      } catch (err) {
        console.error("Failed to calculate offense tuning:", err);
        if (!cancelled) setIsCalculating(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    open,
    canCalculate,
    attacker,
    defender,
    weather,
    terrain,
    fairyAura,
    wonderRoom,
    gravity,
    screens,
    isDoubles,
    isCrit,
    targetHits,
    minKoRate,
    ongoing.evs,
    activePokemon,
    remainingEvs,
  ]);

  const candidateToShow = canCalculate ? (calcResult?.best ?? calcResult?.fallback ?? null) : null;
  const targetStat = calcResult?.targetStat ?? "atk";
  const statShort = STAT_SHORT_LABEL[targetStat];
  const currentStatEv = ongoing.evs?.[targetStat] ?? 0;

  const attackerBorder = isDark ? "rgba(96,165,250,0.45)" : "rgba(21,101,192,0.35)";
  const defenderBorder = isDark ? "rgba(251,146,60,0.45)" : "rgba(194,65,12,0.35)";
  const attackerBg = isDark ? "rgba(59,130,246,0.04)" : "rgba(21,101,192,0.03)";
  const defenderBg = isDark ? "rgba(251,146,60,0.04)" : "rgba(194,65,12,0.03)";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="lg"
      fullWidth
      slotProps={{
        paper: {
          sx: (muiTheme) => ({
            borderRadius: 3,
            p: 0.5,
            [muiTheme.breakpoints.down("sm")]: {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxWidth: "calc(100% - 24px)",
            },
          }),
        },
      }}
    >
      <DialogTitle
        sx={(muiTheme) => ({
          pb: 1.5,
          fontWeight: 700,
          [muiTheme.breakpoints.down("sm")]: {
            px: 2,
          },
        })}
      >
        <Stack
          direction="row"
          spacing={1.5}
          sx={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1 }}
        >
          <Typography variant="h6" component="span" sx={{ fontWeight: 700 }}>
            {t("teamBuilder.offenseModalTitle")}
          </Typography>

          <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            <Chip
              label={t("damageCalc.isCrit")}
              color={isCrit ? "warning" : "default"}
              variant={isCrit ? "filled" : "outlined"}
              size="small"
              clickable
              onClick={() => setIsCrit(!isCrit)}
            />
            <ButtonGroup variant="outlined" size="small" disableElevation>
              <Button
                variant={!isDoubles ? "contained" : "outlined"}
                onClick={() => setIsDoubles(false)}
              >
                {t("damageCalc.singles")}
              </Button>
              <Button
                variant={isDoubles ? "contained" : "outlined"}
                onClick={() => setIsDoubles(true)}
              >
                {t("damageCalc.doubles")}
              </Button>
            </ButtonGroup>
          </Stack>
        </Stack>
      </DialogTitle>

      <DialogContent
        dividers
        sx={(muiTheme) => ({
          display: "flex",
          flexDirection: "column",
          gap: 2,
          [muiTheme.breakpoints.down("sm")]: {
            px: 1.5,
          },
        })}
      >
        {learnedAttackMoveIds.length === 0 && (
          <Alert severity="info">{t("teamBuilder.offenseNoAttackMoves")}</Alert>
        )}

        {/* 1. 倒しライン（確定数 & 撃破確率） */}
        <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5} sx={{ alignItems: "center" }}>
          <ToggleButtonGroup
            value={targetHits}
            exclusive
            size="small"
            onChange={(_, val: 1 | 2 | null) => {
              if (val !== null) setTargetHits(val);
            }}
            sx={{ flexShrink: 0 }}
          >
            <ToggleButton value={1} sx={{ textTransform: "none", fontWeight: 600, px: 2 }}>
              {t("teamBuilder.offenseHits1")}
            </ToggleButton>
            <ToggleButton value={2} sx={{ textTransform: "none", fontWeight: 600, px: 2 }}>
              {t("teamBuilder.offenseHits2")}
            </ToggleButton>
          </ToggleButtonGroup>

          <FormControl size="small" fullWidth>
            <InputLabel id="offense-target-label">{t("teamBuilder.offenseTarget")}</InputLabel>
            <Select
              labelId="offense-target-label"
              value={minKoRate}
              label={t("teamBuilder.offenseTarget")}
              onChange={(e) => setMinKoRate(Number(e.target.value))}
            >
              <MenuItem value={1.0}>{t("teamBuilder.offenseGuaranteed")}</MenuItem>
              <MenuItem value={15 / 16}>{t("teamBuilder.offenseVeryHighChance")}</MenuItem>
              <MenuItem value={14 / 16}>{t("teamBuilder.offenseHighChance")}</MenuItem>
              <MenuItem value={12 / 16}>{t("teamBuilder.offenseMediumChance")}</MenuItem>
              <MenuItem value={8 / 16}>{t("teamBuilder.offenseFiftyFifty")}</MenuItem>
            </Select>
          </FormControl>
        </Stack>

        {/* 2. 共通ダメージ計算パネル（攻撃側：自分 / 防御側：仮想敵） */}
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "minmax(0, 1fr)",
              md: "repeat(2, minmax(0, 1fr))",
            },
            gap: 2,
          }}
        >
          <PokemonPanel
            label={t("damageCalc.attacker")}
            role="attacker"
            value={attacker}
            onChange={setAttacker}
            activeMove={attacker.move}
            isDoubles={isDoubles}
            lockedPokemon
            allowedMoveIds={learnedAttackMoveIds}
            sx={{ borderColor: attackerBorder, bgcolor: attackerBg }}
          />
          <PokemonPanel
            label={t("damageCalc.defender")}
            role="defender"
            value={defender}
            onChange={setDefender}
            activeMove={attacker.move}
            isDoubles={isDoubles}
            screens={screens}
            onScreensChange={setScreens}
            sx={{ borderColor: defenderBorder, bgcolor: defenderBg }}
          />
        </Box>

        {/* 3. 共通フィールド条件パネル（天候・フィールド・場の効果） */}
        <FieldConditionsPanel
          weather={weather}
          onWeatherChange={setWeather}
          terrain={terrain}
          onTerrainChange={setTerrain}
          fairyAura={fairyAura}
          onFairyAuraChange={setFairyAura}
          wonderRoom={wonderRoom}
          onWonderRoomChange={setWonderRoom}
          gravity={gravity}
          onGravityChange={setGravity}
        />

        <Divider />

        {/* 4. 最適化計算結果のプレビュー */}
        {canCalculate && isCalculating && <LinearProgress />}

        {candidateToShow && (
          <Box
            sx={{
              p: 2,
              borderRadius: 2,
              bgcolor: calcResult?.achieved
                ? alpha(theme.palette.success.main, 0.08)
                : alpha(theme.palette.warning.main, 0.08),
              border: "1px solid",
              borderColor: calcResult?.achieved
                ? alpha(theme.palette.success.main, 0.3)
                : alpha(theme.palette.warning.main, 0.3),
            }}
          >
            <Stack spacing={2}>
              <Typography
                variant="subtitle2"
                color={calcResult?.achieved ? "success.main" : "warning.main"}
                sx={{ fontWeight: 700 }}
              >
                {calcResult?.achieved
                  ? t("teamBuilder.offenseAchieved")
                  : t("teamBuilder.offenseFailed")}
              </Typography>

              {/* 調整後の目標配分 */}
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: 1.5,
                  bgcolor: "background.paper",
                  border: "1px solid",
                  borderColor: "divider",
                }}
              >
                <Stack
                  direction="row"
                  spacing={2}
                  sx={{ justifyContent: "space-between", alignItems: "center" }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 700, color: "primary.main" }}>
                    {t("teamBuilder.offenseTunedSpread", {
                      stat: statShort,
                      ev: candidateToShow.ev,
                      value: candidateToShow.statValue,
                    })}
                  </Typography>
                  <Chip
                    size="small"
                    label={t("teamBuilder.survivalTotalCost", { cost: candidateToShow.ev })}
                    color={candidateToShow.ev === 0 ? "success" : "primary"}
                    variant="outlined"
                  />
                </Stack>

                <Stack
                  direction="row"
                  spacing={2}
                  sx={{ justifyContent: "space-between", mt: 0.75, flexWrap: "wrap", gap: 0.5 }}
                >
                  <Typography variant="caption" color="text.secondary">
                    {t("teamBuilder.offenseKoRate", {
                      hits: targetHits,
                      rate: Math.round(candidateToShow.koRate * 1000) / 10,
                    })}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t("teamBuilder.offenseDamageRange", {
                      min: candidateToShow.minDamage,
                      max: candidateToShow.maxDamage,
                      hp: candidateToShow.defenderMaxHp,
                    })}
                  </Typography>
                </Stack>

                {candidateToShow.ev === 0 && calcResult?.achieved && (
                  <Typography
                    variant="caption"
                    color="success.main"
                    sx={{ display: "block", mt: 0.5, fontWeight: 600 }}
                  >
                    {t("teamBuilder.offenseZeroCostNotice", { stat: statShort })}
                  </Typography>
                )}
              </Box>

              {/* 現在の配分での状況 */}
              <Box
                sx={{
                  p: 1.5,
                  borderRadius: 1.5,
                  bgcolor: alpha(theme.palette.action.hover, 0.04),
                  border: "1px solid",
                  borderColor: "divider",
                }}
              >
                <Stack
                  direction="row"
                  spacing={2}
                  sx={{ justifyContent: "space-between", alignItems: "center" }}
                >
                  <Typography variant="body2" sx={{ fontWeight: 600, color: "text.secondary" }}>
                    {t("teamBuilder.offenseCurrentEv", {
                      stat: statShort,
                      ev: currentStatEv,
                    })}
                  </Typography>
                </Stack>

                {currentStatus && (
                  <Stack
                    direction="row"
                    spacing={2}
                    sx={{ justifyContent: "space-between", mt: 0.75, flexWrap: "wrap", gap: 0.5 }}
                  >
                    <Typography
                      variant="caption"
                      color={
                        currentStatus.koRate >= minKoRate - 1e-9 ? "success.main" : "error.main"
                      }
                      sx={{ fontWeight: 600 }}
                    >
                      {t("teamBuilder.offenseKoRate", {
                        hits: targetHits,
                        rate: Math.round(currentStatus.koRate * 1000) / 10,
                      })}{" "}
                      (
                      {currentStatus.koRate >= minKoRate - 1e-9
                        ? t("teamBuilder.offenseCurrentAchieved")
                        : t("teamBuilder.offenseCurrentNotAchieved")}
                      )
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {t("teamBuilder.offenseDamageRange", {
                        min: currentStatus.minDamage,
                        max: currentStatus.maxDamage,
                        hp: currentStatus.defenderMaxHp,
                      })}
                    </Typography>
                  </Stack>
                )}

                {currentStatEv > candidateToShow.ev && (
                  <Typography
                    variant="caption"
                    color="info.main"
                    sx={{ display: "block", mt: 0.75, fontWeight: 600 }}
                  >
                    {t("teamBuilder.offenseDiffSave", {
                      diff: currentStatEv - candidateToShow.ev,
                    })}
                  </Typography>
                )}
                {currentStatEv < candidateToShow.ev && (
                  <Typography
                    variant="caption"
                    color="warning.main"
                    sx={{ display: "block", mt: 0.75, fontWeight: 600 }}
                  >
                    {t("teamBuilder.offenseDiffNeed", {
                      diff: candidateToShow.ev - currentStatEv,
                    })}
                  </Typography>
                )}
              </Box>
            </Stack>
          </Box>
        )}
      </DialogContent>

      <DialogActions
        sx={(muiTheme) => ({
          px: 3,
          pb: 2,
          [muiTheme.breakpoints.down("sm")]: {
            px: 2,
          },
        })}
      >
        <Button onClick={onClose} color="inherit">
          {t("teamBuilder.survivalClose")}
        </Button>
        <Button
          variant="contained"
          color="primary"
          disabled={!candidateToShow}
          onClick={() => {
            if (candidateToShow) {
              onApply(candidateToShow.targetStat, candidateToShow.ev as EV);
              onClose();
            }
          }}
          sx={{ fontWeight: 600 }}
        >
          {t("teamBuilder.survivalApplyAdjustment")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
