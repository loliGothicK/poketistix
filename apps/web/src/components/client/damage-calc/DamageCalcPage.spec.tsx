import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material";
import { I18nextProvider } from "react-i18next";
import i18n from "i18next";
import DamageCalcPage from "./DamageCalcPage";

let mockIsMobile = false;

vi.mock("@mui/material", async () => {
  const actual = await vi.importActual<typeof import("@mui/material")>("@mui/material");
  return {
    ...actual,
    useMediaQuery: () => mockIsMobile,
  };
});

vi.mock("@/lib/damage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/damage")>("@/lib/damage");
  return {
    ...actual,
    preloadDamageEngine: vi.fn(),
  };
});

vi.mock("@/hooks/useBoxData", () => ({
  useBoxData: () => ({
    box: [],
    isLoading: false,
    isError: false,
    saveToBox: vi.fn(),
    updateInBox: vi.fn(),
    removeFromBox: vi.fn(),
  }),
}));

vi.mock("@/hooks/useDamageCalc", () => ({
  useDamageCalc: () => ({
    output: undefined,
    analysis: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

const resources = {
  en: {
    translation: {
      damageCalc: {
        title: "Damage Calculator",
        singles: "Singles",
        doubles: "Doubles",
        attacker: "Attacker",
        defender: "Defender",
        field: "Field",
        weather: "Weather",
        weatherSun: "Sun",
        weatherRain: "Rain",
        weatherSnow: "Snow",
        weatherSandstorm: "Sandstorm",
        terrain: "Terrain",
        terrainElectric: "Electric",
        terrainGrassy: "Grassy",
        terrainMisty: "Misty",
        terrainPsychic: "Psychic",
        fieldEffects: "Field Effects",
        fairyAura: "Fairy Aura",
        wonderRoom: "Wonder Room",
        condGravity: "Gravity",
        isCrit: "Critical Hit",
        hintSelectAttacker: "Select an attacker",
        pokemon: "Pokemon",
        selectPokemon: "Select Pokemon",
        move: "Move",
        selectMove: "Select Move",
        ability: "Ability",
        item: "Item",
        status: "Status",
        ev: "EV",
        rank: "Rank",
        hp: "HP",
        hpPercent: "HP%",
        attack: "Atk",
        defense: "Def",
        spAttack: "SpA",
        spDefense: "SpD",
        speed: "Spe",
        conditions: "Conditions",
        reflect: "Reflect",
        lightScreen: "Light Screen",
        auroraVeil: "Aurora Veil",
        burn: "Burn",
        poison: "Poison",
        helpingHand: "Helping Hand",
        charge: "Charge",
        flashFire: "Flash Fire",
        steelySpirit: "Steely Spirit",
        powerSpot: "Power Spot",
        battery: "Battery",
        flowerGift: "Flower Gift",
        electrify: "Electrify",
        tailwind: "Tailwind",
        paralysis: "Paralysis",
        powerTrick: "Power Trick",
        protect: "Protect",
        tarShot: "Tar Shot",
        loadFromBox: "Load from Box",
      },
    },
  },
};

const testI18n = i18n.createInstance();
await testI18n.init({
  lng: "en",
  fallbackLng: "en",
  resources,
});

function renderPage() {
  const theme = createTheme();
  return render(
    <I18nextProvider i18n={testI18n}>
      <ThemeProvider theme={theme}>
        <DamageCalcPage />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

function normalizeSnapshotHtml(html: string) {
  return html
    .replace(/css-[a-z0-9]+/g, "css-HASH")
    .replace(/«r[a-z0-9]+»/g, "«rID»")
    .replace(/_r_[a-z0-9]+_/g, "_r_ID_");
}

function collectInjectedCss(): string {
  return Array.from(document.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .join("\n");
}

describe("DamageCalcPage viewport baselines", () => {
  beforeEach(() => {
    mockIsMobile = false;
  });

  it("locks in mobile baseline appearance", () => {
    mockIsMobile = true;
    const { container } = renderPage();
    expect(normalizeSnapshotHtml(container.innerHTML)).toMatchSnapshot();
  });

  it("locks in desktop/tablet DOM structure baseline (excluding dynamic emotion hashes)", () => {
    mockIsMobile = false;
    const { container } = renderPage();
    expect(normalizeSnapshotHtml(container.innerHTML)).toMatchSnapshot();
  });

  it("uses 2-column grid for Attacker/Defender on iPad (md) while keeping lg single-column and xl 2-column", () => {
    mockIsMobile = false;
    renderPage();
    const css = collectInjectedCss();
    // md (900px+): side-by-side 2-column grid for Attacker & Defender
    expect(css).toMatch(
      /@media\s*\(min-width:900px\)\{[^}]*grid-template-columns:repeat\(2, minmax\(0, 1fr\)\)/,
    );
    // lg (1200px+): single-column inputs beside sticky ResultPanel
    expect(css).toMatch(
      /@media\s*\(min-width:1200px\)\{[^}]*grid-template-columns:minmax\(0, 1fr\)/,
    );
    // xl (1536px+): 2-column inputs beside sticky ResultPanel
    expect(css).toMatch(
      /@media\s*\(min-width:1536px\)\{[^}]*grid-template-columns:repeat\(2, minmax\(0, 1fr\)\)/,
    );
  });
});
