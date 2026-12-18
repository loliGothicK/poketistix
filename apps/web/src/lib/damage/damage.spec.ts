import { describe, it, expect } from "vitest";
import { calculate, preloadDamageEngine, _resetModuleForTesting } from "./engine";
import { analyze, analyzeMultiHitKO, resolveSitrusBerryConfig } from "./analysis";
import { weatherModifier, stabModifier, screenModifier, spreadModifier } from "./modifiers";
import { M } from "./types";

describe("damage engine (wasm)", () => {
  it("matches the dissertation Kyogre Water Spout example (84-99)", async () => {
    const out = await calculate({
      level: 50,
      basePower: 150,
      attack: 255,
      defense: 145,
      isPhysical: false,
      moveType: "water",
      defenderType1: "grass",
      defenderType2: "poison",
      spreadModifier: M.SPREAD,
      weatherModifier: M.WEATHER_BOOST,
      stabModifier: M.STAB,
    });
    expect(out.min).toBe(84);
    expect(out.max).toBe(99);
    expect(out.rolls).toEqual([84, 84, 85, 87, 87, 88, 90, 90, 91, 93, 93, 94, 96, 96, 97, 99]);
  });

  it("matches the dissertation Mega Rayquaza example (47-56)", async () => {
    const out = await calculate({
      level: 50,
      basePower: 120,
      attack: 232,
      defense: 109,
      isPhysical: true,
      moveType: "flying",
      defenderType1: "psychic",
      defenderType2: "ghost",
      stabModifier: M.STAB,
      finalModifiers: [M.SCREEN_DOUBLES, M.MULTISCALE, M.FRIEND_GUARD, M.LIFE_ORB],
    });
    expect(out.min).toBe(47);
    expect(out.max).toBe(56);
  });

  it("returns zero damage against an immune type", async () => {
    const out = await calculate({
      level: 50,
      basePower: 80,
      attack: 120,
      defense: 100,
      isPhysical: true,
      moveType: "normal",
      defenderType1: "ghost",
    });
    expect(out.max).toBe(0);
  });

  it("deals damage when immuneOverride is false against an immune type (e.g. Scrappy)", async () => {
    const out = await calculate({
      level: 50,
      basePower: 80,
      attack: 120,
      defense: 100,
      isPhysical: true,
      moveType: "normal",
      defenderType1: "ghost",
      immuneOverride: false,
    });
    expect(out.max).toBeGreaterThan(0);
  });

  it("safely preloads damage engine without throwing", () => {
    _resetModuleForTesting();
    expect(() => preloadDamageEngine()).not.toThrow();
  });
});

describe("modifier resolution", () => {
  it("resolves weather modifiers by move type", () => {
    expect(weatherModifier("rain", "water")).toBe(M.WEATHER_BOOST);
    expect(weatherModifier("rain", "fire")).toBe(M.WEATHER_PENALTY);
    expect(weatherModifier("sun", "fire")).toBe(M.WEATHER_BOOST);
    expect(weatherModifier("none", "water")).toBe(M.NEUTRAL);
  });

  it("resolves STAB and Adaptability", () => {
    expect(stabModifier(["water"], "water")).toBe(M.STAB);
    expect(stabModifier(["water"], "water", true)).toBe(M.STAB_ADAPTABILITY);
    expect(stabModifier(["fire"], "water")).toBe(M.NEUTRAL);
  });

  it("skips screens on crit / infiltrator", () => {
    expect(screenModifier({ reflect: true }, true, true)).toBe(M.SCREEN_DOUBLES);
    expect(screenModifier({ reflect: true }, true, false)).toBe(M.SCREEN_SINGLES);
    expect(screenModifier({ reflect: true }, true, true, { isCrit: true })).toBe(M.NEUTRAL);
    expect(screenModifier({ lightScreen: true }, true, true)).toBe(M.NEUTRAL); // physical vs LightScreen
  });

  it("resolves spread modifier", () => {
    expect(spreadModifier(true)).toBe(M.SPREAD);
    expect(spreadModifier(false)).toBe(M.NEUTRAL);
    expect(spreadModifier(true, true)).toBe(M.SPREAD_ROYAL);
  });
});

