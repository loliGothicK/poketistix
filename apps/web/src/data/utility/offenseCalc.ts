import { MAX_EV_PER_STAT } from "@/store/team/lint";
import { calcStatus } from "@/data/utility/training";
import {
  resolveDamageInput,
  type ResolveContext,
  type PokemonPanelState,
} from "@/lib/damage/resolve";
import { calculate } from "@/lib/damage/engine";
import { resolveSitrusBerryConfig } from "@/lib/damage/analysis";

export type OffenseStatKey = "atk" | "spa" | "def";

export interface OffenseOptions {
  /**
   * 目標確定数 (1 = 1発, 2 = 2発)
   * デフォルトは 1
   */
  targetHits?: 1 | 2;
  /**
   * 必要な撃破確率 (0.0 ~ 1.0)
   * 1.0 = 確定 (100%)
   * 15/16 = 93.75%
   */
  minKoRate?: number;
  /**
   * すでに振られている努力値の下限リスペクト (これ未満に削らない)
   */
  minEv?: number;
}

export interface OffenseCandidate {
  targetStat: OffenseStatKey;
  ev: number;
  statValue: number;
  koCombinations: number;
  totalCombinations: number;
  koRate: number; // 0.0 ~ 1.0
  minDamage: number;
  maxDamage: number;
  defenderMaxHp: number;
}

export interface OffenseOptimizationResult {
  /** 対象となる攻撃ステータス ("atk" | "spa" | "def") */
  targetStat: OffenseStatKey;
  /** 達成できたか */
  achieved: boolean;
  /** 最小努力値での最適解 */
  best: OffenseCandidate | null;
  /** 達成できなかった場合の最高撃破率の配分 */
  fallback: OffenseCandidate | null;
}

export interface OffenseTuningContext {
  attackerBase: {
    identifier: string;
    move: string;
    nature: { plus?: string | null; minus?: string | null };
    baseStats: { atk: number; def: number; spa: number };
    item?: string | null;
    ability?: string | null;
  };
  defender: PokemonPanelState;
  defenderMaxHp: number;
  environment: {
    weather?: ResolveContext["weather"];
    terrain?: ResolveContext["terrain"];
    isDoubles?: boolean;
    screens?: ResolveContext["screens"];
    isCrit?: boolean;
  };
  availablePool: number;
  options?: OffenseOptions;
}

/**
 * 16乱数から1発または2発の撃破確率を厳密に計算する (2発時はオボンのみ回復も考慮)
 */
export function calcKoProbability(
  rolls: readonly number[],
  defenderMaxHp: number,
  targetHits: 1 | 2,
  sitrusBerry?: { active: boolean; healAmount: number; threshold: number },
): { koCombinations: number; totalCombinations: number; koRate: number } {
  if (defenderMaxHp <= 0) {
    return { koCombinations: 16, totalCombinations: 16, koRate: 1 };
  }

  if (targetHits === 1) {
    const koCombinations = rolls.filter((dmg) => dmg >= defenderMaxHp).length;
    return {
      koCombinations,
      totalCombinations: 16,
      koRate: koCombinations / 16,
    };
  }

  let koCombinations = 0;
  for (const r1 of rolls) {
    if (r1 >= defenderMaxHp) {
      koCombinations += 16;
      continue;
    }
    let hpAfterFirst = defenderMaxHp - r1;
    if (sitrusBerry?.active && hpAfterFirst <= sitrusBerry.threshold) {
      hpAfterFirst = Math.min(defenderMaxHp, hpAfterFirst + sitrusBerry.healAmount);
    }
    for (const r2 of rolls) {
      if (r2 >= hpAfterFirst) {
        koCombinations += 1;
      }
    }
  }

  return {
    koCombinations,
    totalCombinations: 256,
    koRate: koCombinations / 256,
  };
}

function getNatureMultiplier(
  nature: { plus?: string | null; minus?: string | null },
  stat: OffenseStatKey,
): number {
  if (nature.plus === stat) return 1.1;
  if (nature.minus === stat) return 0.9;
  return 1.0;
}

function buildResolveContext(
  ctx: Omit<OffenseTuningContext, "availablePool" | "options">,
  evAtk: number,
  evSpa: number,
  evDef: number,
): ResolveContext {
  const { attackerBase, defender, environment } = ctx;
  return {
    attacker: {
      identifier: attackerBase.identifier,
      move: attackerBase.move,
      ability: attackerBase.ability ?? null,
      item: attackerBase.item ?? null,
      boosts: {},
      evHp: 0,
      evAtk,
      evDef,
      evSpa,
      evSpd: 0,
      evSpe: 0,
      hpPercent: 100,
      conditions: {},
      moveConditions: {},
      itemConditions: {},
      natures: {
        atk: getNatureMultiplier(attackerBase.nature, "atk"),
        def: getNatureMultiplier(attackerBase.nature, "def"),
        spa: getNatureMultiplier(attackerBase.nature, "spa"),
      },
    },
    defender,
    weather: environment.weather ?? "none",
    terrain: environment.terrain ?? "none",
    fairyAura: false,
    wonderRoom: false,
    gravity: false,
    screens: environment.screens ?? { reflect: false, lightScreen: false, auroraVeil: false },
    isDoubles: environment.isDoubles ?? true,
    isCrit: environment.isCrit ?? false,
  };
}

