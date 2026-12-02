import { describe, it, expect } from "vitest";
import { getPokemonMoves, isMoveAllowedForPokemon, isPokemonAllowedInRegulation } from "@poketistix/data";
import { getChampionsPokemonById, getChampionsPokemonByIdentifier } from "./champions-pokemon";
import { moveByIdentifier } from "./moves";

describe("Regulation M-C Move Patches", () => {
  it("should verify Archaludon moves in M-A, M-B vs M-C", () => {
    // Archaludon: ID 1018, Mirror Coat: 243, Metal Burst: 368
    expect(isMoveAllowedForPokemon(1018, 243, "M-A")).toBe(true);
    expect(isMoveAllowedForPokemon(1018, 368, "M-A")).toBe(true);

    expect(isMoveAllowedForPokemon(1018, 243, "M-B")).toBe(true);
    expect(isMoveAllowedForPokemon(1018, 368, "M-B")).toBe(true);

    expect(isMoveAllowedForPokemon(1018, 243, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(1018, 368, "M-C")).toBe(false);

    // Archaludon should still have other moves like Flash Cannon (430)
    expect(isMoveAllowedForPokemon(1018, 430, "M-C")).toBe(true);

    const mcMoves = getPokemonMoves("archaludon", "M-C");
    expect(mcMoves).not.toContain(243);
    expect(mcMoves).not.toContain(368);
  });

  it("should verify Politoed moves in M-A, M-B vs M-C", () => {
    // Politoed: ID 186, Pound: 1
    expect(isMoveAllowedForPokemon(186, 1, "M-A")).toBe(true);
    expect(isMoveAllowedForPokemon(186, 1, "M-B")).toBe(true);
    expect(isMoveAllowedForPokemon(186, 1, "M-C")).toBe(false);

    const mcMoves = getPokemonMoves("politoed", "M-C");
    expect(mcMoves).not.toContain(1);
  });

  it("should reflect patches in getChampionsPokemonById and Identifier", () => {
    const byIdMC = getChampionsPokemonById("M-C");
    const archaludonMC = byIdMC.get(1018);
    expect(archaludonMC).toBeDefined();
    expect(archaludonMC?.moves).not.toContain(243);
    expect(archaludonMC?.moves).not.toContain(368);

    const politoedMC = byIdMC.get(186);
    expect(politoedMC).toBeDefined();
    expect(politoedMC?.moves).not.toContain(1);

    const byIdMB = getChampionsPokemonById("M-B");
    expect(byIdMB.get(1018)?.moves).toContain(243);
    expect(byIdMB.get(186)?.moves).toContain(1);

    const byIdentMC = getChampionsPokemonByIdentifier("M-C");
    expect(byIdentMC.get("archaludon")?.moves).not.toContain(243);
  });

  it("should check pokemon legality across regulations", () => {
    // Archaludon (1018) is legal in all
    expect(isPokemonAllowedInRegulation(1018, "M-A")).toBe(true);
    expect(isPokemonAllowedInRegulation(1018, "M-B")).toBe(true);
    expect(isPokemonAllowedInRegulation(1018, "M-C")).toBe(true);

    // Metagross (376) is legal in M-B and M-C, but not M-A
    expect(isPokemonAllowedInRegulation(376, "M-A")).toBe(false);
    expect(isPokemonAllowedInRegulation(376, "M-B")).toBe(true);
    expect(isPokemonAllowedInRegulation(376, "M-C")).toBe(true);

    // Baxcalibur (998), Rillaboom (812), Farfetch'd (83), Salamence (373) are legal ONLY in M-C
    expect(isPokemonAllowedInRegulation(998, "M-A")).toBe(false);
    expect(isPokemonAllowedInRegulation(998, "M-B")).toBe(false);
    expect(isPokemonAllowedInRegulation(998, "M-C")).toBe(true);

    expect(isPokemonAllowedInRegulation(812, "M-A")).toBe(false);
    expect(isPokemonAllowedInRegulation(812, "M-B")).toBe(false);
    expect(isPokemonAllowedInRegulation(812, "M-C")).toBe(true);

    expect(isPokemonAllowedInRegulation(83, "M-A")).toBe(false);
    expect(isPokemonAllowedInRegulation(83, "M-B")).toBe(false);
    expect(isPokemonAllowedInRegulation(83, "M-C")).toBe(true);

    expect(isPokemonAllowedInRegulation(373, "M-A")).toBe(false);
    expect(isPokemonAllowedInRegulation(373, "M-B")).toBe(false);
    expect(isPokemonAllowedInRegulation(373, "M-C")).toBe(true);
  });

  it("should verify inherit fields are properly resolved for mega and alternate forms", () => {
    // Venusaur Mega (10033) inherits types and moves from Venusaur (3)
    const byId = getChampionsPokemonById();
    const venusaur = byId.get(3)!;
    const venusaurMega = byId.get(10033)!;

    expect(venusaurMega).toBeDefined();
    expect(venusaurMega.species_id).toBe(3);
    expect(venusaurMega.types).toEqual(venusaur.types);
    expect(venusaurMega.moves).toEqual(venusaur.moves);
    // Abilities should NOT be inherited since Mega Venusaur has Thick Fat [47]
    expect(venusaurMega.abilities).toEqual([47]);
  });

  it("should verify Slash (163) move additions in Regulation M-C", () => {
    // Slash: 163
    // Charizard: ID 6
    expect(isMoveAllowedForPokemon(6, 163, "M-A")).toBe(false);
    expect(isMoveAllowedForPokemon(6, 163, "M-B")).toBe(false);
    expect(isMoveAllowedForPokemon(6, 163, "M-C")).toBe(true);

    // Mega Charizard X (10034) and Y (10035)
    expect(isMoveAllowedForPokemon(10034, 163, "M-C")).toBe(true);
    expect(isMoveAllowedForPokemon(10035, 163, "M-C")).toBe(true);

    // Archaludon (1018) should gain Slash while having Mirror Coat / Metal Burst removed
    expect(isMoveAllowedForPokemon(1018, 163, "M-A")).toBe(false);
    expect(isMoveAllowedForPokemon(1018, 163, "M-B")).toBe(false);
    expect(isMoveAllowedForPokemon(1018, 163, "M-C")).toBe(true);

    // Check slug and identifier lookups for M-C
    expect(getPokemonMoves("charizard", "M-C")).toContain(163);
    expect(getPokemonMoves("archaludon", "M-C")).toContain(163);
    expect(getPokemonMoves("kingambit", "M-C")).toContain(163);
    expect(getPokemonMoves("meowscarada", "M-C")).toContain(163);
    expect(getPokemonMoves("garchomp", "M-C")).toContain(163);

    // Also check via getChampionsPokemonById
    const byIdMC = getChampionsPokemonById("M-C");
    expect(byIdMC.get(6)?.moves).toContain(163);
    expect(byIdMC.get(1018)?.moves).toContain(163);
    expect(byIdMC.get(983)?.moves).toContain(163);
  });
});

describe("Regulation M-D Patches & Adjustments", () => {
  it("should cumulatively retain M-C patches in M-D", () => {
    // Archaludon retains M-C removals (243, 368) and Slash (163) addition
    expect(isMoveAllowedForPokemon(1018, 243, "M-D")).toBe(false);
    expect(isMoveAllowedForPokemon(1018, 368, "M-D")).toBe(false);
    expect(isMoveAllowedForPokemon(1018, 163, "M-D")).toBe(true);
    // Politoed retains Pound (1) removal
    expect(isMoveAllowedForPokemon(186, 1, "M-D")).toBe(false);
  });

  it("should add newly available moves in Regulation M-D", () => {
    // Psych Up (244)
    const psychUpNewInMD = [65, 121, 122, 303, 334, 351, 359, 407, 461, 479, 510, 518, 531, 563, 685, 780, 979];
    for (const id of psychUpNewInMD) {
      expect(isMoveAllowedForPokemon(id, 244, "M-C")).toBe(false);
      expect(isMoveAllowedForPokemon(id, 244, "M-D")).toBe(true);
    }
    // Rotom appliance forms (already had 244 in base pokemon.json, confirmed legal in M-D)
    for (const id of [10008, 10009, 10010, 10011, 10012]) {
      expect(isMoveAllowedForPokemon(id, 244, "M-D")).toBe(true);
    }
    // Mega forms inherit Psych Up (244)
    expect(isMoveAllowedForPokemon(10037, 244, "M-D")).toBe(true); // Mega Alakazam
    expect(isMoveAllowedForPokemon(10052, 244, "M-D")).toBe(true); // Mega Mawile
    expect(isMoveAllowedForPokemon(10057, 244, "M-D")).toBe(true); // Mega Absol
    expect(isMoveAllowedForPokemon(10307, 244, "M-D")).toBe(true); // Mega Absol Z

    // Slack Off (303): Emboar (500) + Mega Emboar (10286)
    expect(isMoveAllowedForPokemon(500, 303, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(500, 303, "M-D")).toBe(true);
    expect(isMoveAllowedForPokemon(10286, 303, "M-D")).toBe(true);

    // Roost (355): Beedrill (15) + Mega Beedrill (10090), Hydreigon (635)
    expect(isMoveAllowedForPokemon(15, 355, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(15, 355, "M-D")).toBe(true);
    expect(isMoveAllowedForPokemon(10090, 355, "M-D")).toBe(true);
    expect(isMoveAllowedForPokemon(635, 355, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(635, 355, "M-D")).toBe(true);

    // Tailwind (366): Emolga (587)
    expect(isMoveAllowedForPokemon(587, 366, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(587, 366, "M-D")).toBe(true);

    // Wonder Room (472): Umbreon (197)
    expect(isMoveAllowedForPokemon(197, 472, "M-C")).toBe(false);
    expect(isMoveAllowedForPokemon(197, 472, "M-D")).toBe(true);

    // Play Rough (583): Eeveelutions (Vaporeon, Jolteon, Flareon, Espeon, Umbreon, Leafeon, Glaceon)
    for (const id of [134, 135, 136, 196, 197, 470, 471]) {
      expect(isMoveAllowedForPokemon(id, 583, "M-C")).toBe(false);
      expect(isMoveAllowedForPokemon(id, 583, "M-D")).toBe(true);
    }
  });

  it("should reflect Reg M-D move accuracy and secondary chance adjustments", () => {
    expect(moveByIdentifier.get("screech")?.accuracy).toBe(100);
    expect(moveByIdentifier.get("rock-slide")?.accuracy).toBe(95);
    expect(moveByIdentifier.get("rock-slide")?.secondary?.chance).toBe(20);
    expect(moveByIdentifier.get("steel-wing")?.accuracy).toBe(100);
    expect(moveByIdentifier.get("metal-sound")?.accuracy).toBe(100);
    expect(moveByIdentifier.get("frost-breath")?.accuracy).toBe(100);
  });
});
