"use client";

import { Box, Stack, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import type { Weather, Terrain } from "@/lib/damage";
import { SurfaceCard } from "@/components/common/SurfaceCard";

const WEATHER_COLORS: Record<Weather, string | null> = {
  none: null,
  sun: "#f57c00",
  rain: "#1565c0",
  snow: "#4fc3f7",
  sandstorm: "#8d6e63",
};

const TERRAIN_COLORS: Record<Terrain, string | null> = {
  none: null,
  electric: "#f9a825",
  grassy: "#388e3c",
  misty: "#e91e63",
  psychic: "#7b1fa2",
};

const FIELD_EFFECT_COLORS: Record<string, string> = {
  fairyAura: "#e91e63",
  wonderRoom: "#7b1fa2",
};

export interface FieldConditionsPanelProps {
  readonly weather: Weather;
  readonly onWeatherChange: (weather: Weather) => void;
  readonly terrain: Terrain;
  readonly onTerrainChange: (terrain: Terrain) => void;
  readonly fairyAura: boolean;
  readonly onFairyAuraChange: (value: boolean) => void;
  readonly wonderRoom: boolean;
  readonly onWonderRoomChange: (value: boolean) => void;
  readonly gravity: boolean;
  readonly onGravityChange: (value: boolean) => void;
}

export function FieldConditionsPanel({
  weather,
  onWeatherChange,
  terrain,
  onTerrainChange,
  fairyAura,
  onFairyAuraChange,
  wonderRoom,
  onWonderRoomChange,
  gravity,
  onGravityChange,
}: FieldConditionsPanelProps) {
  const { t } = useTranslation();

  const weatherOptions: { value: Weather; label: string }[] = [
    { value: "sun", label: t("damageCalc.weatherSun") },
    { value: "rain", label: t("damageCalc.weatherRain") },
    { value: "snow", label: t("damageCalc.weatherSnow") },
    { value: "sandstorm", label: t("damageCalc.weatherSandstorm") },
  ];

  const terrainOptions: { value: Terrain; label: string }[] = [
    { value: "electric", label: t("damageCalc.terrainElectric") },
    { value: "grassy", label: t("damageCalc.terrainGrassy") },
    { value: "misty", label: t("damageCalc.terrainMisty") },
    { value: "psychic", label: t("damageCalc.terrainPsychic") },
  ];

  const fieldEffectOptions = [
    {
      key: "fairyAura",
      label: t("damageCalc.fairyAura"),
      active: fairyAura,
      onToggle: () => onFairyAuraChange(!fairyAura),
    },
    {
      key: "wonderRoom",
      label: t("damageCalc.wonderRoom"),
      active: wonderRoom,
      onToggle: () => onWonderRoomChange(!wonderRoom),
    },
    {
      key: "gravity",
      label: t("damageCalc.condGravity"),
      active: gravity,
      onToggle: () => onGravityChange(!gravity),
    },
  ];

  const activeColorSx = (color: string | null, active: boolean) =>
    color && active
      ? {
          px: 1.5,
          py: 0.5,
          fontSize: 12,
          lineHeight: 1.4,
          color: "#fff",
          bgcolor: color,
          borderColor: `${color} !important`,
          "&.Mui-selected": {
            color: "#fff",
            bgcolor: color,
            "&:hover": { bgcolor: color, filter: "brightness(0.9)" },
          },
        }
      : {
          px: 1.5,
          py: 0.5,
          fontSize: 12,
          lineHeight: 1.4,
        };

  return (
    <SurfaceCard sx={{ px: { xs: 2, md: 2, lg: 3 }, py: { xs: 2.5, md: 1.5, lg: 2.5 } }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1.5 }}>
        {t("damageCalc.field")}
      </Typography>

      <Stack
        direction={{ xs: "column", md: "row" }}
        spacing={2}
        sx={{ alignItems: "flex-start", flexWrap: "wrap" }}
      >
        {/* Weather */}
        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, mb: 0.75, display: "block", color: "text.secondary" }}
          >
            {t("damageCalc.weather")}
          </Typography>
          <ToggleButtonGroup
            value={weather === "none" ? null : weather}
            exclusive
            onChange={(_, v) => {
              onWeatherChange(v === null ? "none" : (v as Weather));
            }}
            size="small"
            sx={{ flexWrap: "wrap", gap: 0.5 }}
          >
            {weatherOptions.map((opt) => (
              <ToggleButton
                key={opt.value}
                value={opt.value}
                sx={activeColorSx(WEATHER_COLORS[opt.value], weather === opt.value)}
              >
                {opt.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>

        {/* Terrain */}
        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, mb: 0.75, display: "block", color: "text.secondary" }}
          >
            {t("damageCalc.terrain")}
          </Typography>
          <ToggleButtonGroup
            value={terrain === "none" ? null : terrain}
            exclusive
            onChange={(_, v) => {
              onTerrainChange(v === null ? "none" : (v as Terrain));
            }}
            size="small"
            sx={{ flexWrap: "wrap", gap: 0.5 }}
          >
            {terrainOptions.map((opt) => (
              <ToggleButton
                key={opt.value}
                value={opt.value}
                sx={activeColorSx(TERRAIN_COLORS[opt.value], terrain === opt.value)}
              >
                {opt.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>

        {/* Field Effects */}
        <Box>
          <Typography
            variant="caption"
            sx={{ fontWeight: 600, mb: 0.75, display: "block", color: "text.secondary" }}
          >
            {t("damageCalc.fieldEffects")}
          </Typography>
          <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap" }}>
            {fieldEffectOptions.map((opt) => {
              const color = FIELD_EFFECT_COLORS[opt.key];
              return (
                <ToggleButton
                  key={opt.key}
                  value={opt.key}
                  selected={opt.active}
                  onChange={opt.onToggle}
                  size="small"
                  sx={activeColorSx(color, opt.active)}
                >
                  {opt.label}
                </ToggleButton>
              );
            })}
          </Stack>
        </Box>
      </Stack>
    </SurfaceCard>
  );
}
