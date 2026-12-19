import { describe, expect, it } from "vitest";
import { calcHp } from "@/data/utility/training";
import { calcKoProbability, optimizeOffense, type OffenseTuningContext } from "@/data/utility/offenseCalc";
import type { PokemonPanelState, ResolveContext } from "@/lib/damage/resolve";

function makePanel(overrides: Partial<PokemonPanelState> = {}): PokemonPanelState {
  return {
    identifier: null,
    move: null,
    ability: null,
    item: null,
    boosts: {},
    evHp: 0,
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
    ...overrides,
  };
}

function makeResolveContext(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return {
    attacker: makePanel(),
    defender: makePanel(),
    weather: "none",
    terrain: "none",
    fairyAura: false,
    wonderRoom: false,
    gravity: false,
    screens: { reflect: false, lightScreen: false, auroraVeil: false },
    isDoubles: false,
    isCrit: false,
    ...overrides,
  };
}

describe("calcKoProbability", () => {
  it("computes exact 1HKO probability over 16 rolls", () => {
    const rolls = [90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105];
    const res = calcKoProbability(rolls, 100, 1);
    expect(res.koCombinations).toBe(6);
    expect(res.totalCombinations).toBe(16);
    expect(res.koRate).toBeCloseTo(6 / 16, 6);
  });

  it("computes exact 2HKO probability over 256 roll pairs", () => {
    const rolls = Array.from({ length: 16 }, () => 50);
    expect(calcKoProbability(rolls, 100, 2).koRate).toBe(1);
    expect(calcKoProbability(rolls, 101, 2).koRate).toBe(0);
  });

  it("accounts for Sitrus Berry healing on 2HKO", () => {
    const rolls = Array.from({ length: 16 }, () => 55);
    const withoutSitrus = calcKoProbability(rolls, 100, 2);
    expect(withoutSitrus.koRate).toBe(1);

    const withSitrus = calcKoProbability(rolls, 100, 2, {
      active: true,
      healAmount: 25,
      threshold: 50,
    });
    expect(withSitrus.koRate).toBe(0);
  });
});

describe("optimizeOffense", () => {
  it("finds minimum Atk EVs for guaranteed 1HKO on a physical move", async () => {
    // Attacker: Garchomp (Atk 130, Earthquake) vs Incineroar (HP 95, Def 90, H32 B0)
    const defenderMaxHp = calcHp(95, 32);
    const ctx: OffenseTuningContext = {
      resolveContext: makeResolveContext({
        attacker: makePanel({
          identifier: "garchomp",
          move: "earthquake",
          ability: "rough-skin",
          item: "life-orb",
          natures: { atk: 1.1, spa: 0.9 },
        }),
        defender: makePanel({
          identifier: "incineroar",
          ability: "blaze",
          evHp: 32,
        }),
        weather: "sun",
        isDoubles: false,
      }),
      attackerBaseStats: { atk: 130, def: 95, spa: 80 },
      defenderMaxHp,
      availablePool: 32,
      options: {
        targetHits: 1,
        minKoRate: 1.0,
      },
    };

    const res = await optimizeOffense(ctx);
    expect(res.targetStat).toBe("atk");
    expect(res.achieved).toBe(true);
    expect(res.best).not.toBeNull();
    expect(res.best!.koRate).toBe(1);
    expect(res.best!.minDamage).toBeGreaterThanOrEqual(defenderMaxHp);
  });

  it("finds minimum SpA EVs for 2HKO and respects opponent Assault Vest", async () => {
    // Attacker: Charizard (SpA 109, Heat Wave) vs Snorlax (HP 160, SpD 110)
    const defenderMaxHp = calcHp(160, 0);
    const baseCtx: OffenseTuningContext = {
      resolveContext: makeResolveContext({
        attacker: makePanel({
          identifier: "charizard",
          move: "heat-wave",
          ability: "blaze",
          item: "choice-specs",
          natures: { spa: 1.1, atk: 0.9 },
        }),
        defender: makePanel({
          identifier: "snorlax",
          ability: "immunity",
        }),
        weather: "sun",
        isDoubles: false,
      }),
      attackerBaseStats: { atk: 84, def: 78, spa: 109 },
      defenderMaxHp,
      availablePool: 32,
      options: {
        targetHits: 2,
        minKoRate: 1.0,
      },
    };

    const withoutAv = await optimizeOffense(baseCtx);
    const withAv = await optimizeOffense({
      ...baseCtx,
      resolveContext: {
        ...baseCtx.resolveContext,
        defender: {
          ...baseCtx.resolveContext.defender,
          item: "assault-vest",
        },
      },
    });

    expect(withoutAv.targetStat).toBe("spa");
    expect(withoutAv.achieved).toBe(true);

    if (withAv.achieved) {
      expect(withAv.best!.ev).toBeGreaterThan(withoutAv.best!.ev);
    } else {
      expect(withAv.fallback).not.toBeNull();
      expect(withAv.fallback!.maxDamage).toBeLessThan(withoutAv.best!.maxDamage);
    }
  });

  it("applies attacker boosts, helpingHand, and terrain in damage optimization", async () => {
    // Attacker: Garchomp (Atk 130, Earthquake) vs Incineroar (HP 95, Def 90, H32 B32+)
    const defenderMaxHp = calcHp(95, 32);
    const baseCtx: OffenseTuningContext = {
      resolveContext: makeResolveContext({
        attacker: makePanel({
          identifier: "garchomp",
          move: "earthquake",
          ability: "rough-skin",
          natures: { atk: 1.1, spa: 0.9 },
        }),
        defender: makePanel({
          identifier: "incineroar",
          ability: "blaze",
          evHp: 32,
          evDef: 32,
          natures: { def: 1.1 },
        }),
        isDoubles: true,
      }),
      attackerBaseStats: { atk: 130, def: 95, spa: 80 },
      defenderMaxHp,
      availablePool: 32,
      options: {
        targetHits: 1,
        minKoRate: 1.0,
      },
    };

    const unboosted = await optimizeOffense(baseCtx);
    const boosted = await optimizeOffense({
      ...baseCtx,
      resolveContext: {
        ...baseCtx.resolveContext,
        attacker: {
          ...baseCtx.resolveContext.attacker,
          boosts: { atk: 2 },
        },
      },
    });
    const withHelpingHand = await optimizeOffense({
      ...baseCtx,
      resolveContext: {
        ...baseCtx.resolveContext,
        attacker: {
          ...baseCtx.resolveContext.attacker,
          conditions: { helpingHand: true },
        },
      },
    });
    const withGrassyTerrain = await optimizeOffense({
      ...baseCtx,
      resolveContext: {
        ...baseCtx.resolveContext,
        terrain: "grassy",
      },
    });

    const unboostedDmg = (unboosted.best ?? unboosted.fallback)!.maxDamage;
    const boostedDmg = (boosted.best ?? boosted.fallback)!.maxDamage;
    const helpingHandDmg = (withHelpingHand.best ?? withHelpingHand.fallback)!.maxDamage;
    const grassyDmg = (withGrassyTerrain.best ?? withGrassyTerrain.fallback)!.maxDamage;

    expect(boosted.achieved).toBe(true);
    expect(boostedDmg).toBeGreaterThan(unboostedDmg);
    expect(helpingHandDmg).toBeGreaterThan(unboostedDmg);
    // Grassy Terrain halves Earthquake damage
    expect(grassyDmg).toBeLessThan(unboostedDmg);
  });
});
