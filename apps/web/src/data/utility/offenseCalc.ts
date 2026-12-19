import { MAX_EV_PER_STAT } from "@/store/team/lint";
import { calcStatus } from "@/data/utility/training";
import { resolveDamageInput, type ResolveContext } from "@/lib/damage/resolve";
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
  resolveContext: ResolveContext;
  attackerBaseStats: { atk: number; def: number; spa: number };
  defenderMaxHp: number;
  availablePool: number;
  options?: OffenseOptions;
}

/**
 * 16乱数から1発または2発の撃破確率を厳密に計算する (2発時はオボンのみ回復も考慮)
 */
export function calcKoProbability(
  rolls: readonly number[],
  defenderTargetHp: number,
  targetHits: 1 | 2,
  sitrusBerry?: { active: boolean; healAmount: number; threshold: number },
  defenderMaxHp: number = defenderTargetHp,
): { koCombinations: number; totalCombinations: number; koRate: number } {
  if (defenderTargetHp <= 0) {
    return { koCombinations: 16, totalCombinations: 16, koRate: 1 };
  }

  if (targetHits === 1) {
    const koCombinations = rolls.filter((dmg) => dmg >= defenderTargetHp).length;
    return {
      koCombinations,
      totalCombinations: 16,
      koRate: koCombinations / 16,
    };
  }

  let koCombinations = 0;
  for (const r1 of rolls) {
    if (r1 >= defenderTargetHp) {
      koCombinations += 16;
      continue;
    }
    let hpAfterFirst = defenderTargetHp - r1;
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

function withAttackerEv(
  resolveContext: ResolveContext,
  targetStat: OffenseStatKey,
  ev: number,
): ResolveContext {
  return {
    ...resolveContext,
    attacker: {
      ...resolveContext.attacker,
      ...(targetStat === "atk" ? { evAtk: ev } : {}),
      ...(targetStat === "spa" ? { evSpa: ev } : {}),
      ...(targetStat === "def" ? { evDef: ev } : {}),
    },
  };
}

/**
 * 技がどの攻撃ステータス (atk / spa / def) を参照するかを判定する
 */
export function detectOffenseStat(
  ctx: Omit<OffenseTuningContext, "availablePool" | "options">,
): OffenseStatKey | null {
  const probeBase = resolveDamageInput(ctx.resolveContext);
  if (!probeBase) return null;

  for (const stat of ["atk", "spa", "def"] as const) {
    const p0 = resolveDamageInput(withAttackerEv(ctx.resolveContext, stat, 0));
    const p32 = resolveDamageInput(withAttackerEv(ctx.resolveContext, stat, MAX_EV_PER_STAT));
    if (p0 && p32 && p32.attack !== p0.attack) {
      return stat;
    }
  }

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
  const resolvedCtx = withAttackerEv(ctx.resolveContext, targetStat, clampedEv);

  const damageInput = resolveDamageInput(resolvedCtx);
  if (!damageInput) return null;

  const damageOutput = await calculate(damageInput);
  const sitrus = resolveSitrusBerryConfig({
    maxHp: ctx.defenderMaxHp,
    defenderItem: ctx.resolveContext.defender.item,
    defenderAbility: ctx.resolveContext.defender.ability,
    attackerAbility: ctx.resolveContext.attacker.ability,
    moveId: ctx.resolveContext.attacker.move ?? "",
  });

  const hpPercent = ctx.resolveContext.defender.hpPercent ?? 100;
  const defenderTargetHp =
    hpPercent >= 100
      ? ctx.defenderMaxHp
      : Math.max(1, Math.floor((ctx.defenderMaxHp * hpPercent) / 100));

  const prob = calcKoProbability(
    damageOutput.rolls,
    defenderTargetHp,
    targetHits,
    sitrus,
    ctx.defenderMaxHp,
  );
  const baseStat = ctx.attackerBaseStats[targetStat];
  const natureMultiplier = ctx.resolveContext.attacker.natures?.[targetStat] ?? 1.0;
  const statValue = calcStatus(baseStat, clampedEv, natureMultiplier);

  return {
    targetStat,
    ev: clampedEv,
    statValue,
    koCombinations: prob.koCombinations,
    totalCombinations: prob.totalCombinations,
    koRate: prob.koRate,
    minDamage: damageOutput.min,
    maxDamage: damageOutput.max,
    defenderMaxHp: defenderTargetHp,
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
