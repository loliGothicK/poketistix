import type { DamageOutput } from "./types";

/** Human-relevant summary of a damage roll set against a defender's HP. */
export type DamageAnalysis = {
  min: number;
  max: number;
  /** Percentage of the defender's max HP (rounded to one decimal). */
  minPercent: number;
  maxPercent: number;
  /** Fewest hits that can KO (using the maximum roll). */
  minHitsToKO: number;
  /** Most hits needed to KO (using the minimum roll). */
  maxHitsToKO: number;
  /** True when every roll KOs in `minHitsToKO` hits. */
  guaranteed: boolean;
  /** Probability (0–1) that a single hit KOs, over the 16 equally-likely rolls. */
  ohkoChance: number;
};

const round1 = (n: number): number => Math.round(n * 10) / 10;

const SITRUS_SUPPRESSING_MOVES = new Set(["knock-off", "bug-bite", "pluck"]);
const SITRUS_SUPPRESSING_ATTACKER_ABILITIES = new Set(["unnerve", "magician"]);

export type SitrusBerryConfig = {
  /** Whether Sitrus Berry can trigger (not suppressed by move/ability). */
  readonly active: boolean;
  /** HP restored when triggered: floor(maxHp / 4), doubled if defender has Ripen. */
  readonly healAmount: number;
  /** Trigger threshold: HP <= floor(maxHp / 2). */
  readonly threshold: number;
};

/**
 * Resolve Sitrus Berry trigger parameters for the defender.
 *
 * Mechanics (Pokémon Wiki):
 * - Triggers immediately when HP drops to <= 1/2 of max HP (including between hits
 *   of a multi-hit move), as long as HP > 0.
 * - Heals floor(maxHp / 4) HP (minimum 1). With Ripen, the floored value is doubled.
 * - Suppressed when hit by Knock Off / Bug Bite / Pluck, when the attacker has
 *   Unnerve / Magician, or when the defender has Klutz.
 */
export function resolveSitrusBerryConfig(params: {
  readonly maxHp: number;
  readonly defenderItem: string | null;
  readonly defenderAbility: string | null;
  readonly attackerAbility: string | null;
  readonly moveId: string | null;
}): SitrusBerryConfig {
  const safeHp = Math.max(1, params.maxHp);
  const threshold = Math.floor(safeHp / 2);

  if (params.defenderItem !== "sitrus-berry") {
    return { active: false, healAmount: 0, threshold };
  }
  if (params.moveId !== null && SITRUS_SUPPRESSING_MOVES.has(params.moveId)) {
    return { active: false, healAmount: 0, threshold };
  }
  if (
    params.attackerAbility !== null &&
    SITRUS_SUPPRESSING_ATTACKER_ABILITIES.has(params.attackerAbility)
  ) {
    return { active: false, healAmount: 0, threshold };
  }
  if (params.defenderAbility === "klutz") {
    return { active: false, healAmount: 0, threshold };
  }

  const baseHeal = Math.max(1, Math.floor(safeHp / 4));
  const healAmount = params.defenderAbility === "ripen" ? baseHeal * 2 : baseHeal;

  return { active: true, healAmount, threshold };
}

export type MultiHitKOAnalysis = {
  /** Raw total damage (min/max) before Sitrus Berry healing. */
  readonly totalMin: number;
  readonly totalMax: number;
  /** Raw total damage as % of defender max HP. */
  readonly totalMinPercent: number;
  readonly totalMaxPercent: number;
  /** Net HP loss % after 1 action (accounting for Sitrus Berry heal if triggered). */
  readonly effectiveMinPercent: number;
  readonly effectiveMaxPercent: number;
  /** Fewest actions (turns) needed to KO across all 16 rolls. */
  readonly minActionsToKO: number;
  /** Most actions (turns) needed to KO across all 16 rolls. */
  readonly maxActionsToKO: number;
  /** Probability (0–1) of KO in 1 action across all 16 rolls. */
  readonly ohkoChance: number;
  /** Per-roll flag indicating whether that roll KOs in 1 action. */
  readonly rollIsOhko: readonly boolean[];
  /** True if Sitrus Berry is active and triggers during the first action on at least one roll. */
  readonly sitrusTriggeredInFirstAction: boolean;
  /** True if Sitrus Berry is active (can trigger during the matchup). */
  readonly sitrusActive: boolean;
  /** Heal amount of Sitrus Berry when active (0 when inactive). */
  readonly sitrusHealAmount: number;
};

