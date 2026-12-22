import { championsPokemonList } from "@/data/champions-pokemon";
import { moveById } from "@/data/moves";
import { abilityById } from "@/data/abilities";
import { describe, expect, it } from "vitest";
import { moves as enMoves } from "../../public/locales/en/translation.json";
import { moves as jaMoves } from "../../public/locales/ja/translation.json";
import { abilities as enAbilities } from "../../public/locales/en/translation.json";
import { abilities as jaAbilities } from "../../public/locales/ja/translation.json";

// 1. 安全なデータ抽出: 存在しないIDがあれば、ここで除外するか明示的にエラーにする
const moves = [...new Set(championsPokemonList.flatMap((poke) => poke.moves))].map((id) => {
  const move = moveById.get(id);
  if (!move) throw new Error(`Move ID ${id} is missing in moveById data.`);
  return move.identifier;
});

const enMoveRecord = enMoves as Record<string, { name?: string; effect?: string }>;
const jaMoveRecord = jaMoves as Record<string, { name?: string; effect?: string }>;
const enAbilityRecord = enAbilities as Record<string, { name?: string; effect?: string }>;
const jaAbilityRecord = jaAbilities as Record<string, { name?: string; effect?: string }>;

const abilities = [...new Set(championsPokemonList.flatMap((poke) => poke.abilities))].map((id) => {
  const ability = abilityById.get(id);
  if (!ability) throw new Error(`Ability ID ${id} is missing in abilityById data.`);
  return ability.identifier;
});

function findMissingFields(
  identifiers: readonly string[],
  record: Record<string, { name?: string; effect?: string }>,
): string[] {
  const missing: string[] = [];
  for (const id of identifiers) {
    const entry = record[id];
    if (!entry || !("name" in entry)) missing.push(`${id}.name`);
    if (!entry || !("effect" in entry)) missing.push(`${id}.effect`);
  }
  return missing;
}

describe("champions-pokemon translations", () => {
  it("has EN name and effect for all available moves", () => {
    expect(findMissingFields(moves, enMoveRecord)).toEqual([]);
  });

  it("has JA name and effect for all available moves", () => {
    expect(findMissingFields(moves, jaMoveRecord)).toEqual([]);
  });

  it("has EN name and effect for all available abilities", () => {
    expect(findMissingFields(abilities, enAbilityRecord)).toEqual([]);
  });

  it("has JA name and effect for all available abilities", () => {
    expect(findMissingFields(abilities, jaAbilityRecord)).toEqual([]);
  });
});
