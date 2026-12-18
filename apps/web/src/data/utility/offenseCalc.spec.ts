import { describe, expect, it } from "vitest";
import { calcHp } from "@/data/utility/training";
import { calcKoProbability, optimizeOffense, type OffenseTuningContext } from "@/data/utility/offenseCalc";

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
    // Max HP 100, each roll deals 55.
    // Hit 1 leaves 45 HP <= 50 (threshold), Sitrus Berry heals 25 -> 70 HP.
    // Hit 2 deals 55 < 70 -> 0% 2HKO!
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
      attackerBase: {
        identifier: "garchomp",
        move: "earthquake",
        nature: { plus: "atk", minus: "spa" },
        baseStats: { atk: 130, def: 95, spa: 80 },
        ability: "rough-skin",
        item: "life-orb",
      },
      defender: {
        identifier: "incineroar",
        move: null,
        ability: "blaze",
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
      },
      defenderMaxHp,
      environment: {
        weather: "sun",
        isDoubles: false,
      },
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
      attackerBase: {
        identifier: "charizard",
        move: "heat-wave",
        nature: { plus: "spa", minus: "atk" },
        baseStats: { atk: 84, def: 78, spa: 109 },
        ability: "blaze",
        item: "choice-specs",
      },
      defender: {
        identifier: "snorlax",
        move: null,
        ability: "immunity",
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
      },
      defenderMaxHp,
      environment: {
        weather: "sun",
        isDoubles: false,
      },
      availablePool: 32,
      options: {
        targetHits: 2,
        minKoRate: 1.0,
      },
    };

    const withoutAv = await optimizeOffense(baseCtx);
    const withAv = await optimizeOffense({
      ...baseCtx,
      defender: {
        ...baseCtx.defender,
        item: "assault-vest",
      },
    });

    expect(withoutAv.targetStat).toBe("spa");
    expect(withoutAv.achieved).toBe(true);

    // Assault Vest increases opponent's SpD by 1.5x, so it requires more EVs or fails to 2HKO
    if (withAv.achieved) {
      expect(withAv.best!.ev).toBeGreaterThan(withoutAv.best!.ev);
    } else {
      expect(withAv.fallback).not.toBeNull();
      expect(withAv.fallback!.maxDamage).toBeLessThan(withoutAv.best!.maxDamage);
    }
  });
});