function expandHitsForRoll(
  roll: number,
  hits: number,
  hitCountAlreadyMerged: boolean,
): readonly number[] {
  if (!hitCountAlreadyMerged) {
    return Array.from({ length: hits }, () => roll);
  }
  // Triple Axel merges 20 + 40 + 60 = 120 BP into a single roll; approximate per-hit split (1:2:3).
  if (hits === 3) {
    const hit1 = Math.floor(roll / 6);
    const hit2 = Math.floor((roll * 2) / 6);
    const hit3 = roll - hit1 - hit2;
    return [hit1, hit2, hit3];
  }
  return [roll];
}

function simulateRoll(
  roll: number,
  hits: number,
  hitCountAlreadyMerged: boolean,
  maxHp: number,
  sitrus: SitrusBerryConfig,
): {
  actionsToKO: number;
  koInFirstAction: boolean;
  remainingHpAfterFirstAction: number;
  sitrusTriggeredInFirstAction: boolean;
} {
  const hitDamages = expandHitsForRoll(roll, hits, hitCountAlreadyMerged);
  const totalPerAction = hitDamages.reduce((acc, d) => acc + d, 0);

  if (totalPerAction <= 0) {
    return {
      actionsToKO: Infinity,
      koInFirstAction: false,
      remainingHpAfterFirstAction: maxHp,
      sitrusTriggeredInFirstAction: false,
    };
  }

  let hp = maxHp;
  let berryUsed = false;
  let actions = 0;
  let remainingHpAfterFirstAction = maxHp;
  let sitrusTriggeredInFirstAction = false;
  let koInFirstAction = false;

  // At most 1 berry trigger ever occurs; once used (or inactive), remaining actions are O(1).
  while (hp > 0) {
    actions += 1;
    for (const dmg of hitDamages) {
      hp -= dmg;
      if (hp <= 0) {
        hp = 0;
        break;
      }
      if (sitrus.active && !berryUsed && hp <= sitrus.threshold) {
        berryUsed = true;
        hp = Math.min(maxHp, hp + sitrus.healAmount);
        if (actions === 1) {
          sitrusTriggeredInFirstAction = true;
        }
      }
    }

    if (actions === 1) {
      remainingHpAfterFirstAction = hp;
      koInFirstAction = hp <= 0;
    }

    if (hp <= 0) {
      return {
        actionsToKO: actions,
        koInFirstAction,
        remainingHpAfterFirstAction,
        sitrusTriggeredInFirstAction,
      };
    }

    if (!sitrus.active || berryUsed) {
      return {
        actionsToKO: actions + Math.ceil(hp / totalPerAction),
        koInFirstAction,
        remainingHpAfterFirstAction,
        sitrusTriggeredInFirstAction,
      };
    }
  }

  return {
    actionsToKO: actions,
    koInFirstAction,
    remainingHpAfterFirstAction,
    sitrusTriggeredInFirstAction,
  };
}

/**
 * Analyze damage rolls with multi-hit count and optional Sitrus Berry healing.
 * Evaluates all 16 rolls individually so non-monotonic Sitrus Berry thresholds
 * (where a higher roll triggers the berry and leaves more HP) are handled accurately.
 */