describe("analysis", () => {
  it("derives percentages and KO info", () => {
    const a = analyze({ rolls: Array(16).fill(50), min: 50, max: 50 }, 100);
    expect(a.minPercent).toBe(50);
    expect(a.maxPercent).toBe(50);
    expect(a.minHitsToKO).toBe(2);
    expect(a.maxHitsToKO).toBe(2);
    expect(a.guaranteed).toBe(true);
    expect(a.ohkoChance).toBe(0);
  });

  it("triggers Sitrus Berry between hits of a multi-hit move (e.g. Dual Wingbeat)", () => {
    // Whimsicott max HP 135 -> threshold 67, heal floor(135/4) = 33.
    // Per-hit rolls 78..94 (total 156..188): without Sitrus Berry it's a guaranteed OHKO.
    // With Sitrus Berry: hit 1 drops HP to 135 - r <= 67, heals +33, hit 2 KOs iff 2*r >= 168 (r >= 84).
    const rolls = [78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 94];
    const sitrus = resolveSitrusBerryConfig({
      maxHp: 135,
      defenderItem: "sitrus-berry",
      defenderAbility: null,
      attackerAbility: null,
      moveId: "dual-wingbeat",
    });
    expect(sitrus).toEqual({ active: true, healAmount: 33, threshold: 67 });

    const res = analyzeMultiHitKO({
      output: { rolls, min: 78, max: 94 },
      maxHp: 135,
      hits: 2,
      sitrus,
    });
    expect(res.totalMin).toBe(156);
    expect(res.totalMax).toBe(188);
    expect(res.minActionsToKO).toBe(1);
    expect(res.maxActionsToKO).toBe(2);
    // 10 rolls >= 84 out of 16
    expect(res.ohkoChance).toBe(10 / 16);
    expect(res.sitrusTriggeredInFirstAction).toBe(true);
    expect(res.sitrusActive).toBe(true);
    expect(res.sitrusHealAmount).toBe(33);
    // Min roll leaves 135 - 78 + 33 - 78 = 12 HP -> net loss 123/135 = 91.1%
    expect(res.effectiveMinPercent).toBe(91.1);
    expect(res.effectiveMaxPercent).toBe(100);
  });

  it("does not trigger Sitrus Berry if the first hit KOs directly", () => {
    const sitrus = resolveSitrusBerryConfig({
      maxHp: 135,
      defenderItem: "sitrus-berry",
      defenderAbility: null,
      attackerAbility: null,
      moveId: "dual-wingbeat",
    });
    const res = analyzeMultiHitKO({
      output: { rolls: Array(16).fill(140), min: 140, max: 140 },
      maxHp: 135,
      hits: 2,
      sitrus,
    });
    expect(res.minActionsToKO).toBe(1);
    expect(res.maxActionsToKO).toBe(1);
    expect(res.ohkoChance).toBe(1);
    expect(res.sitrusTriggeredInFirstAction).toBe(false);
  });

  it("extends single-hit 2HKO to 3HKO when Sitrus Berry triggers after turn 1", () => {
    // Max HP 200 -> threshold 100, heal 50.
    // Damage 110: turn 1 -> 90 -> heals to 140; turn 2 -> 30; turn 3 -> KO.
    const sitrus = resolveSitrusBerryConfig({
      maxHp: 200,
      defenderItem: "sitrus-berry",
      defenderAbility: null,
      attackerAbility: null,
      moveId: "earthquake",
    });
    const res = analyzeMultiHitKO({
      output: { rolls: Array(16).fill(110), min: 110, max: 110 },
      maxHp: 200,
      hits: 1,
      sitrus,
    });
    expect(res.minActionsToKO).toBe(3);
    expect(res.maxActionsToKO).toBe(3);
    // Net loss after turn 1 is 200 - 140 = 60 -> 30%
    expect(res.effectiveMinPercent).toBe(30);
    expect(res.effectiveMaxPercent).toBe(30);
  });

  it("doubles Sitrus Berry heal after flooring when defender has Ripen", () => {
    // Max HP 135 -> floor(135/4) = 33, Ripen -> 66 (not floor(135/2) = 67)
    const sitrus = resolveSitrusBerryConfig({
      maxHp: 135,
      defenderItem: "sitrus-berry",
      defenderAbility: "ripen",
      attackerAbility: null,
      moveId: "dual-wingbeat",
    });
    expect(sitrus).toEqual({ active: true, healAmount: 66, threshold: 67 });
  });

  it("suppresses Sitrus Berry for Knock Off, Bug Bite, Pluck, Unnerve, Magician, and Klutz", () => {
    for (const moveId of ["knock-off", "bug-bite", "pluck"]) {
      expect(
        resolveSitrusBerryConfig({
          maxHp: 200,
          defenderItem: "sitrus-berry",
          defenderAbility: null,
          attackerAbility: null,
          moveId,
        }).active,
      ).toBe(false);
    }
    for (const attackerAbility of ["unnerve", "magician"]) {
      expect(
        resolveSitrusBerryConfig({
          maxHp: 200,
          defenderItem: "sitrus-berry",
          defenderAbility: null,
          attackerAbility,
          moveId: "dual-wingbeat",
        }).active,
      ).toBe(false);
    }
    expect(
      resolveSitrusBerryConfig({
        maxHp: 200,
        defenderItem: "sitrus-berry",
        defenderAbility: "klutz",
        attackerAbility: null,
        moveId: "dual-wingbeat",
      }).active,
    ).toBe(false);
  });
});
