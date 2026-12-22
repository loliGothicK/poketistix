import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor, act } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { createTheme } from "@mui/material";
import { OffenseTuningModal } from "@/components/client/team-builder/OffenseTuningModal";
import { championsPokemonList } from "@/data/champions-pokemon";
import { optimizeOffense } from "@/data/utility/offenseCalc";
import type { TrainedPokemon } from "@/store/team/team";

vi.mock("next/image", () => ({
  default: ({
    src,
    alt = "",
    width,
    height,
  }: {
    src: string;
    alt?: string;
    width?: number;
    height?: number;
  }) => {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt} width={width} height={height} />;
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {
      exists: () => false,
      language: "en",
    },
  }),
}));

vi.mock("@/components/client/damage-calc/LoadFromBoxDialog", () => ({
  LoadFromBoxDialog: () => null,
}));

vi.mock("@/data/utility/offenseCalc", () => ({
  optimizeOffense: vi.fn().mockResolvedValue({
    achieved: true,
    targetStat: "spa",
    best: {
      targetStat: "spa",
      ev: 12,
      statValue: 141,
      koRate: 1,
      minDamage: 200,
      maxDamage: 236,
      defenderMaxHp: 200,
    },
    fallback: null,
  }),
  evaluateOffenseAtEv: vi.fn().mockResolvedValue({
    targetStat: "spa",
    ev: 0,
    statValue: 129,
    koRate: 0.5,
    minDamage: 180,
    maxDamage: 212,
    defenderMaxHp: 200,
  }),
}));

const theme = createTheme();
const charizardData = championsPokemonList.find((p) => p.identifier === "charizard")!;

const baseCharizard: TrainedPokemon = {
  boxId: "box_charizard",
  identifier: "charizard",
  slug: "charizard",
  item: null,
  ability: 66, // blaze
  gender: { fixed: false },
  nature: { plus: "spe", minus: "atk" },
  // 403: air-slash (special), 314: air-cutter (special), 187: belly-drum (status)
  moves: [403, 314, 187, null],
  evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 32 },
};

describe("OffenseTuningModal", () => {
  beforeEach(() => {
    vi.mocked(optimizeOffense).mockClear();
  });

  it("lists only learned attacking moves in the shared PokemonPanel and excludes unlearned/status moves", async () => {
    render(
      <ThemeProvider theme={theme}>
        <OffenseTuningModal
          open={true}
          onClose={vi.fn()}
          onApply={vi.fn()}
          ongoing={baseCharizard}
          activePokemon={charizardData}
          displayedAbilityId={66}
          remainingEvs={34}
        />
      </ThemeProvider>,
    );

    await screen.findByText("teamBuilder.offenseAchieved");

    const moveInput = screen.getByLabelText("damageCalc.move");
    fireEvent.mouseDown(moveInput);

    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");

    // Only the 2 learned attacking moves (air-slash, air-cutter) should be listed
    expect(options).toHaveLength(2);
    expect(within(listbox).getByText("moves.air-slash.name")).toBeTruthy();
    expect(within(listbox).getByText("moves.air-cutter.name")).toBeTruthy();

    // Learned status move (belly-drum) and unlearned attacking move (acrobatics) must not appear
    expect(within(listbox).queryByText("moves.belly-drum.name")).toBeNull();
    expect(within(listbox).queryByText("moves.acrobatics.name")).toBeNull();
  });

  it("shows empty notice and disables apply button when no attacking moves are learned", async () => {
    const statusOnlyCharizard: TrainedPokemon = {
      ...baseCharizard,
      moves: [187, null, null, null], // belly-drum only
    };

    await act(async () => {
      render(
        <ThemeProvider theme={theme}>
          <OffenseTuningModal
            open={true}
            onClose={vi.fn()}
            onApply={vi.fn()}
            ongoing={statusOnlyCharizard}
            activePokemon={charizardData}
            displayedAbilityId={66}
            remainingEvs={34}
          />
        </ThemeProvider>,
      );
    });

    expect(screen.getByText("teamBuilder.offenseNoAttackMoves")).toBeTruthy();
    const applyButton = screen.getByRole("button", {
      name: "teamBuilder.survivalApplyAdjustment",
    }) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);
  });

  it("passes shared field conditions, helping hand, and crit through ResolveContext to optimizeOffense", async () => {
    render(
      <ThemeProvider theme={theme}>
        <OffenseTuningModal
          open={true}
          onClose={vi.fn()}
          onApply={vi.fn()}
          ongoing={baseCharizard}
          activePokemon={charizardData}
          displayedAbilityId={66}
          remainingEvs={34}
        />
      </ThemeProvider>,
    );

    await screen.findByText("teamBuilder.offenseAchieved");

    // Toggle Weather (Sun), Terrain (Psychic), Field Effect (Fairy Aura), Helping Hand, Crit
    fireEvent.click(screen.getByRole("button", { name: "damageCalc.weatherSun" }));
    fireEvent.click(screen.getByRole("button", { name: "damageCalc.terrainPsychic" }));
    fireEvent.click(screen.getByRole("button", { name: "damageCalc.fairyAura" }));
    fireEvent.click(screen.getByLabelText("damageCalc.helpingHand"));
    fireEvent.click(screen.getByRole("button", { name: "damageCalc.isCrit" }));

    await waitFor(() => {
      const calls = vi.mocked(optimizeOffense).mock.calls;
      const lastCtx = calls.at(-1)?.[0];
      expect(lastCtx?.resolveContext.weather).toBe("sun");
      expect(lastCtx?.resolveContext.terrain).toBe("psychic");
      expect(lastCtx?.resolveContext.fairyAura).toBe(true);
      expect(lastCtx?.resolveContext.attacker.conditions.helpingHand).toBe(true);
      expect(lastCtx?.resolveContext.isCrit).toBe(true);
    });
  });
});