export function analyzeMultiHitKO(params: {
  readonly output: DamageOutput;
  readonly maxHp: number;
  readonly hits: number;
  readonly hitCountAlreadyMerged?: boolean;
  readonly sitrus?: SitrusBerryConfig;
}): MultiHitKOAnalysis {
  const { output, maxHp, hits, hitCountAlreadyMerged = false } = params;
  const safeHp = Math.max(1, maxHp);
  const effectiveHits = Math.max(1, hits);
  const sitrus: SitrusBerryConfig = params.sitrus ?? {
    active: false,
    healAmount: 0,
    threshold: Math.floor(safeHp / 2),
  };

  const totalMin = hitCountAlreadyMerged ? output.min : output.min * effectiveHits;
  const totalMax = hitCountAlreadyMerged ? output.max : output.max * effectiveHits;
  const totalMinPercent = round1((totalMin / safeHp) * 100);
  const totalMaxPercent = round1((totalMax / safeHp) * 100);

  let minActionsToKO = Infinity;
  let maxActionsToKO = 0;
  let ohkoCount = 0;
  let effectiveMinLoss = Infinity;
  let effectiveMaxLoss = 0;
  let sitrusTriggeredInFirstAction = false;
  const rollIsOhko: boolean[] = [];

  for (const roll of output.rolls) {
    const sim = simulateRoll(roll, effectiveHits, hitCountAlreadyMerged, safeHp, sitrus);
    if (sim.actionsToKO < minActionsToKO) minActionsToKO = sim.actionsToKO;
    if (sim.actionsToKO > maxActionsToKO) maxActionsToKO = sim.actionsToKO;
    if (sim.koInFirstAction) ohkoCount += 1;
    rollIsOhko.push(sim.koInFirstAction);
    if (sim.sitrusTriggeredInFirstAction) sitrusTriggeredInFirstAction = true;

    const netLoss = safeHp - sim.remainingHpAfterFirstAction;
    if (netLoss < effectiveMinLoss) effectiveMinLoss = netLoss;
    if (netLoss > effectiveMaxLoss) effectiveMaxLoss = netLoss;
  }

  if (output.rolls.length === 0) {
    maxActionsToKO = Infinity;
    effectiveMinLoss = 0;
  }

  return {
    totalMin,
    totalMax,
    totalMinPercent,
    totalMaxPercent,
    effectiveMinPercent: sitrus.active
      ? round1((effectiveMinLoss / safeHp) * 100)
      : totalMinPercent,
    effectiveMaxPercent: sitrus.active
      ? round1((effectiveMaxLoss / safeHp) * 100)
      : totalMaxPercent,
    minActionsToKO,
    maxActionsToKO,
    ohkoChance: output.rolls.length > 0 ? ohkoCount / output.rolls.length : 0,
    rollIsOhko,
    sitrusTriggeredInFirstAction,
    sitrusActive: sitrus.active,
    sitrusHealAmount: sitrus.active ? sitrus.healAmount : 0,
  };
}

/**
 * Derive percentages and KO information from raw rolls. Pure — no wasm.
 *
 * `hitsToKO` uses the simple ceiling model (each hit deals the same roll). It
 * does not model per-hit roll variance across multi-hit sequences, which is a
 * reasonable approximation for the common "N-hit KO" display.
 */
export function analyze(output: DamageOutput, maxHp: number): DamageAnalysis {
  const { min, max, rolls } = output;
  const safeHp = Math.max(1, maxHp);

  const minHitsToKO = max > 0 ? Math.ceil(safeHp / max) : Infinity;
  const maxHitsToKO = min > 0 ? Math.ceil(safeHp / min) : Infinity;
  const ohkoCount = rolls.filter((r) => r >= safeHp).length;

  return {
    min,
    max,
    minPercent: round1((min / safeHp) * 100),
    maxPercent: round1((max / safeHp) * 100),
    minHitsToKO,
    maxHitsToKO,
    guaranteed: minHitsToKO === maxHitsToKO,
    ohkoChance: ohkoCount / rolls.length,
  };
}
