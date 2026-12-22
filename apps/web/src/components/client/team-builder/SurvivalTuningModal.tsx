"use client";

import {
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
  Typography,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme, useColorScheme } from "@mui/material/styles";
import { championsPokemonByIdentifier, type ChampionsPokemon } from "@/data/champions-pokemon";
import { abilityById } from "@/data/abilities";
import { moveById } from "@/data/moves";
import { type EV } from "@/types/pokemon";
import { type TrainedPokemon } from "@/store/team/team";
import {
  optimizeSurvival,
  type SurvivalTuningContext,
  type SurvivalOptimizationResult,
} from "@/data/utility/survivalCalc";
import { calcHp } from "@/data/utility/training";
import {
  resolveDamageInput,
  type PokemonPanelState,
  type ResolveContext,
} from "@/lib/damage/resolve";
import { calculate } from "@/lib/damage/engine";
import type { Terrain, Weather } from "@/lib/damage";
import { PokemonPanel, type ScreenState } from "@/components/client/damage-calc/PokemonPanel";
import { FieldConditionsPanel } from "@/components/client/damage-calc/FieldConditionsPanel";
import { loadPokemonFromBox } from "@/components/client/damage-calc/loadPokemonFromBox";

interface CurrentSurvivalStatus {
  survivingRolls: number;
  survivalRate: number;
  maxDamage: number;
  hpStat: number;
}

function createDefaultAttacker(): PokemonPanelState {
  const defaultMon = championsPokemonByIdentifier.get("incineroar");
  const defaultAbility =
    defaultMon && typeof defaultMon.abilities[0] === "string" ? defaultMon.abilities[0] : null;
  const topAttackMove = defaultMon
    ? (defaultMon.moves
        .map((id) => moveById.get(id))
        .filter((m): m is NonNullable<typeof m> => Boolean(m && m.category !== "status"))
        .toSorted((a, b) => (b.power ?? 0) - (a.power ?? 0))[0]?.identifier ?? null)
    : null;

  return {
    identifier: defaultMon?.identifier ?? null,
    move: topAttackMove,
    ability: defaultAbility,
    item: null,
    boosts: {},
    evHp: 0,
    evAtk: 32,
    evDef: 0,
    evSpa: 0,
    evSpd: 0,
    evSpe: 0,
    hpPercent: 100,
    conditions: {},
    moveConditions: {},
    itemConditions: {},
    natures: { atk: 1.1 },
  };
}

function buildInitialDefender(
  ongoing: TrainedPokemon,
  activePokemon: ChampionsPokemon,
  displayedAbilityId?: number | null,
): PokemonPanelState {
  const loaded = loadPokemonFromBox(ongoing, "defender");
  const abilitySlug =
    displayedAbilityId !== undefined && displayedAbilityId !== null
      ? (abilityById.get(displayedAbilityId)?.identifier ?? loaded.ability)
      : loaded.ability;

  return {
    ...loaded,
    identifier: activePokemon.identifier,
    ability: abilitySlug,
  };
}

interface SurvivalTuningModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onApply: (evs: { hp: EV; def: EV; spd: EV }) => void;
  readonly ongoing: TrainedPokemon;
  readonly activePokemon: ChampionsPokemon;
  readonly displayedAbilityId?: number | null;
  readonly remainingEvs: number;
}