/**
 * 技がどの攻撃ステータス (atk / spa / def) を参照するかを判定する
 */
export function detectOffenseStat(
  ctx: Omit<OffenseTuningContext, "availablePool" | "options">,
): OffenseStatKey | null {
  const probe0 = resolveDamageInput(buildResolveContext(ctx, 0, 0, 0));
  if (!probe0) return null;

  const probeAtk = resolveDamageInput(buildResolveContext(ctx, 32, 0, 0));
  if (probeAtk && probeAtk.attack !== probe0.attack) return "atk";

  const probeSpa = resolveDamageInput(buildResolveContext(ctx, 0, 32, 0));
  if (probeSpa && probeSpa.attack !== probe0.attack) return "spa";

  const probeDef = resolveDamageInput(buildResolveContext(ctx, 0, 0, 32));
  if (probeDef && probeDef.attack !== probe0.attack) return "def";

  // イカサマ等の攻撃側実数値に依存しない技はデフォルト atk
  return "atk";
}

/**
 * 指定の努力値における撃破率・ダメージを評価する
 */
export async function evaluateOffenseAtEv(
  ctx: Omit<OffenseTuningContext, "availablePool" | "options">,
  targetStat: OffenseStatKey,
  ev: number,
  targetHits: 1 | 2,
): Promise<OffenseCandidate | null> {
  const clampedEv = Math.max(0, Math.min(MAX_EV_PER_STAT, ev));
  const evAtk = targetStat === "atk" ? clampedEv : 0;
  const evSpa = targetStat === "spa" ? clampedEv : 0;
  const evDef = targetStat === "def" ? clampedEv : 0;

  const damageInput = resolveDamageInput(buildResolveContext(ctx, evAtk, evSpa, evDef));
  if (!damageInput) return null;

  const damageOutput = await calculate(damageInput);
  const sitrus = resolveSitrusBerryConfig({
    maxHp: ctx.defenderMaxHp,
    defenderItem: ctx.defender.item,
    defenderAbility: ctx.defender.ability,
    attackerAbility: ctx.attackerBase.ability ?? null,
    moveId: ctx.attackerBase.move,
  });

  const prob = calcKoProbability(damageOutput.rolls, ctx.defenderMaxHp, targetHits, sitrus);
  const baseStat = ctx.attackerBase.baseStats[targetStat];
  const statValue = calcStatus(
    baseStat,
    clampedEv,
    getNatureMultiplier(ctx.attackerBase.nature, targetStat),
  );

  return {
    targetStat,
    ev: clampedEv,
    statValue,
    koCombinations: prob.koCombinations,
    totalCombinations: prob.totalCombinations,
    koRate: prob.koRate,
    minDamage: damageOutput.min,
    maxDamage: damageOutput.max,
    defenderMaxHp: ctx.defenderMaxHp,
  };
}

/**
 * 仮想敵を指定の確定数・撃破確率で倒すための最小攻撃努力値を算出する
 */
export async function optimizeOffense(
  ctx: OffenseTuningContext,
): Promise<OffenseOptimizationResult> {
  const targetHits = ctx.options?.targetHits ?? 1;
  const minKoRate = ctx.options?.minKoRate ?? 1.0;

  const targetStat = detectOffenseStat(ctx);
  if (!targetStat) {
    return { targetStat: "atk", achieved: false, best: null, fallback: null };
  }

  const maxEv = Math.max(0, Math.min(MAX_EV_PER_STAT, ctx.availablePool));
  const minEv = Math.max(0, Math.min(maxEv, ctx.options?.minEv ?? 0));

  let bestFallback: OffenseCandidate | null = null;

  for (let ev = minEv; ev <= maxEv; ev++) {
    const candidate = await evaluateOffenseAtEv(ctx, targetStat, ev, targetHits);
    if (!candidate) continue;

    if (candidate.koRate >= minKoRate - 1e-9) {
      return {
        targetStat,
        achieved: true,
        best: candidate,
        fallback: null,
      };
    }

    if (
      !bestFallback ||
      candidate.koRate > bestFallback.koRate + 1e-9 ||
      (Math.abs(candidate.koRate - bestFallback.koRate) <= 1e-9 &&
        candidate.minDamage > bestFallback.minDamage)
    ) {
      bestFallback = candidate;
    }
  }

  return {
    targetStat,
    achieved: false,
    best: null,
    fallback: bestFallback,
  };
}
