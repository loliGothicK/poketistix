"use client";

import { Box, Button, ButtonGroup, Stack, Typography, useMediaQuery } from "@mui/material";
import { useTheme, useColorScheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";
import { useEffect } from "react";
import { preloadDamageEngine } from "@/lib/damage";
import { flexRowCenter } from "@/theme/sx";
import { PokemonPanel } from "./PokemonPanel";
import { FieldConditionsPanel } from "./FieldConditionsPanel";
import { ResultDock, ResultPanel } from "./ResultPanel";
import { useDamageCalcPage } from "./useDamageCalcPage";
import { MobileDamageCalcLayout } from "./MobileDamageCalcLayout";

export default function DamageCalcPage() {
  const { t } = useTranslation();
  const theme = useTheme();
  const { mode } = useColorScheme();
  const isDark = mode === "dark";
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));

  useEffect(() => {
    preloadDamageEngine();
  }, []);

  const {
    attacker,
    defender,
    setAttacker,
    setDefender,
    weather,
    setWeather,
    terrain,
    setTerrain,
    fairyAura,
    setFairyAura,
    wonderRoom,
    setWonderRoom,
    gravity,
    setGravity,
    screens,
    setScreens,
    isDoubles,
    setIsDoubles,
    isCrit,
    setIsCrit,
    critDisabled,
    result,
  } = useDamageCalcPage();

  // Panel tint colours
  const attackerBorder = isDark ? "rgba(96,165,250,0.45)" : "rgba(21,101,192,0.35)";
  const defenderBorder = isDark ? "rgba(251,146,60,0.45)" : "rgba(194,65,12,0.35)";
  const attackerBg = isDark ? "rgba(59,130,246,0.04)" : "rgba(21,101,192,0.03)";
  const defenderBg = isDark ? "rgba(251,146,60,0.04)" : "rgba(194,65,12,0.03)";

  // Summary props for ResultPanel
  const summary = {
    attackerName: attacker.identifier,
    defenderName: defender.identifier,
    moveName: attacker.move,
    attackerEvs: {
      hp: attacker.evHp,
      atk: attacker.evAtk,
      def: attacker.evDef,
      spa: attacker.evSpa,
      spd: attacker.evSpd,
      spe: attacker.evSpe,
    },
    defenderEvs: {
      hp: defender.evHp,
      atk: defender.evAtk,
      def: defender.evDef,
      spa: defender.evSpa,
      spd: defender.evSpd,
      spe: defender.evSpe,
    },
    weather: weather !== "none" ? weather : null,
    terrain: terrain !== "none" ? terrain : null,
    fairyAura,
    wonderRoom,
    isDoubles,
    isCrit,
    screens,
    attackerItem: attacker.item,
    defenderItem: defender.item,
    attackerConditions: attacker.conditions,
    defenderConditions: defender.conditions,
  };

  // ── Mobile layout (xs/sm) ────────────────────────────────────────────────
  if (isMobile) {
    return (
      <MobileDamageCalcLayout
        attacker={attacker}
        setAttacker={setAttacker}
        defender={defender}
        setDefender={setDefender}
        weather={weather}
        setWeather={setWeather}
        terrain={terrain}
        setTerrain={setTerrain}
        fairyAura={fairyAura}
        setFairyAura={setFairyAura}
        wonderRoom={wonderRoom}
        setWonderRoom={setWonderRoom}
        screens={screens}
        setScreens={setScreens}
        isDoubles={isDoubles}
        setIsDoubles={setIsDoubles}
        isCrit={isCrit}
        setIsCrit={setIsCrit}
        result={result}
        summary={summary}
      />
    );
  }

  // ── Desktop (lg+: split pane) & Tablet / iPad (md: floating bottom ResultDock) ──
  return (
    <Box sx={{ display: "flex", flexDirection: "column", minHeight: "calc(100dvh - 68px)" }}>
      <Box
        sx={{
          flexGrow: 1,
          p: { xs: 2, md: 1.5, lg: 2.5 },
          maxWidth: 1536,
          width: "100%",
          mx: "auto",
        }}
      >
        {/* Title + Singles/Doubles toggle */}
        <Stack
          direction="row"
          sx={{ ...flexRowCenter, mb: { xs: 2.5, md: 1.5, lg: 2.5 }, gap: 2, flexWrap: "wrap" }}
        >
          <Typography variant="h5" sx={{ fontWeight: 700, flexGrow: 1 }}>
            {t("damageCalc.title")}
          </Typography>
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

        <Box
          sx={{
            display: "flex",
            flexDirection: { xs: "column", lg: "row" },
            gap: 2.5,
            alignItems: "flex-start",
          }}
        >
          {/* ── Left Column: Inputs (Attacker / Defender + Field Conditions) ── */}
          <Box
            sx={{
              flex: 1,
              minWidth: 0,
              width: "100%",
              display: "flex",
              flexDirection: "column",
              gap: { xs: 2.5, md: 1.5, lg: 2.5 },
            }}
          >
            {/* Attacker / Defender panels */}
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: {
                  xs: "minmax(0, 1fr)",
                  md: "repeat(2, minmax(0, 1fr))",
                  lg: "minmax(0, 1fr)",
                  xl: "repeat(2, minmax(0, 1fr))",
                },
                gap: { xs: 2, md: 1.5, lg: 2 },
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
                sx={{ borderColor: defenderBorder, bgcolor: defenderBg }}
              />
            </Box>

            {/* Field Conditions */}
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
          </Box>

          {/* ── Right Column (Desktop lg+): Sticky large ResultPanel ── */}
          <Box
            sx={{
              display: { xs: "none", lg: "block" },
              width: { lg: 360, xl: 400 },
              flexShrink: 0,
              position: "sticky",
              top: 20,
              maxHeight: "calc(100dvh - 108px)",
              overflowY: "auto",
            }}
          >
            <ResultPanel
              result={result}
              isCrit={isCrit}
              critDisabled={critDisabled}
              onCritChange={setIsCrit}
              summary={summary}
            />
          </Box>
        </Box>
      </Box>

      {/* ── iPad (md only): Floating Bottom Result Card (~100px, expandable for rolls) ── */}
      <Box
        sx={{
          display: { xs: "none", md: "block", lg: "none" },
          position: "sticky",
          bottom: 0,
          zIndex: theme.zIndex.appBar - 1,
          mt: "auto",
        }}
      >
        <ResultDock
          result={result}
          isCrit={isCrit}
          critDisabled={critDisabled}
          onCritChange={setIsCrit}
          summary={summary}
        />
      </Box>
    </Box>
  );
}
