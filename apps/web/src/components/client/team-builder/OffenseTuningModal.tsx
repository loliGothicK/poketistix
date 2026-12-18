import {
  alpha,
  Autocomplete,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { championsPokemonList, type ChampionsPokemon } from "@/data/champions-pokemon";
import { itemById } from "@/data/items";
import { abilityById } from "@/data/abilities";
import { moveById, moveByIdentifier } from "@/data/moves";
import { typeIcon } from "@/lib/image";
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
import type { Weather, Terrain } from "@/lib/damage";

const STAT_SHORT_LABEL: Record<OffenseStatKey, string> = {
  atk: "A",
  spa: "C",
  def: "B",
};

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

  // 自分のポケモンの攻撃技一覧（採用中の技を先頭に配置）
  const availableMoves = useMemo(() => {
    const equippedIds = new Set(ongoing.moves.filter((id): id is number => id !== null));
    const equippedMoves = ongoing.moves
      .filter((id): id is number => id !== null)
      .map((id) => moveById.get(id))
      .filter((m): m is NonNullable<typeof m> => !!m && m.category !== "status");

    const otherMoves = activePokemon.moves
      .filter((id) => !equippedIds.has(id))
      .map((id) => moveById.get(id))
      .filter((m): m is NonNullable<typeof m> => !!m && m.category !== "status")
      .toSorted((a, b) => (b.power ?? 0) - (a.power ?? 0));

    return [...equippedMoves, ...otherMoves];
  }, [activePokemon, ongoing.moves]);

  const [selectedMoveIdentifier, setSelectedMoveIdentifier] = useState<string | null>(null);

  const effectiveMoveIdentifier = useMemo(() => {
    if (
      selectedMoveIdentifier &&
      availableMoves.some((m) => m.identifier === selectedMoveIdentifier)
    ) {
      return selectedMoveIdentifier;
    }
    return availableMoves[0]?.identifier ?? "";
  }, [availableMoves, selectedMoveIdentifier]);

  // 仮想敵ポケモン
  const [opponentIdentifier, setOpponentIdentifier] = useState<string>("incineroar");
  const opponentPokemon = useMemo(() => {
    return (
      championsPokemonList.find((p) => p.identifier === opponentIdentifier) ??
      championsPokemonList[0]
    );
  }, [opponentIdentifier]);

  // 仮想敵の耐久設定
  const [opponentHpEv, setOpponentHpEv] = useState<number>(32);
  const [opponentDefEv, setOpponentDefEv] = useState<number>(0);
  const [opponentDefNatureBoost, setOpponentDefNatureBoost] = useState<boolean>(false);
  const [opponentItem, setOpponentItem] = useState<string | null>(null);

  // 倒しライン（目標確定数 & 撃破確率）
  const [targetHits, setTargetHits] = useState<1 | 2>(1);
  const [minKoRate, setMinKoRate] = useState<number>(1.0);

  // 環境設定
  const [weather] = useState<Weather>("none");
  const [terrain] = useState<Terrain>("none");
  const [isDoubles, setIsDoubles] = useState<boolean>(true);
  const [reflect, setReflect] = useState<boolean>(false);
  const [lightScreen, setLightScreen] = useState<boolean>(false);
  const [auroraVeil, setAuroraVeil] = useState<boolean>(false);

  // 最適化計算結果
  const [calcResult, setCalcResult] = useState<OffenseOptimizationResult | null>(null);
  const [currentStatus, setCurrentStatus] = useState<OffenseCandidate | null>(null);
  const [isCalculating, setIsCalculating] = useState<boolean>(false);

  useEffect(() => {
    if (!open || !opponentPokemon || !effectiveMoveIdentifier) {
      return;
    }

    const moveObj = moveByIdentifier.get(effectiveMoveIdentifier);
    if (!moveObj) return;

    const isPhysical = moveObj.category === "physical";
    const defNatureObj: Record<string, number> = {};
    if (opponentDefNatureBoost) {
      defNatureObj[isPhysical ? "def" : "spd"] = 1.1;
    }

    const attackerItemIdentifier =
      ongoing.item !== null ? (itemById.get(ongoing.item)?.identifier ?? null) : null;
    const attackerAbilityIdentifier =
      displayedAbilityId !== null
        ? (abilityById.get(displayedAbilityId)?.identifier ?? null)
        : null;

    const defenderMaxHp = calcHp(opponentPokemon.status[0], opponentHpEv);

    const estimatedStat: OffenseStatKey =
      effectiveMoveIdentifier === "body-press" ? "def" : isPhysical ? "atk" : "spa";
    const currentStatEv = ongoing.evs?.[estimatedStat] ?? 0;
    const availablePool = currentStatEv + remainingEvs;

    const ctx: OffenseTuningContext = {
      attackerBase: {
        identifier: activePokemon.identifier,
        move: effectiveMoveIdentifier,
        nature: ongoing.nature ?? {},
        baseStats: {
          atk: activePokemon.status[1],
          def: activePokemon.status[2],
          spa: activePokemon.status[3],
        },
        item: attackerItemIdentifier,
        ability: attackerAbilityIdentifier,
      },
      defender: {
        identifier: opponentPokemon.identifier,
        move: null,
        ability: opponentPokemon.abilities[0]
          ? typeof opponentPokemon.abilities[0] === "string"
            ? opponentPokemon.abilities[0]
            : null
          : null,
        item: opponentItem,
        boosts: {},
        evHp: opponentHpEv,
        evAtk: 0,
        evDef: isPhysical ? opponentDefEv : 0,
        evSpa: 0,
        evSpd: !isPhysical ? opponentDefEv : 0,
        evSpe: 0,
        hpPercent: 100,
        conditions: {},
        moveConditions: {},
        itemConditions: {},
        natures: defNatureObj,
      },
      defenderMaxHp,
      environment: {
        weather,
        terrain,
        isDoubles,
        screens: { reflect, lightScreen, auroraVeil },
        isCrit: false,
      },
      availablePool,
      options: {
        targetHits,
        minKoRate,
      },
    };

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setIsCalculating(true);
    });

    void (async () => {
      try {
        const res = await optimizeOffense(ctx);
        if (cancelled) return;
        setCalcResult(res);

        const actualCurrentEv = ongoing.evs?.[res.targetStat] ?? 0;
        const curCandidate = await evaluateOffenseAtEv(
          ctx,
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
    opponentPokemon,
    effectiveMoveIdentifier,
    opponentHpEv,
    opponentDefEv,
    opponentDefNatureBoost,
    opponentItem,
    targetHits,
    minKoRate,
    weather,
    terrain,
    isDoubles,
    reflect,
    lightScreen,
    auroraVeil,
    ongoing,
    activePokemon,
    displayedAbilityId,
    remainingEvs,
  ]);

  const candidateToShow = calcResult?.best ?? calcResult?.fallback ?? null;
  const targetStat = calcResult?.targetStat ?? "atk";
  const statShort = STAT_SHORT_LABEL[targetStat];
  const currentStatEv = ongoing.evs?.[targetStat] ?? 0;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{
        paper: {
          sx: {
            borderRadius: 3,
            p: 1,
          },
        },
      }}
    >
      <DialogTitle sx={{ pb: 1, fontWeight: 700 }}>
        {t("teamBuilder.offenseModalTitle")}
      </DialogTitle>

      <DialogContent dividers sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
        {/* 1. 自分の使用する技 & 仮想敵ポケモン */}
        <Stack spacing={2}>
          <FormControl size="small" fullWidth>
            <InputLabel id="offense-move-label">{t("teamBuilder.offenseMove")}</InputLabel>
            <Select
              labelId="offense-move-label"
              value={effectiveMoveIdentifier}
              label={t("teamBuilder.offenseMove")}
              onChange={(e) => setSelectedMoveIdentifier(e.target.value)}
            >
              {availableMoves.map((m) => (
                <MenuItem key={m.id} value={m.identifier}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <Avatar src={typeIcon(m.type)} sx={{ width: 18, height: 18 }} />
                    <Typography sx={{ fontSize: "0.875rem" }}>
                      {t(`moves.${m.identifier}.name`)}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      ({t("teamBuilder.offenseMovePower", { power: m.power ?? "-" })})
                    </Typography>
                  </Stack>
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Autocomplete
            options={championsPokemonList}
            getOptionLabel={(option) => t(`pokemon.${option.identifier}.name`)}
            value={opponentPokemon}
            onChange={(_, val) => {
              if (val) setOpponentIdentifier(val.identifier);
            }}
            renderInput={(params) => (
              <TextField {...params} label={t("teamBuilder.offenseOpponent")} size="small" />
            )}
            renderOption={(props, option) => (
              <Box component="li" {...props} key={option.id} sx={{ display: "flex", gap: 1 }}>
                <Typography>{t(`pokemon.${option.identifier}.name`)}</Typography>
              </Box>
            )}
          />
        </Stack>

        {/* 2. 仮想敵の耐久・持ち物 */}
        <Stack spacing={1.5}>
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1.5}
            sx={{ alignItems: "center" }}
          >
            <TextField
              label={t("teamBuilder.offenseOpponentHpEv")}
              type="number"
              size="small"
              value={opponentHpEv}
              onChange={(e) => setOpponentHpEv(Math.max(0, Math.min(32, Number(e.target.value))))}
              slotProps={{ htmlInput: { min: 0, max: 32 } }}
              sx={{ width: { xs: "100%", sm: 130 } }}
            />

            <TextField
              label={t("teamBuilder.offenseOpponentDefEv")}
              type="number"
              size="small"
              value={opponentDefEv}
              onChange={(e) => setOpponentDefEv(Math.max(0, Math.min(32, Number(e.target.value))))}
              slotProps={{ htmlInput: { min: 0, max: 32 } }}
              sx={{ width: { xs: "100%", sm: 140 } }}
            />

            <FormControlLabel
              control={
                <Switch
                  checked={opponentDefNatureBoost}
                  onChange={(e) => setOpponentDefNatureBoost(e.target.checked)}
                  size="small"
                />
              }
              label={
                <Typography variant="body2">{t("teamBuilder.offenseDefNature")} (1.1x)</Typography>
              }
            />
          </Stack>

          <FormControl size="small" fullWidth>
            <InputLabel>{t("teamBuilder.survivalItem")}</InputLabel>
            <Select
              value={opponentItem ?? "none"}
              label={t("teamBuilder.survivalItem")}
              onChange={(e) => setOpponentItem(e.target.value === "none" ? null : e.target.value)}
            >
              <MenuItem value="none">{t("teamBuilder.noItem")}</MenuItem>
              <MenuItem value="assault-vest">{t("items.assault-vest.name")} (1.5x)</MenuItem>
              <MenuItem value="sitrus-berry">{t("items.sitrus-berry.name")} (25%)</MenuItem>
            </Select>
          </FormControl>
        </Stack>

        {/* 3. 倒しライン（確定数 & 撃破確率） */}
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
            <InputLabel>{t("teamBuilder.offenseTarget")}</InputLabel>
            <Select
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

        {/* 4. 環境設定 (ダブル、相手側の壁) */}
        <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", gap: 1 }}>
          <Chip
            label={t("teamBuilder.survivalDoubles")}
            color={isDoubles ? "primary" : "default"}
            variant={isDoubles ? "filled" : "outlined"}
            size="small"
            clickable
            onClick={() => setIsDoubles(!isDoubles)}
          />
          <Chip
            label={t("teamBuilder.survivalReflect")}
            color={reflect ? "info" : "default"}
            variant={reflect ? "filled" : "outlined"}
            size="small"
            clickable
            onClick={() => setReflect(!reflect)}
          />
          <Chip
            label={t("teamBuilder.survivalLightScreen")}
            color={lightScreen ? "info" : "default"}
            variant={lightScreen ? "filled" : "outlined"}
            size="small"
            clickable
            onClick={() => setLightScreen(!lightScreen)}
          />
          <Chip
            label={t("teamBuilder.survivalAuroraVeil")}
            color={auroraVeil ? "info" : "default"}
            variant={auroraVeil ? "filled" : "outlined"}
            size="small"
            clickable
            onClick={() => setAuroraVeil(!auroraVeil)}
          />
        </Stack>

        <Divider />

        {/* 5. 最適化計算結果のプレビュー */}
        {isCalculating && <LinearProgress />}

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

              {/* 1. 調整後の目標配分 */}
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

              {/* 2. 現在の配分での状況 */}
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

      <DialogActions sx={{ px: 3, pb: 2 }}>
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
