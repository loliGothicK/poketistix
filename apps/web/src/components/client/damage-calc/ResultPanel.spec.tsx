import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material";
import { I18nextProvider } from "react-i18next";
import i18n from "i18next";
import { ResultDock, ResultPanel } from "./ResultPanel";
import type { DamageCalcResult } from "./useDamageCalcPage";

const resources = {
  en: {
    translation: {
      damageCalc: {
        result: "Result",
        isCrit: "Crit",
        damageRange: "{{min}}–{{max}}",
        totalDamageRange: "Total {{min}} – {{max}}",
        hitsSuffix: "(×{{hits}} hits)",
        sitrusBerryIncluded: "w/ Sitrus Berry (+{{heal}} HP)",
        perHit: "(per hit)",
        hitCount: "Hits",
        rollsPerHit: "Damage Rolls (per hit)",
        percentRange: "({{minPercent}}%–{{maxPercent}}%)",
        ohko: "Guaranteed OHKO",
        ohkoChance: "OHKO ({{chance}}%)",
        guaranteedKO: "Guaranteed {{n}}HKO",
        possibleKO: "Possible {{n}}HKO",
        immune: "Immune",
        rolls: "Damage Rolls (16)",
        hpKO: "KO",
        hpRemaining: "Remaining",
        hpDamage: "Damage",
        hintSelectAttacker: "Select an attacker",
        hp: "HP",
        attack: "Atk",
        defense: "Def",
        spAttack: "Sp.Atk",
        spDefense: "Sp.Def",
        speed: "Spe",
      },
    },
  },
};

await i18n.init({
  lng: "en",
  fallbackLng: "en",
  resources,
});

const sampleResult: DamageCalcResult = {
  output: {
    min: 142,
    max: 168,
    rolls: [142, 144, 146, 148, 150, 152, 154, 156, 158, 160, 162, 164, 165, 166, 167, 168],
  },
  analysis: {
    min: 142,
    max: 168,
    minPercent: 85.5,
    maxPercent: 101.2,
    minHitsToKO: 1,
    maxHitsToKO: 2,
    guaranteed: false,
    ohkoChance: 1 / 16,
  },
  isLoading: false,
  isError: false,
  error: null,
  missingReason: null,
  hitCount: undefined,
  hitCountAlreadyMerged: false,
};

function renderDock(props: Partial<React.ComponentProps<typeof ResultDock>> = {}) {
  const theme = createTheme();
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={theme}>
        <ResultDock result={sampleResult} isCrit={false} onCritChange={vi.fn()} {...props} />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("ResultDock", () => {
  it("renders compact 1-line summary collapsed by default and expands rolls on click", () => {
    renderDock();

    expect(screen.getByText("142–168")).toBeDefined();
    expect(screen.getByText("(85.5%–101.2%)")).toBeDefined();
    expect(screen.getByText("OHKO (19%)")).toBeDefined();
    expect(screen.queryByText("Damage Rolls (16)")).toBeNull();

    const expandBtn = screen.getByRole("button", { name: "Result" });
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(expandBtn);
    expect(expandBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Damage Rolls (16)")).toBeDefined();
    expect(screen.getByText("168")).toBeDefined();
  });

  it("toggles Crit without expanding the details panel", () => {
    const onCritChange = vi.fn();
    renderDock({ onCritChange });

    const critBtn = screen.getByRole("button", { name: "Crit" });
    fireEvent.click(critBtn);

    expect(onCritChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText("Damage Rolls (16)")).toBeNull();
  });
});

describe("ResultPanel", () => {
  it("hides 16 damage rolls by default and reveals them when toggled", () => {
    const theme = createTheme();
    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider theme={theme}>
          <ResultPanel result={sampleResult} isCrit={false} onCritChange={vi.fn()} />
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(screen.getByText("142–168")).toBeDefined();
    expect(screen.queryByText("168")).toBeNull();

    const rollsToggle = screen.getByRole("button", { name: "Damage Rolls (16)" });
    expect(rollsToggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(rollsToggle);
    expect(rollsToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("168")).toBeDefined();
  });

  it("shows only move-relevant EVs in the summary (omits Sp.Atk/Spe/Sp.Def for physical moves)", () => {
    const theme = createTheme();
    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider theme={theme}>
          <ResultPanel
            result={sampleResult}
            isCrit={false}
            onCritChange={vi.fn()}
            summary={{
              attackerName: "rillaboom",
              defenderName: "indeedee",
              moveName: "wood-hammer",
              attackerEvs: { hp: 0, atk: 32, def: 0, spa: 32, spd: 0, spe: 32 },
              defenderEvs: { hp: 32, atk: 0, def: 32, spa: 0, spd: 20, spe: 0 },
              weather: null,
              terrain: null,
              fairyAura: false,
              wonderRoom: false,
              isDoubles: true,
              isCrit: false,
              screens: { reflect: false, lightScreen: false, auroraVeil: false },
              attackerItem: null,
              attackerConditions: {},
              defenderConditions: {},
            }}
          />
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(screen.getByText("Atk32")).toBeDefined();
    expect(screen.getByText("HP32 / Def32")).toBeDefined();
    expect(screen.queryByText(/Sp\.Atk/)).toBeNull();
    expect(screen.queryByText(/Spe32/)).toBeNull();
    expect(screen.queryByText(/Sp\.Def/)).toBeNull();
  });

  it("keeps multi-hit total damage and hits suffix in nowrap spans and reflects Sitrus Berry KO", () => {
    const theme = createTheme();
    const multiHitResult: DamageCalcResult = {
      output: {
        min: 78,
        max: 94,
        rolls: [78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 94],
      },
      analysis: {
        min: 78,
        max: 94,
        minPercent: 57.8,
        maxPercent: 69.6,
        minHitsToKO: 2,
        maxHitsToKO: 2,
        guaranteed: true,
        ohkoChance: 0,
      },
      isLoading: false,
      isError: false,
      error: null,
      missingReason: null,
      hitCount: { min: 2, max: 2 },
      hitCountAlreadyMerged: false,
      defenderMaxHp: 135,
      sitrusBerry: { active: true, healAmount: 33, threshold: 67 },
    };

    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider theme={theme}>
          <ResultPanel result={multiHitResult} isCrit={false} onCritChange={vi.fn()} />
        </ThemeProvider>
      </I18nextProvider>,
    );

    const totalEl = screen.getByText("Total 156 – 188");
    const suffixEl = screen.getByText("(×2 hits)");
    expect(getComputedStyle(totalEl).whiteSpace).toBe("nowrap");
    expect(getComputedStyle(suffixEl).whiteSpace).toBe("nowrap");
    expect(screen.getByText("w/ Sitrus Berry (+33 HP)")).toBeDefined();
    // 10/16 = 62.5% -> rounds to 63%
    expect(screen.getByText("OHKO (63%)")).toBeDefined();
  });
});