export function SurvivalTuningModal({
  open,
  onClose,
  onApply,
  ongoing,
  activePokemon,
  displayedAbilityId,
  remainingEvs,
}: SurvivalTuningModalProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { mode } = useColorScheme();
  const isDark = mode === "dark";

  const currentBulkEvs = (ongoing.evs?.hp ?? 0) + (ongoing.evs?.def ?? 0) + (ongoing.evs?.spd ?? 0);
  const availablePool = currentBulkEvs + remainingEvs;

  // 攻撃側（仮想敵）と防御側（自分）のパネル状態（/damage-calc と完全共通）
  const [attacker, setAttacker] = useState<PokemonPanelState>(createDefaultAttacker);
  const [defender, setDefender] = useState<PokemonPanelState>(() =>
    buildInitialDefender(ongoing, activePokemon, displayedAbilityId),
  );

  // モーダルを開いたときに最新の編集中ポケモンを同期
  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setDefender(buildInitialDefender(ongoing, activePokemon, displayedAbilityId));
    });
  }, [open, ongoing, activePokemon, displayedAbilityId]);

  // 耐えライン (生存基準)
  const [minSurvivingRolls, setMinSurvivingRolls] = useState<number>(16);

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
  const [calcResult, setCalcResult] = useState<SurvivalOptimizationResult | null>(null);
  const [currentStatus, setCurrentStatus] = useState<CurrentSurvivalStatus | null>(null);
  const [isCalculating, setIsCalculating] = useState<boolean>(false);

  const canCalculate = Boolean(attacker.identifier && attacker.move && defender.identifier);

  useEffect(() => {
    if (!open || !canCalculate) {
      return;
    }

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

    const ctx: SurvivalTuningContext = {
      resolveContext,
      defenderBaseStats: {
        hp: activePokemon.status[0],
        def: activePokemon.status[2],
        spd: activePokemon.status[4],
      },
      availablePool,
      options: {
        minSurvivingRolls,
      },
    };

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setIsCalculating(true);
    });

    void (async () => {
      try {
        const res = await optimizeSurvival(ctx);
        if (!cancelled) {
          setCalcResult(res);
          setIsCalculating(false);
        }
      } catch (err) {
        console.error("Failed to calculate survival tuning:", err);
        if (!cancelled) setIsCalculating(false);
      }

      // 現在の配分でのダメージ計算
      const maxH = calcHp(activePokemon.status[0], ongoing.evs?.hp ?? 0);
      const hpPercent = defender.hpPercent ?? 100;
      const currentH = hpPercent >= 100 ? maxH : Math.max(1, Math.floor((maxH * hpPercent) / 100));

      const currentResolveCtx: ResolveContext = {
        ...resolveContext,
        defender: {
          ...defender,
          evHp: ongoing.evs?.hp ?? 0,
          evDef: ongoing.evs?.def ?? 0,
          evSpd: ongoing.evs?.spd ?? 0,
        },
      };

      const curDmgInput = resolveDamageInput(currentResolveCtx);
      if (curDmgInput) {
        try {
          const curOut = await calculate(curDmgInput);
          if (!cancelled) {
            const survivingRolls = curOut.rolls.filter((dmg) => dmg < currentH).length;
            setCurrentStatus({
              survivingRolls,
              survivalRate: survivingRolls / 16,
              maxDamage: curOut.max,
              hpStat: currentH,
            });
          }
        } catch {
          if (!cancelled) setCurrentStatus(null);
        }
      } else {
        if (!cancelled) setCurrentStatus(null);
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
    minSurvivingRolls,
    ongoing.evs,
    activePokemon,
    availablePool,
  ]);

  const candidateToShow = canCalculate ? (calcResult?.best ?? calcResult?.fallback ?? null) : null;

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
            {t("teamBuilder.survivalModalTitle")}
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
        {/* 1. 耐えライン（生存基準） */}
        <FormControl size="small" fullWidth>
          <InputLabel id="survival-target-label">{t("teamBuilder.survivalTarget")}</InputLabel>
          <Select
            labelId="survival-target-label"
            value={minSurvivingRolls}
            label={t("teamBuilder.survivalTarget")}
            onChange={(e) => setMinSurvivingRolls(Number(e.target.value))}
          >
            <MenuItem value={16}>{t("teamBuilder.survivalGuaranteed")}</MenuItem>
            <MenuItem value={15}>{t("teamBuilder.survivalHighestRollExcluded")}</MenuItem>
            <MenuItem value={14}>{t("teamBuilder.survivalHighChance")}</MenuItem>
            <MenuItem value={12}>{t("teamBuilder.survivalMediumChance")}</MenuItem>
            <MenuItem value={8}>{t("teamBuilder.survivalFiftyFifty")}</MenuItem>
          </Select>
        </FormControl>

        {/* 2. 共通ダメージ計算パネル（攻撃側：仮想敵 / 防御側：自分） */}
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
            lockedPokemon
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
                  ? t("teamBuilder.survivalAchieved")
                  : t("teamBuilder.survivalFailed")}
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
                    {t("teamBuilder.survivalTunedSpread")}: H{candidateToShow.evs.hp} / B
                    {candidateToShow.evs.def} / D{candidateToShow.evs.spd}
                  </Typography>
                  <Chip
                    size="small"
                    label={t("teamBuilder.survivalTotalCost", { cost: candidateToShow.totalUsed })}
                    color={candidateToShow.totalUsed === 0 ? "success" : "primary"}
                    variant="outlined"
                  />
                </Stack>

                <Stack
                  direction="row"
                  spacing={2}
                  sx={{ justifyContent: "space-between", mt: 0.75 }}
                >
                  <Typography variant="caption" color="text.secondary">
                    {t("teamBuilder.survivalSurvivingRolls", {
                      rolls: candidateToShow.survivingRolls,
                      rate: Math.round(candidateToShow.survivalRate * 1000) / 10,
                    })}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t("teamBuilder.survivalMaxDamage", {
                      damage: candidateToShow.maxDamage,
                      hp: candidateToShow.hpStat,
                    })}
                  </Typography>
                </Stack>

                {candidateToShow.totalUsed === 0 && (
                  <Typography
                    variant="caption"
                    color="success.main"
                    sx={{ display: "block", mt: 0.5, fontWeight: 600 }}
                  >
                    {t("teamBuilder.survivalZeroCostNotice")}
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
                    {t("teamBuilder.survivalCurrentEvs", {
                      hp: ongoing.evs?.hp ?? 0,
                      def: ongoing.evs?.def ?? 0,
                      spd: ongoing.evs?.spd ?? 0,
                      cost: currentBulkEvs,
                    })}
                  </Typography>
                </Stack>

                {currentStatus && (
                  <Stack
                    direction="row"
                    spacing={2}
                    sx={{ justifyContent: "space-between", mt: 0.75 }}
                  >
                    <Typography
                      variant="caption"
                      color={
                        currentStatus.survivingRolls >= minSurvivingRolls
                          ? "success.main"
                          : "error.main"
                      }
                      sx={{ fontWeight: 600 }}
                    >
                      {t("teamBuilder.survivalSurvivingRolls", {
                        rolls: currentStatus.survivingRolls,
                        rate: Math.round(currentStatus.survivalRate * 1000) / 10,
                      })}{" "}
                      (
                      {currentStatus.survivingRolls >= minSurvivingRolls
                        ? t("teamBuilder.survivalCurrentSurvived")
                        : t("teamBuilder.survivalCurrentNotSurvived")}
                      )
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {t("teamBuilder.survivalMaxDamage", {
                        damage: currentStatus.maxDamage,
                        hp: currentStatus.hpStat,
                      })}
                    </Typography>
                  </Stack>
                )}

                {currentBulkEvs > candidateToShow.totalUsed && (
                  <Typography
                    variant="caption"
                    color="info.main"
                    sx={{ display: "block", mt: 0.75, fontWeight: 600 }}
                  >
                    {t("teamBuilder.survivalDiffSave", {
                      diff: currentBulkEvs - candidateToShow.totalUsed,
                    })}
                  </Typography>
                )}
                {currentBulkEvs < candidateToShow.totalUsed && (
                  <Typography
                    variant="caption"
                    color="warning.main"
                    sx={{ display: "block", mt: 0.75, fontWeight: 600 }}
                  >
                    {t("teamBuilder.survivalDiffNeed", {
                      diff: candidateToShow.totalUsed - currentBulkEvs,
                    })}
                  </Typography>
                )}
                {currentBulkEvs === candidateToShow.totalUsed &&
                  (ongoing.evs?.hp !== candidateToShow.evs.hp ||
                    ongoing.evs?.def !== candidateToShow.evs.def ||
                    ongoing.evs?.spd !== candidateToShow.evs.spd) && (
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", mt: 0.75, fontWeight: 500 }}
                    >
                      {t("teamBuilder.survivalDiffAdjust")}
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
              onApply({
                hp: candidateToShow.evs.hp as EV,
                def: candidateToShow.evs.def as EV,
                spd: candidateToShow.evs.spd as EV,
              });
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
