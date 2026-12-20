/**
 * バトルログ（画面下部メッセージ枠・特性バナー）の OCR テキスト PBN イベントを組み立てる State Machine
 */
import {
  approxFind,
  fuzzyMatchEntity,
  normalizeOcrToken,
  similarity,
  type LocalizedEntityAlias,
} from "./ocrText";
import {
  DEFAULT_LOG_PATTERN_SETS,
  type BattleEndReason,
  type BattleLogPatternSet,
  type FieldEffect,
} from "./battleLogPatterns";
import { championsPokemonList } from "@/data/champions-pokemon";
import { itemById } from "@/data/items";
import { moveByIdentifier } from "@/data/moves";
import * as E from "fp-ts/lib/Either";
import {
  createInitialBattleState,
  validateLeadDeploy,
  validateSwitchIn,
  validateWithdraw,
  validateFaint,
  validateWeatherEnd,
  validateTerrainEnd,
  validateFieldEffectEnd,
  validateSideConditionEnd,
  validateMoveExecution,
  validateStatusInflict,
  validateStatusCure,
  validateCantMove,
  validateResidualDamage,
  type BattleState,
} from "./videoKifu/battleDomainContract";

const VALID_SPECIES_SLUGS = new Set<string>(championsPokemonList.map((p) => p.identifier));
const POKEMON_BY_ID = new Map(championsPokemonList.map((p) => [p.id, p]));
const SPECIES_ID_BY_SLUG = new Map<string, number>();
for (const p of championsPokemonList) {
  if (p.species_id !== undefined) {
    SPECIES_ID_BY_SLUG.set(p.identifier, p.species_id);
  }
}
const MEGA_BY_STONE_SLUG = new Map<
  string,
  { readonly baseSlug: string; readonly megaSlug: string }
>();
const MEGA_SLUGS_BY_SPECIES_ID = new Map<number, string[]>();
for (const p of championsPokemonList) {
  if (p.mega) {
    for (const m of p.mega) {
      const megaMon = POKEMON_BY_ID.get(m.mega_id);
      const stoneItem = itemById.get(m.stone_id);
      if (megaMon) {
        if (p.species_id !== undefined) {
          const list = MEGA_SLUGS_BY_SPECIES_ID.get(p.species_id) ?? [];
          if (!list.includes(megaMon.identifier)) {
            list.push(megaMon.identifier);
            MEGA_SLUGS_BY_SPECIES_ID.set(p.species_id, list);
          }
        }
        if (stoneItem) {
          MEGA_BY_STONE_SLUG.set(stoneItem.identifier, {
            baseSlug: p.identifier,
            megaSlug: megaMon.identifier,
          });
        }
      }
    }
  }
}

export type SlotIdent = "p1a" | "p1b" | "p2a" | "p2b";

const SLOTS: readonly SlotIdent[] = ["p1a", "p1b", "p2a", "p2b"];
const OWN_SLOTS: readonly ("p1a" | "p1b")[] = ["p1a", "p1b"];
const OPP_SLOTS: readonly SlotIdent[] = ["p2a", "p2b"];

/** 同一メッセージが表示され続けているとみなす最大間隔 */
const REPEAT_WINDOW_MS = 12_000;
/** OCR 揺らぎを許容して「同じ表示」とみなす類似度 */
const REPEAT_SIMILARITY = 0.78;
/** 固定フレーズの検出に必要な一致度 */
const PHRASE_THRESHOLD = 0.8;
/** ポケモン名の検出に必要な一致度 */
const NAME_THRESHOLD = 0.75;

export interface LogDictionaries {
  readonly species: readonly LocalizedEntityAlias[];
  readonly moves: readonly LocalizedEntityAlias[];
  readonly abilities: readonly LocalizedEntityAlias[];
  readonly items: readonly LocalizedEntityAlias[];
}

export interface BattleLogParserOptions {
  readonly myTeam: readonly { readonly identifier: string; readonly slug: string }[];
  readonly dictionaries: LogDictionaries;
  /** 相手の見せ合い 6 体（未検出の種族が現れたら末尾に追加される） */
  readonly p2Roster: string[];
  readonly p1MaxHp: (teamIdx: number) => number;
  readonly p1ItemSlug: (teamIdx: number) => string | null;
  readonly p1AbilitySlug?: (teamIdx: number) => string | null;
  readonly p1Moves?: (teamIdx: number) => readonly string[];
  readonly p1Speed?: (teamIdx: number) => number;
  readonly patternSets?: readonly BattleLogPatternSet[];
}

interface ActiveMon {
  readonly slug: string;
  readonly teamIdx: number;
  /** メッセージ内での出現を探すための正規化済み名前候補 */
  readonly names: readonly string[];
}

export interface LogEvent {
  readonly verb: string;
  args: string[];
  readonly t: number;
  readonly confidence: number;
  readonly review: boolean;
  comment?: string;
  bracket?: string;
  protectedSlots?: string[];
}

export interface SlotAction {
  readonly choice: string;
}

export interface SlotStateSnapshot {
  readonly slug: string | null;
  readonly teamIdx: number | null;
  readonly hp: string | null;
  readonly fainted: boolean;
  readonly status: string | null;
  readonly volatileStatus: Record<string, number | boolean>;
  readonly boosts: Record<string, number>;
}

export interface TurnStateSnapshot {
  readonly p1a: SlotStateSnapshot;
  readonly p1b: SlotStateSnapshot;
  readonly p2a: SlotStateSnapshot;
  readonly p2b: SlotStateSnapshot;
  readonly ownHpByTeamIdx: Record<number, string>;
  readonly oppHpBySlug: Record<string, string>;
  readonly ownMegaSlugByTeamIdx: Record<number, string>;
  readonly faintedOwnIndices: number[];
  readonly faintedOppSlugs: string[];
  readonly observedOppSlugs: string[];
}

export interface TurnRecord {
  readonly turnNumber: number;
  readonly timestampMs: number;
  readonly fieldEffects: readonly string[];
  readonly stateSnapshot: TurnStateSnapshot;
  readonly actions: [SlotAction | null, SlotAction | null];
  readonly mega: Record<"p1a" | "p1b", boolean>;
  readonly activeAtStart: Record<"p1a" | "p1b", boolean>;
  readonly events: LogEvent[];
}

const PROTECT_MOVE =
  /protect|detect|spiky-shield|kings-shield|baneful-bunker|wide-guard|quick-guard|endure/;

const RESIDUAL_DAMAGE_BRACKETS = new Set<string>([
  "sandstorm",
  "life-orb",
  "burn",
  "poison",
  "recoil",
  "crash",
  "leech-seed",
  "curse",
  "spikes",
  "stealth-rock",
  "bind",
]);

export function isMultiTargetMove(moveSlug: string): boolean {
  const move = moveByIdentifier.get(moveSlug);
  if (!move) return false;
  return (
    move.range === "all-pokemon" ||
    move.range === "all-opponents" ||
    move.range === "all-allies" ||
    move.range === "entire-field" ||
    move.range === "user's-side" ||
    move.range === "opponent's-side"
  );
}

const reverse = (s: string): string => Array.from(s).reverse().join("");

const nameVariants = (name: string): string[] => {
  const cleanForm = name
    .replace(/[（(].*?[)）]/g, "")
    .replace(/^メガ/u, "")
    .replace(/^Mega\s+/i, "")
    .trim();
  const full = normalizeOcrToken(name);
  const base = normalizeOcrToken((cleanForm.split("-")[0] ?? cleanForm) || name);
  const res = base.length >= 2 && base !== full ? [full, base] : [full];
  if (full.length >= 7) res.push(full.slice(1));
  if (base.length >= 7 && base !== full) res.push(base.slice(1));
  return res;
};

const slotIndex = (slot: "p1a" | "p1b"): 0 | 1 => (slot === "p1a" ? 0 : 1);

const TOKEN_HIKKOMETA = normalizeOcrToken("引っこめた");
const TOKEN_MODORE = normalizeOcrToken("戻れ");
const TOKEN_MODOTTEIKU = normalizeOcrToken("元へ戻っていく");
const TOKEN_KURIDASHI = normalizeOcrToken("繰り出し");
const TOKEN_KURIDASHITA = normalizeOcrToken("繰り出した");
const TOKEN_YUKE = normalizeOcrToken("ゆけ");
const TOKEN_IKE = normalizeOcrToken("行け");
const PROTECT_STANCE_TOKENS = [
  normalizeOcrToken("守りの体勢に入った"),
  normalizeOcrToken("りの体勢に入った"),
  normalizeOcrToken("守りの体勢に入っつた"),
  "enteredaprotectivestance",
];

export class BattleLogParser {
  private readonly options: BattleLogParserOptions;
  private readonly slots: Record<SlotIdent, ActiveMon | null> = {
    p1a: null,
    p1b: null,
    p2a: null,
    p2b: null,
  };
  private readonly fainted: Record<SlotIdent, boolean> = {
    p1a: false,
    p1b: false,
    p2a: false,
    p2b: false,
  };
  private readonly currentHp: Record<SlotIdent, string | null> = {
    p1a: null,
    p1b: null,
    p2a: null,
    p2b: null,
  };
  private readonly statusCondition: Record<SlotIdent, string | null> = {
    p1a: null,
    p1b: null,
    p2a: null,
    p2b: null,
  };
  private readonly volatileStatus: Record<SlotIdent, Record<string, number | boolean>> = {
    p1a: {},
    p1b: {},
    p2a: {},
    p2b: {},
  };
  private readonly statStages: Record<SlotIdent, Record<string, number>> = {
    p1a: {},
    p1b: {},
    p2a: {},
    p2b: {},
  };
  private readonly pendingPerishFaint = new Set<SlotIdent>();
  /** 「<X> took its attacker down with it!」 / 「<X>は 相手を 道連れにした！」直後のひんし待ち状態 */
  private pendingDestinyBondFaint: { sourceSlot: SlotIdent | null; t: number } | null = null;
  /** 自軍ポケモンごとの最新HP（キー: teamIdx 0..5, 形式: "curr/max" または "XX%"） */
  private readonly lastKnownOwnHp: Record<number, string> = {};
  /** 相手ポケモンごとの最新HP（キー: slug, 形式: "XX%"） */
  private readonly lastKnownOppHp: Record<string, string> = {};
  /** 自軍ポケモンごとの最新状態異常（キー: teamIdx 0..5, "slp", "par" 等） */
  private readonly lastKnownOwnStatus: Record<number, string | null> = {};
  /** 相手ポケモンごとの最新状態異常（キー: slug, "slp", "par" 等） */
  private readonly lastKnownOppStatus: Record<string, string | null> = {};
  private readonly megaStone: Partial<Record<SlotIdent, string>> = {};
  private readonly ownMegaSlugByTeamIdx = new Map<number, string>();
  private readonly oppMegaSlugByBase = new Map<string, string>();
  private pendingCompoundSlots: { slots: SlotIdent[]; t: number } | null = null;
  private readonly leadEvents: LogEvent[] = [];
  private readonly turns: TurnRecord[] = [];
  private weather = "None";
  private terrain = "None";
  private trickRoom = false;
  private weatherState: { kind: string; startTurn: number; maxTurns: number } | null = null;
  private terrainState: { kind: string; startTurn: number; maxTurns: number } | null = null;
  private trickRoomState: { startTurn: number; maxTurns: number } | null = null;
  /** ターン終了後の死に出しフェーズ中フラグ（死に出しで発動した天候・フィールドは次ターン開始時 5/5 から開始する） */
  private inEndOfTurnFaintReplacement = false;
  /** バトル終了メッセージから検出された終了理由（降参・時間切れ・全滅等） */
  private battleEndReason: BattleEndReason | null = null;
  private readonly sideConditions: Record<"p1" | "p2", Record<string, number>> = {
    p1: {},
    p2: {},
  };
  private readonly fieldConditions: Record<string, boolean> = {};
  private leadMs: number | null = null;
  private lastMessageKey = "";
  private lastMessageMs = Number.NEGATIVE_INFINITY;
  private lastBannerSlot: SlotIdent | null = null;
  private lastBannerAbility = "";
  private lastBannerMs = Number.NEGATIVE_INFINITY;
  private pendingWithdrawSlot: SlotIdent | null = null;
  private lastMultiTargetSlots: SlotIdent[] = [];
  private lastStatChanged = "";
  private recentHealWithoutBracket: Partial<Record<SlotIdent, LogEvent>> = {};
  private pendingHealBracket: Partial<Record<SlotIdent, string>> = {};
  private healedFromTerrainThisTurn: Partial<Record<SlotIdent, boolean>> = {};
  private pendingSideItemHeal: Partial<Record<"p1" | "p2", string>> = {};
  private pendingCrit = false;
  private recentBracketedDamage: Partial<Record<SlotIdent, { hpAfter: string; t: number }>> = {};

  private contractState: BattleState = createInitialBattleState();
  private readonly patternSets: readonly BattleLogPatternSet[];

  /** 実際に場に出た自分のポケモン（登録パーティ内インデックス, 出現順） */
  readonly observedOwnIndices: number[] = [];

  private p1Selection: number[] = [];
  private readonly faintedOwnTeamIndices = new Set<number>();
  private readonly faintedOppSlugs = new Set<string>();
  private readonly observedOppSlugs = new Set<string>();
  private readonly lockedActions = new Set<string>();

  constructor(options: BattleLogParserOptions) {
    this.options = options;
    this.patternSets = options.patternSets ?? DEFAULT_LOG_PATTERN_SETS;
  }

  setP1Selection(selection: readonly number[]): void {
    this.p1Selection = [...selection];
  }

  getP1Selection(): readonly number[] {
    return this.p1Selection;
  }

  get hasLead(): boolean {
    return this.leadMs !== null;
  }

  get leadTimestampMs(): number | null {
    return this.leadMs;
  }

  get turnCount(): number {
    return this.turns.length;
  }

  getTurns(): readonly TurnRecord[] {
    return this.turns;
  }

  getLeadEvents(): readonly LogEvent[] {
    return this.leadEvents;
  }

  hasForfeit(): boolean {
    return (
      this.battleEndReason === "forfeit" ||
      this.turns.some((t) => t.events.some((e) => e.verb === "#" && e.args.includes("forfeit")))
    );
  }

  getBattleEndReason(): BattleEndReason | null {
    return this.battleEndReason;
  }

  private computeActiveFieldEffects(turnNumber: number): string[] {
    const effects: string[] = [];

    if (this.weatherState) {
      const remaining = this.weatherState.maxTurns - (turnNumber - this.weatherState.startTurn);
      if (remaining >= 1 && remaining <= this.weatherState.maxTurns) {
        effects.push(`${this.weatherState.kind} ${remaining}/${this.weatherState.maxTurns}`);
      } else {
        this.weatherState = null;
        this.weather = "None";
      }
    }

    if (this.terrainState) {
      const remaining = this.terrainState.maxTurns - (turnNumber - this.terrainState.startTurn);
      if (remaining >= 1 && remaining <= this.terrainState.maxTurns) {
        effects.push(`${this.terrainState.kind} ${remaining}/${this.terrainState.maxTurns}`);
      } else {
        this.terrainState = null;
        this.terrain = "None";
      }
    }

    if (this.trickRoomState) {
      const remaining = this.trickRoomState.maxTurns - (turnNumber - this.trickRoomState.startTurn);
      if (remaining >= 1 && remaining <= this.trickRoomState.maxTurns) {
        effects.push(`Trick Room ${remaining}/${this.trickRoomState.maxTurns}`);
      } else {
        this.trickRoomState = null;
        this.trickRoom = false;
      }
    }

    for (const [cond, active] of Object.entries(this.fieldConditions)) {
      if (active) effects.push(cond);
    }

    return effects;
  }

  private detectWeatherExtender(weather: string): boolean {
    const itemMap: Record<string, string> = {
      Rain: "damp-rock",
      HarshSunlight: "heat-rock",
      Sandstorm: "smooth-rock",
      Snow: "icy-rock",
    };
    const needed = itemMap[weather];
    if (!needed) return false;
    for (const slot of OWN_SLOTS) {
      const mon = this.slots[slot];
      if (mon && this.options.p1ItemSlug(mon.teamIdx) === needed) return true;
    }
    return false;
  }

  private detectTerrainExtender(): boolean {
    for (const slot of OWN_SLOTS) {
      const mon = this.slots[slot];
      if (mon && this.options.p1ItemSlug(mon.teamIdx) === "terrain-extender") return true;
    }
    return false;
  }

  /** コマンド選択画面に入った（= 新しいターンが始まった）ことを通知する */
  beginTurn(timestampMs: number): void {
    this.inEndOfTurnFaintReplacement = false;
    this.pendingDestinyBondFaint = null;
    const turnNumber = this.turns.length + 1;
    this.contractState = {
      ...this.contractState,
      phase: "turn",
      turnNumber,
      turnActions: {
        actedSlots: new Set(),
        lastMove: null,
      },
    };

    // Turn 1 開始時のタイムスタンプ記録
    if (turnNumber === 1 && this.leadMs === null) {
      this.leadMs = Math.max(0, timestampMs - 5000);
    }

    const alive = (slot: "p1a" | "p1b"): boolean =>
      this.slots[slot] !== null && !this.fainted[slot];
    delete this.sideConditions.p1["wide-guard"];
    delete this.sideConditions.p2["wide-guard"];
    delete this.sideConditions.p1["quick-guard"];
    delete this.sideConditions.p2["quick-guard"];
    delete this.fieldConditions["fairy-lock"];
    for (const s of SLOTS) {
      delete this.volatileStatus[s]["follow-me"];
      delete this.volatileStatus[s]["rage-powder"];
      delete this.volatileStatus[s]["helping-hand"];
    }
    const fieldEffects = this.computeActiveFieldEffects(turnNumber);

    const snapshotSlot = (slot: SlotIdent): SlotStateSnapshot => ({
      slug: this.slots[slot]?.slug ?? null,
      teamIdx: this.slots[slot]?.teamIdx ?? null,
      hp: this.currentHp[slot],
      fainted: this.fainted[slot],
      status: this.statusCondition[slot],
      volatileStatus: { ...this.volatileStatus[slot] },
      boosts: { ...this.statStages[slot] },
    });

    const stateSnapshot: TurnStateSnapshot = {
      p1a: snapshotSlot("p1a"),
      p1b: snapshotSlot("p1b"),
      p2a: snapshotSlot("p2a"),
      p2b: snapshotSlot("p2b"),
      ownHpByTeamIdx: { ...this.lastKnownOwnHp },
      oppHpBySlug: { ...this.lastKnownOppHp },
      ownMegaSlugByTeamIdx: Object.fromEntries(this.ownMegaSlugByTeamIdx),
      faintedOwnIndices: Array.from(this.faintedOwnTeamIndices),
      faintedOppSlugs: Array.from(this.faintedOppSlugs),
      observedOppSlugs: Array.from(this.observedOppSlugs),
    };

    this.turns.push({
      turnNumber,
      timestampMs,
      fieldEffects,
      stateSnapshot,
      actions: [null, null],
      mega: { p1a: false, p1b: false },
      activeAtStart: { p1a: alive("p1a"), p1b: alive("p1b") },
      events: [],
    });
    this.recentHealWithoutBracket = {};
    this.pendingHealBracket = {};
    this.healedFromTerrainThisTurn = {};
    this.pendingSideItemHeal = {};
    this.pendingCrit = false;
    this.recentBracketedDamage = {};
  }

  /** 指定スロットの現在のポケモン識別子（種族スラッグ）を返す */
  getActiveSlotSlug(slot: SlotIdent): string | null {
    return this.slots[slot]?.slug ?? null;
  }

  /** 指定スロットの現在の登録パーティインデックスを返す */
  getActiveSlotTeamIdx(slot: SlotIdent): number | null {
    return this.slots[slot]?.teamIdx ?? null;
  }

  /** 指定スロットが現在ひんし状態かどうかを返す */
  isSlotFainted(slot: SlotIdent): boolean {
    return this.fainted[slot];
  }

  /** 指定した自軍パーティインデックスが既にひんしになっているかを返す */
  isOwnTeamIdxFainted(teamIdx: number): boolean {
    return this.faintedOwnTeamIndices.has(teamIdx);
  }

  /** 指定した自軍パーティインデックスの最後に観測された実数値HP（分子）を返す */
  getLastKnownOwnHpCurrent(teamIdx: number): number | null {
    const str = this.lastKnownOwnHp[teamIdx];
    if (!str) return null;
    const m = /^(\d+)\/(\d+)$/.exec(str);
    return m ? parseInt(m[1]!, 10) : null;
  }

  /** 指定スロットの現在のHP表記（"169/202" または "94%"）を返す */
  getCurrentSlotHp(slot: SlotIdent): string | null {
    return this.currentHp[slot];
  }

  /** 指定スロットの現在の状態異常コード（"slp", "par" 等）を返す */
  getSlotStatus(slot: SlotIdent): string | null {
    return this.statusCondition[slot];
  }

  /** 指定スロットの現在の揮発性状態（yawn 等）を返す */
  getSlotVolatileStatus(slot: SlotIdent): Record<string, number | boolean> {
    return { ...this.volatileStatus[slot] };
  }

  /** 指定スロットの現在の能力変化ステージを返す */
  getSlotBoosts(slot: SlotIdent): Record<string, number> {
    return { ...this.statStages[slot] };
  }

  /** 現在の天候を返す */
  getWeather(): string {
    return this.weather;
  }

  /** 現在のフィールドを返す */
  getTerrain(): string {
    return this.terrain;
  }

  /** 指定陣営の場の状態（リフレクター、おいかぜ、ステルスロック等）を返す */
  getSideConditions(side: "p1" | "p2"): Record<string, number> {
    return { ...this.sideConditions[side] };
  }

  /** 場の全体状態（じゅうりょく、ワンダールーム、マジックルーム等）を返す */
  getFieldConditions(): Record<string, boolean> {
    return { ...this.fieldConditions };
  }

  /** コマンド選択時などHUD静止時に最新HPを同期する（イベントは発行しない） */
  reconcileSlotHp(slot: SlotIdent, hpStr: string): void {
    const mon = this.slots[slot];
    if (!mon) return;
    const formatted = this.formatHp(slot, hpStr);
    if (!formatted) return;
    this.currentHp[slot] = formatted;
    if (slot.startsWith("p1")) {
      this.lastKnownOwnHp[mon.teamIdx] = formatted;
    } else {
      this.lastKnownOppHp[mon.slug] = formatted;
    }
  }

  /** 技選択UIで選択された技を記録する（ひるみ等で不発になっても `@cmd` に残るようにする） */
  setDeclaredMove(slot: "p1a" | "p1b", moveSlug: string, locked = false): void {
    const turn = this.currentTurn();
    if (!turn) return;
    if (locked) {
      this.lockedActions.add(`${turn.turnNumber}:${slot}`);
      const idx = slotIndex(slot);
      turn.actions[idx] = { choice: moveSlug };
      return;
    }
    if (this.lockedActions.has(`${turn.turnNumber}:${slot}`)) return;
    if (turn.events.some((e) => (e.verb === "move" || e.verb === "switch") && e.args[0] === slot)) {
      return;
    }
    const idx = slotIndex(slot);
    turn.actions[idx] = { choice: moveSlug };
  }

  /** 特性バナー（`<Pokémon>'s <Ability>`）の OCR 結果を投入する */
  feedBanner(raw: string, side: "p1" | "p2", timestampMs: number): boolean {
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => normalizeOcrToken(l).length >= 3);
    const text = raw.replace(/\s+/g, " ").trim();
    if (normalizeOcrToken(text).length < 5) return false;

    const partsEn = /^(.*?)(?:['’]?s)\s+(\S.*)$/iu.exec(text);
    const partsJa = /^(?:相手の\s*)?(.*?)(?:の)\s*(\S.*)$/u.exec(text);
    const parts = partsEn ?? partsJa;
    const ownerPart = parts?.[1] ?? lines[0] ?? text;
    const bannerPart =
      (parts?.[2] && normalizeOcrToken(parts[2]).length >= 3 ? parts[2] : null) ??
      (lines.length >= 2 ? lines[lines.length - 1] : null) ??
      parts?.[2] ??
      "";

    // 1. 特性（ability）との照合
    let ability = bannerPart
      ? fuzzyMatchEntity(bannerPart, this.options.dictionaries.abilities)
      : null;
    if (!ability || ability.confidence < 75) {
      const matchFull = fuzzyMatchEntity(text, this.options.dictionaries.abilities);
      if (matchFull && matchFull.confidence >= 75) {
        ability = matchFull;
      }
    }

    // 2. アイテム（item: たべのこし等の発動ダイアログ）との照合
    // ※ メガストーン（〜ナイト / *-ite）は発動バナーを出さないため除外（種族名部分の誤一致防止）
    let item = bannerPart ? fuzzyMatchEntity(bannerPart, this.options.dictionaries.items) : null;
    if (!item || item.confidence < 75) {
      const matchFull = fuzzyMatchEntity(text, this.options.dictionaries.items);
      if (matchFull && matchFull.confidence >= 75) {
        item = matchFull;
      }
    }
    if (item && /(?:ite|ite-[xyz])$/.test(item.slug)) {
      item = null;
    }

    const candidates = side === "p1" ? OWN_SLOTS : OPP_SLOTS;
    const matched = this.resolveSlots(normalizeOcrToken(ownerPart), candidates);
    const slot: SlotIdent | undefined = matched[0];
    if (!slot) return false;

    let isItem = Boolean(
      item && item.confidence >= 70 && (!ability || item.confidence > ability.confidence),
    );
    let isAbility = Boolean(ability && ability.confidence >= 70 && !isItem);

    if (!isAbility && !isItem && side === "p1") {
      const mon = this.slots[slot];
      if (mon) {
        const knownAbSlug = this.options.p1AbilitySlug?.(mon.teamIdx);
        const knownItemSlug = this.options.p1ItemSlug(mon.teamIdx);
        if (knownAbSlug) {
          const abEntries = this.options.dictionaries.abilities.filter(
            (a) => a.slug === knownAbSlug,
          );
          const abMatch =
            (bannerPart ? fuzzyMatchEntity(bannerPart, abEntries) : null) ??
            fuzzyMatchEntity(text, abEntries);
          if (abMatch && abMatch.confidence >= 55) {
            ability = abMatch;
            isAbility = true;
          }
        }
        if (!isAbility && knownItemSlug) {
          const itEntries = this.options.dictionaries.items.filter(
            (it) => it.slug === knownItemSlug,
          );
          const itMatch =
            (bannerPart ? fuzzyMatchEntity(bannerPart, itEntries) : null) ??
            fuzzyMatchEntity(text, itEntries);
          if (itMatch && itMatch.confidence >= 55) {
            item = itMatch;
            isItem = true;
          }
        }
      }
    }

    if (!isAbility && !isItem) return false;
    const entitySlug = isItem ? item!.slug : ability!.slug;

    if (
      slot === this.lastBannerSlot &&
      entitySlug === this.lastBannerAbility &&
      timestampMs - this.lastBannerMs <= 6_000
    ) {
      this.lastBannerMs = timestampMs;
      return false;
    }
    this.lastBannerSlot = slot;
    this.lastBannerAbility = entitySlug;
    this.lastBannerMs = timestampMs;

    if (isItem) {
      const currentSlot = this.contractState.slots[slot];
      if (currentSlot.kind === "active") {
        this.contractState = {
          ...this.contractState,
          slots: {
            ...this.contractState.slots,
            [slot]: {
              ...currentSlot,
              mon: { ...currentSlot.mon, itemSlug: entitySlug },
            },
          },
        };
      }
      const isHealItem =
        entitySlug === "leftovers" ||
        entitySlug === "sitrus-berry" ||
        entitySlug === "oran-berry" ||
        entitySlug === "shell-bell";
      if (isHealItem) {
        this.pendingHealBracket[slot] = entitySlug;
      } else {
        if (entitySlug === "focus-sash") {
          const mon = this.slots[slot];
          const sashHp =
            slot.startsWith("p1") && mon ? `1/${this.options.p1MaxHp(mon.teamIdx)}` : "1%";
          this.currentHp[slot] = sashHp;
          if (mon) {
            if (slot.startsWith("p1")) this.lastKnownOwnHp[mon.teamIdx] = sashHp;
            else this.lastKnownOppHp[mon.slug] = sashHp;
          }
        }
        this.emit("item", [slot, entitySlug], timestampMs, item!.confidence / 100, {
          review: item!.confidence < 80,
        });
      }
    } else {
      this.emit("ability", [slot, ability!.slug], timestampMs, ability!.confidence / 100, {
        review: ability!.confidence < 80,
      });
    }
    this.lastMessageKey = "";
    return true;
  }

  /** 次のメッセージ処理前に保留中のHUDダメージを確定すべきかを判定する */
  shouldFlushPendingDamages(raw: string): boolean {
    const text = raw.replace(/\s+/g, " ").trim();
    const key = normalizeOcrToken(text);
    if (key.length < 4) return false;
    return this.patternSets.some(
      (p) =>
        p.matchMoveUsed(text, key) !== null ||
        p.matchWithdraw(text, key) ||
        p.matchSentOut(text, key) !== null ||
        p.matchGo(text, key) !== null ||
        p.faintedPhrases.some((ph) => approxFind(key, ph).score >= 0.85) ||
        p.residualDamagePhrases.some(
          (r) =>
            (r.effect === "recoil" || r.phrase === "vebs") &&
            approxFind(key, r.phrase).score >= 0.75,
        ),
    );
  }

  /** メッセージ枠の OCR 結果を投入する */
  feedMessage(raw: string, timestampMs: number): boolean {
    const text = raw.replace(/\s+/g, " ").trim();
    const key = normalizeOcrToken(text);
    if (key.length < 4) return false;

    const events = this.currentEvents();
    let abilityCount = 0;
    for (let idx = events.length - 1; idx >= 0; idx--) {
      const ev = events[idx]!;
      if (ev.verb === "ability") abilityCount++;
      else break;
    }
    const detectedStats: string[] = [];
    for (const p of this.patternSets) {
      for (const { words, stat } of p.statWords) {
        if (words.some((w) => approxFind(key, w).score >= 0.82) && !detectedStats.includes(stat)) {
          detectedStats.push(stat);
        }
      }
    }
    const isStatChange = detectedStats.length > 0;
    const isHeal = this.patternSets.some((p) =>
      p.healPhrases.some((h) => approxFind(key, h.phrase).score >= 0.75),
    );
    const isResidualDamage = this.patternSets.some((p) =>
      p.residualDamagePhrases.some(
        (r) =>
          approxFind(key, r.phrase).score >= 0.75 &&
          (!r.mustInclude || approxFind(key, r.mustInclude).score >= 0.7),
      ),
    );
    const isPerishCount = this.patternSets.some((p) => p.matchPerishCount(text) !== null);
    const isStatus = this.patternSets.some((p) =>
      p.statusPhrases.some(
        (s) =>
          approxFind(key, s.phrase).score >= 0.75 &&
          (!s.mustInclude || approxFind(key, s.mustInclude).score >= 0.7),
      ),
    );
    const isCure = this.patternSets.some((p) =>
      p.curePhrases.some((c) => approxFind(key, c.phrase).score >= 0.75),
    );
    const isMultiTargetEvent =
      isStatChange || isHeal || isResidualDamage || isPerishCount || isStatus || isCure;
    const resolvedSlots = isMultiTargetEvent ? this.resolveSlots(key) : [];
    const isDifferentTarget =
      isMultiTargetEvent &&
      resolvedSlots.length > 0 &&
      !resolvedSlots.every((s) => this.lastMultiTargetSlots.includes(s));
    const statsKey = detectedStats.join(",");
    const isDifferentStat = isStatChange && statsKey !== this.lastStatChanged;

    const allowDuplicate =
      (abilityCount >= 2 && isStatChange && timestampMs - this.lastMessageMs >= 800) ||
      isDifferentTarget ||
      isDifferentStat;

    const sameDisplay =
      !allowDuplicate &&
      timestampMs - this.lastMessageMs <= REPEAT_WINDOW_MS &&
      similarity(key, this.lastMessageKey) >= REPEAT_SIMILARITY;
    if (sameDisplay) return false;

    const handled =
      this.onForfeit(text, key, timestampMs) ||
      this.onPerishCount(text, timestampMs) ||
      this.onPerishStart(text, key, timestampMs) ||
      this.onDestinyBondTrigger(text, key, timestampMs) ||
      this.onWithdrawn(text) ||
      this.onSentOut(text, timestampMs) ||
      this.onGo(text, timestampMs) ||
      this.onMegaReaction(text, key, timestampMs) ||
      this.onMegaEvolved(text, key, timestampMs) ||
      this.onReadyToHelp(key, timestampMs) ||
      this.onProtected(key, timestampMs) ||
      this.onMoveOutcome(key, timestampMs) ||
      this.onSideCondition(key, timestampMs) ||
      this.onStatChange(key, timestampMs) ||
      this.onFieldChange(key, timestampMs) ||
      this.onSpecialMoveEffect(key, timestampMs) ||
      this.onStatReset(key, timestampMs) ||
      (!isHeal && this.onItemMessage(key, timestampMs)) ||
      this.onCure(key, timestampMs) ||
      this.onStatus(key, timestampMs) ||
      this.onCantMove(key, timestampMs) ||
      this.onCriticalHit(key, timestampMs) ||
      this.onEffectiveness(key, timestampMs) ||
      this.onResidualDamage(text, key, timestampMs) ||
      this.onFainted(key, timestampMs) ||
      this.onHeal(text, key, timestampMs) ||
      this.onMoveUsed(text, timestampMs);

    if (handled) {
      this.lastMessageMs = timestampMs;
      this.lastMessageKey = key;
      if (isMultiTargetEvent && resolvedSlots.length > 0) {
        this.lastMultiTargetSlots = resolvedSlots;
      }
      if (isStatChange) {
        this.lastStatChanged = statsKey;
      }
      this.pendingCompoundSlots = null;
    } else if (/と|and/i.test(text)) {
      const compSlots = this.resolveSlots(key);
      if (compSlots.length >= 2) {
        this.pendingCompoundSlots = { slots: compSlots, t: timestampMs };
      }
    }
    return handled;
  }

  /** PBN の `@lead` / `@turn` ブロック行を返す */
  render(customTurns?: readonly TurnRecord[]): string[] {
    const lines: string[] = [];
    if (this.leadEvents.length > 0) {
      lines.push(`@lead @t=${this.leadMs ?? this.leadEvents[0]?.t ?? 0}ms`);
      lines.push(...this.renderTurnEvents(this.leadEvents));
      lines.push("");
    }
    const turnsToRender = customTurns ?? this.turns;
    for (const turn of turnsToRender) {
      lines.push(`@turn ${turn.turnNumber} @t=${turn.timestampMs}ms`);
      if (turn.fieldEffects.length > 0) {
        lines.push(`  @field ${turn.fieldEffects.join(" | ")}`);
      }
      lines.push(...this.renderTurnState(turn.stateSnapshot));
      lines.push(
        `  @cmd p1a: ${this.renderChoice(turn, "p1a")} | p1b: ${this.renderChoice(turn, "p1b")}`,
      );
      lines.push(...this.renderTurnEvents(turn.events));
      lines.push("");
    }
    if (turnsToRender.length > 0 && !this.hasForfeit()) {
      lines.push(`  ${this.formatBattleEndComment(turnsToRender)}`);
    }
    return lines;
  }

  private formatBattleEndComment(turns: readonly TurnRecord[]): string {
    if (this.battleEndReason === "opp-timeout") {
      return "# the battle has ended due to the opposing player's time running out";
    }
    if (this.battleEndReason === "own-timeout") {
      return "# the battle has ended due to your time running out";
    }
    if (this.battleEndReason === "total-timeout") {
      return "# the battle has ended due to time running out";
    }
    const lastTurn = turns[turns.length - 1];
    const hasFaintOnLastTurn = Boolean(lastTurn?.events.some((e) => e.verb === "faint"));
    if (this.battleEndReason === "ko" || hasFaintOnLastTurn) {
      return "# the battle has ended due to all pokemon fainting";
    }
    return "# the battle has ended";
  }

  private renderTurnState(snap: TurnStateSnapshot): string[] {
    const formatMon = (
      slug: string,
      hpStr: string | null,
      isFainted: boolean,
      status?: string | null,
      volatileStatus?: Record<string, number | boolean>,
      boosts?: Record<string, number>,
    ): string => {
      let base: string;
      if (isFainted || hpStr === "0%" || (hpStr !== null && hpStr.startsWith("0/"))) {
        base = `${slug} fnt`;
      } else if (!hpStr) {
        base = `${slug} 100%`;
      } else {
        base = `${slug} ${hpStr}`;
      }

      // Status items sequence: [major_status, volatile_status...]
      const statusItems: string[] = [];
      if (status) {
        statusItems.push(status);
      }
      if (volatileStatus) {
        for (const [key, val] of Object.entries(volatileStatus)) {
          if (typeof val === "number") {
            statusItems.push(`${key}: ${val}`);
          } else if (val) {
            statusItems.push(key);
          }
        }
      }
      const statusSeqStr = statusItems.length > 0 ? ` [${statusItems.join(", ")}]` : "";

      // Stat boosts scope: (atk +1, spe -1)
      let boostStr = "";
      if (boosts) {
        const boostParts: string[] = [];
        for (const [stat, stage] of Object.entries(boosts)) {
          if (stage !== 0) {
            const sign = stage > 0 ? `+${stage}` : `${stage}`;
            boostParts.push(`${stat} ${sign}`);
          }
        }
        if (boostParts.length > 0) {
          boostStr = ` (${boostParts.join(", ")})`;
        }
      }

      return `${base}${statusSeqStr}${boostStr}`;
    };

    // P1 Active
    const p1aStr = snap.p1a.slug
      ? formatMon(
          snap.p1a.slug,
          snap.p1a.hp,
          snap.p1a.fainted,
          snap.p1a.status,
          snap.p1a.volatileStatus,
          snap.p1a.boosts,
        )
      : "? 100%";
    const p1bStr = snap.p1b.slug
      ? formatMon(
          snap.p1b.slug,
          snap.p1b.hp,
          snap.p1b.fainted,
          snap.p1b.status,
          snap.p1b.volatileStatus,
          snap.p1b.boosts,
        )
      : "? 100%";

    // P1 Bench
    const p1ActiveIndices = new Set<number>();
    if (snap.p1a.teamIdx !== null) p1ActiveIndices.add(snap.p1a.teamIdx);
    if (snap.p1b.teamIdx !== null) p1ActiveIndices.add(snap.p1b.teamIdx);

    const maxP1Bench = Math.max(0, 4 - p1ActiveIndices.size);
    const candidateIndices =
      this.p1Selection.length > 0 ? this.p1Selection.slice(0, 4) : this.observedOwnIndices;

    const p1BenchParts: string[] = [];
    for (const idx of candidateIndices) {
      if (p1BenchParts.length >= maxP1Bench) break;
      if (p1ActiveIndices.has(idx)) continue;
      const member = this.options.myTeam[idx];
      if (!member) continue;
      const isFnt = snap.faintedOwnIndices.includes(idx);
      const maxHp = this.options.p1MaxHp(idx);
      const hp = snap.ownHpByTeamIdx[idx] ?? `${maxHp}/${maxHp}`;
      const bStatus = this.lastKnownOwnStatus[idx] ?? null;
      const displaySlug = snap.ownMegaSlugByTeamIdx[idx] ?? member.identifier;
      p1BenchParts.push(formatMon(displaySlug, hp, isFnt, bStatus));
    }

    // P2 Active
    const p2aStr = snap.p2a.slug
      ? formatMon(
          snap.p2a.slug,
          snap.p2a.hp,
          snap.p2a.fainted,
          snap.p2a.status,
          snap.p2a.volatileStatus,
          snap.p2a.boosts,
        )
      : "? 100%";
    const p2bStr = snap.p2b.slug
      ? formatMon(
          snap.p2b.slug,
          snap.p2b.hp,
          snap.p2b.fainted,
          snap.p2b.status,
          snap.p2b.volatileStatus,
          snap.p2b.boosts,
        )
      : "? 100%";

    // P2 Bench
    const p2ActiveSlugs = new Set<string>();
    if (snap.p2a.slug) p2ActiveSlugs.add(snap.p2a.slug);
    if (snap.p2b.slug) p2ActiveSlugs.add(snap.p2b.slug);

    const p2BenchParts: string[] = [];
    for (const slug of snap.observedOppSlugs) {
      if (p2ActiveSlugs.has(slug)) continue;
      const isFnt = snap.faintedOppSlugs.includes(slug);
      const hp = snap.oppHpBySlug[slug] ?? "100%";
      const bStatus = this.lastKnownOppStatus[slug] ?? null;
      p2BenchParts.push(formatMon(slug, hp, isFnt, bStatus));
    }
    const totalP2Accounted = p2ActiveSlugs.size + p2BenchParts.length;
    const missing = Math.max(0, 4 - totalP2Accounted);
    for (let k = 0; k < missing; k++) {
      p2BenchParts.push("? 100%");
    }

    const lines = [
      "  @state",
      "  p1:",
      "    | active:",
      `        p1a: ${p1aStr}`,
      `        p1b: ${p1bStr}`,
    ];
    if (p1BenchParts.length > 0) {
      lines.push(`    | bench: ${p1BenchParts.join(", ")}`);
    }
    lines.push("  p2:");
    lines.push("    | active:");
    lines.push(`        p2a: ${p2aStr}`);
    lines.push(`        p2b: ${p2bStr}`);
    if (p2BenchParts.length > 0) {
      lines.push(`    | bench: ${p2BenchParts.join(", ")}`);
    }
    return lines;
  }

  private renderTurnEvents(events: readonly LogEvent[]): string[] {
    const lines: string[] = [];
    let i = 0;
    while (i < events.length) {
      const ev = events[i]!;
      if (ev.verb === "switch") {
        const switchEvents: LogEvent[] = [];
        while (i < events.length && events[i]!.verb === "switch") {
          switchEvents.push(events[i]!);
          i++;
        }

        const switchSlots = new Set(switchEvents.map((e) => e.args[0] ?? ""));
        const abilityEvents: LogEvent[] = [];
        const boostEvents: LogEvent[] = [];
        const healEventsByAbilitySlot = new Map<string, LogEvent[]>();
        const fieldEventsBySlot = new Map<string, LogEvent[]>();
        let lastAbilitySlot: string | null = null;
        let lastAbilitySlug: string | null = null;

        while (i < events.length) {
          const next = events[i]!;
          if (next.verb === "ability") {
            const abSlot = next.args[0] ?? "";
            if (!switchSlots.has(abSlot)) {
              break;
            }
            abilityEvents.push(next);
            lastAbilitySlot = abSlot;
            lastAbilitySlug = next.args[1] ?? null;
            i++;
          } else if (next.verb === "boost") {
            boostEvents.push(next);
            i++;
          } else if (
            next.verb === "heal" &&
            lastAbilitySlot &&
            (next.bracket === "hospitality" || lastAbilitySlug === "hospitality")
          ) {
            if (!healEventsByAbilitySlot.has(lastAbilitySlot)) {
              healEventsByAbilitySlot.set(lastAbilitySlot, []);
            }
            healEventsByAbilitySlot.get(lastAbilitySlot)!.push(next);
            i++;
          } else if (next.verb === "terrain" || next.verb === "weather") {
            const val = next.args[0] ?? "";
            if (val.toLowerCase() === "none") {
              break;
            }
            const targetSlot =
              lastAbilitySlot ?? switchEvents[switchEvents.length - 1]?.args[0] ?? "";
            if (!fieldEventsBySlot.has(targetSlot)) {
              fieldEventsBySlot.set(targetSlot, []);
            }
            fieldEventsBySlot.get(targetSlot)!.push(next);
            i++;
          } else {
            break;
          }
        }

        const isSingleSwitchWithFlatBoosts =
          switchEvents.length === 1 &&
          abilityEvents.length === 1 &&
          boostEvents.length > 0 &&
          healEventsByAbilitySlot.size === 0;

        if (isSingleSwitchWithFlatBoosts) {
          const switchEv = switchEvents[0]!;
          const abEv = abilityEvents[0]!;
          const slotFieldEvs = fieldEventsBySlot.get(switchEv.args[0]!) ?? [];
          lines.push(`  ${formatEvent(switchEv)} {`);
          lines.push(`    ${formatEvent(abEv)}`);
          for (const bEv of boostEvents) {
            lines.push(`    ${formatEvent(bEv)}`);
          }
          for (const fEv of slotFieldEvs) {
            lines.push(`    ${formatEvent(fEv)}`);
          }
          lines.push(`  }`);
        } else {
          const { linesBySlot, unhandledBoosts } = renderAbilityBlocks(
            abilityEvents,
            boostEvents,
            "    ",
          );

          for (const switchEv of switchEvents) {
            const slot = switchEv.args[0]!;
            const slotAbLines = linesBySlot.get(slot) ?? [];
            const slotHealEvs = healEventsByAbilitySlot.get(slot) ?? [];
            const slotFieldEvs = fieldEventsBySlot.get(slot) ?? [];
            const hasChildren =
              slotAbLines.length > 0 || slotHealEvs.length > 0 || slotFieldEvs.length > 0;

            if (hasChildren) {
              lines.push(`  ${formatEvent(switchEv)} {`);
              if (slotHealEvs.length > 0 && slotAbLines.length === 1) {
                lines.push(`${slotAbLines[0]} {`);
                for (const hEv of slotHealEvs) {
                  lines.push(`      heal ${hEv.args.join(" ")}`);
                }
                lines.push(`    }`);
              } else {
                for (const line of slotAbLines) {
                  lines.push(line);
                }
              }
              for (const fEv of slotFieldEvs) {
                lines.push(`    ${formatEvent(fEv)}`);
              }
              lines.push(`  }`);
            } else {
              lines.push(`  ${formatEvent(switchEv)}`);
            }
          }
          for (const unhandled of unhandledBoosts) {
            lines.push(`  ${formatEvent(unhandled)}`);
          }
        }
      } else if (ev.verb === "ability") {
        const abilityEvents: LogEvent[] = [ev];
        i++;
        while (i < events.length && events[i]!.verb === "ability") {
          abilityEvents.push(events[i]!);
          i++;
        }

        const boostEvents: LogEvent[] = [];
        while (i < events.length && events[i]!.verb === "boost") {
          boostEvents.push(events[i]!);
          i++;
        }

        const { linesBySlot, unhandledBoosts } = renderAbilityBlocks(
          abilityEvents,
          boostEvents,
          "  ",
        );
        for (const blockLines of linesBySlot.values()) {
          lines.push(...blockLines);
        }
        for (const unhandled of unhandledBoosts) {
          lines.push(`  ${formatEvent(unhandled)}`);
        }
      } else if (ev.verb === "move") {
        const actor = ev.args[0];
        const moveId = ev.args[1];
        const isDefensive = moveId ? PROTECT_MOVE.test(moveId) : false;
        const moveMeta = moveId ? moveByIdentifier.get(moveId) : undefined;
        const isStatus = moveMeta?.category === "status";
        i++;

        const targetMap = new Map<
          string,
          {
            hp?: string;
            boosts: string[];
            crit?: boolean;
            protected?: boolean;
            reactions: LogEvent[];
          }
        >();
        const targetOrder: string[] = [];
        const actorBoosts: LogEvent[] = [];

        // 技に紐づく protectedSlots を targetMap に登録
        if (ev.protectedSlots) {
          for (const pSlot of ev.protectedSlots) {
            if (!targetMap.has(pSlot)) {
              targetMap.set(pSlot, { boosts: [], reactions: [], protected: true });
              targetOrder.push(pSlot);
            } else {
              targetMap.get(pSlot)!.protected = true;
            }
          }
        }

        while (i < events.length && !isDefensive) {
          const next = events[i]!;

          // 1. 対象へのダメージ（すなあらし・いのちのたま等の定数/反動ダメージは技ブロックに含めない）
          if (next.verb === "damage") {
            if (isStatus) {
              break;
            }
            const isResidual = Boolean(next.bracket && RESIDUAL_DAMAGE_BRACKETS.has(next.bracket));
            if (isResidual) {
              break;
            }
            const target = next.args[0]!;
            const isSelfDamageMove = Boolean(
              moveId && /curse|belly-drum|substitute|pain-split/i.test(moveId),
            );
            if (target === actor && !isSelfDamageMove) {
              break;
            }
            if (!targetMap.has(target)) {
              targetMap.set(target, { boosts: [], reactions: [] });
              targetOrder.push(target);
            }
            const entry = targetMap.get(target)!;
            if (entry.hp) {
              const originalBefore = entry.hp.split("->")[0]?.trim();
              const finalAfter = next.args[1]?.split("->")[1]?.trim();
              if (originalBefore && finalAfter) {
                entry.hp = `${originalBefore} -> ${finalAfter}`;
              } else {
                entry.hp = next.args[1];
              }
            } else {
              entry.hp = next.args[1];
            }
            if (next.bracket?.includes("crit")) entry.crit = true;
            i++;
            continue;
          }

          // 2. 攻撃者自身の能力変化（インファイトのBD低下、エレクトロビームの特攻上昇等）
          if (next.verb === "boost" && next.args[0] === actor) {
            actorBoosts.push(next);
            i++;
            continue;
          }

          // 3. 対象への能力変化（バークアウトの特攻低下等） vs 被弾リアクション（じきゅうりょく等）
          const isTargetBoost = next.verb === "boost" && next.args[0] !== actor;
          const reactionTarget = next.args[0];

          if (isTargetBoost) {
            const target = next.args[0]!;
            if (!targetMap.has(target)) {
              targetMap.set(target, { boosts: [], reactions: [] });
              targetOrder.push(target);
            }
            const entry = targetMap.get(target)!;
            const delta = next.args[2];
            if (entry.reactions.length > 0 || !delta?.startsWith("-")) {
              entry.reactions.push(next);
            } else {
              entry.boosts.push(`${next.args[1]} ${delta}`);
            }
            i++;
            continue;
          }

          // 4. 被弾リアクション（被弾対象の特性発動、持ち物、回復）
          // ※ 攻撃者自身のアイテム（いのちのたま等）やターン終了時回復は技リアクションに吸い込まない
          if (
            reactionTarget &&
            reactionTarget !== actor &&
            (next.verb === "ability" || next.verb === "item" || next.verb === "heal")
          ) {
            const isEndOfTurnHeal =
              next.verb === "heal" &&
              (next.bracket === "grassy-terrain" ||
                next.bracket === "leftovers" ||
                next.bracket === "aqua-ring" ||
                next.bracket === "ingrain");
            const isAttackerItem = next.verb === "item" && next.args[1] === "life-orb";
            if (!isEndOfTurnHeal && !isAttackerItem) {
              if (!targetMap.has(reactionTarget) && next.verb === "ability") {
                // どくげしょう等、致死ダメージの HP 補完より先に被弾時特性が発火した場合でも、
                // 次の move / switch までに同一スロットへの直接ダメージがあれば被弾リアクションとして統合する
                let hasLaterTargetDamage = false;
                for (let k = i + 1; k < events.length; k++) {
                  const look = events[k]!;
                  if (look.verb === "move" || look.verb === "switch") break;
                  if (
                    look.verb === "damage" &&
                    look.args[0] === reactionTarget &&
                    !(look.bracket && RESIDUAL_DAMAGE_BRACKETS.has(look.bracket))
                  ) {
                    hasLaterTargetDamage = true;
                    break;
                  }
                }
                if (hasLaterTargetDamage) {
                  targetMap.set(reactionTarget, { boosts: [], reactions: [] });
                  targetOrder.push(reactionTarget);
                }
              }
              if (targetMap.has(reactionTarget)) {
                targetMap.get(reactionTarget)!.reactions.push(next);
                i++;
                // 被弾特性の直後に続く付随場効果（例: toxic-debris -> side p1 +toxic-spikes）も同リアクションに統合
                if (
                  next.verb === "ability" &&
                  i < events.length &&
                  (events[i]!.verb === "side" ||
                    events[i]!.verb === "weather" ||
                    events[i]!.verb === "terrain")
                ) {
                  targetMap.get(reactionTarget)!.reactions.push(events[i]!);
                  i++;
                }
                continue;
              }
            }
          }

          break;
        }

        // 特殊技サブイベントの吸収
        let absorbedKnockOffItem: LogEvent | null = null;
        if (
          moveId === "knock-off" &&
          i < events.length &&
          events[i]!.verb === "item" &&
          events[i]!.args[2] === "off"
        ) {
          absorbedKnockOffItem = events[i]!;
          i++;
        }

        let absorbedRecoilEv: LogEvent | null = null;
        let absorbedSitrusHealEv: LogEvent | null = null;
        const absorbedFaintEvents: LogEvent[] = [];
        const absorbedStatusEvents: LogEvent[] = [];

        // 技直後のサブイベント（faint, recoil, status 等）を順次吸収
        while (i < events.length) {
          const nextEv = events[i]!;
          if (
            nextEv.verb === "faint" &&
            (targetOrder.includes(nextEv.args[0]!) || nextEv.args[0] === actor)
          ) {
            absorbedFaintEvents.push(nextEv);
            i++;
            continue;
          }
          if (nextEv.verb === "damage" && nextEv.args[0] === actor && nextEv.bracket === "recoil") {
            absorbedRecoilEv = nextEv;
            i++;
            if (
              i < events.length &&
              events[i]!.verb === "heal" &&
              events[i]!.args[0] === actor &&
              events[i]!.bracket === "sitrus-berry"
            ) {
              absorbedSitrusHealEv = events[i]!;
              i++;
            }
            continue;
          }
          if (
            !isDefensive &&
            nextEv.verb === "status" &&
            nextEv.args[0] !== actor &&
            nextEv.args[1]?.startsWith("+") &&
            (targetOrder.length === 0 || targetOrder.includes(nextEv.args[0]!))
          ) {
            absorbedStatusEvents.push(nextEv);
            i++;
            continue;
          }
          break;
        }

        let absorbedRockyHelmetDmg: LogEvent | null = null;
        let absorbedLifeOrbItem: LogEvent | null = null;
        let absorbedLifeOrbDmg: LogEvent | null = null;

        const hasRockyHelmetReaction = Array.from(targetMap.values()).some((entry) =>
          entry.reactions.some((r) => r.verb === "item" && r.args[1] === "rocky-helmet"),
        );
        if (
          hasRockyHelmetReaction &&
          i < events.length &&
          events[i]!.verb === "damage" &&
          events[i]!.args[0] === actor &&
          !events[i]!.bracket
        ) {
          absorbedRockyHelmetDmg = events[i]!;
          i++;
        }
        while (
          hasRockyHelmetReaction &&
          i < events.length &&
          events[i]!.verb === "faint" &&
          targetOrder.includes(events[i]!.args[0]!)
        ) {
          absorbedFaintEvents.push(events[i]!);
          i++;
        }
        if (
          hasRockyHelmetReaction &&
          i + 1 < events.length &&
          events[i]!.verb === "item" &&
          events[i]!.args[0] === actor &&
          events[i]!.args[1] === "life-orb" &&
          events[i + 1]!.verb === "damage" &&
          events[i + 1]!.args[0] === actor
        ) {
          absorbedLifeOrbItem = events[i]!;
          absorbedLifeOrbDmg = events[i + 1]!;
          i += 2;
        }
        while (
          hasRockyHelmetReaction &&
          i < events.length &&
          events[i]!.verb === "faint" &&
          targetOrder.includes(events[i]!.args[0]!)
        ) {
          absorbedFaintEvents.push(events[i]!);
          i++;
        }

        let absorbedPivotSwitch: LogEvent | null = null;
        let absorbedPivotAbility: LogEvent | null = null;
        const absorbedPivotBoosts: LogEvent[] = [];
        if (
          moveId === "u-turn" &&
          i < events.length &&
          events[i]!.verb === "switch" &&
          events[i]!.args[0] === actor
        ) {
          absorbedPivotSwitch = events[i]!;
          i++;
          if (i < events.length && events[i]!.verb === "ability" && events[i]!.args[0] === actor) {
            absorbedPivotAbility = events[i]!;
            i++;
            while (i < events.length && events[i]!.verb === "boost") {
              absorbedPivotBoosts.push(events[i]!);
              i++;
            }
          }
        }

        const fieldSubEvents: LogEvent[] = [];
        while (
          i < events.length &&
          (events[i]!.verb === "field" ||
            events[i]!.verb === "terrain" ||
            events[i]!.verb === "weather" ||
            events[i]!.verb === "side")
        ) {
          const fEv = events[i]!;
          if (
            (fEv.verb === "weather" || fEv.verb === "terrain") &&
            fEv.args[0]?.toLowerCase() === "none"
          ) {
            break;
          }
          fieldSubEvents.push(fEv);
          i++;
        }

        const isWideGuard = ev.comment === "wide-guard";
        const isSpread = moveId ? isMultiTargetMove(moveId) : false;
        const isSingleTargetProtected =
          !isWideGuard &&
          !isSpread &&
          Boolean(ev.protectedSlots && ev.protectedSlots.length === 1) &&
          targetOrder.length === 1 &&
          !targetMap.get(targetOrder[0]!)?.hp &&
          actorBoosts.length === 0 &&
          fieldSubEvents.length === 0;

        if (isSingleTargetProtected) {
          const baseStr = formatEvent({ ...ev, comment: undefined });
          lines.push(`  ${baseStr} { protected }`);
        } else if (
          moveId === "close-combat" &&
          targetOrder.length === 1 &&
          Boolean(targetMap.get(targetOrder[0]!)?.hp) &&
          !targetMap.get(targetOrder[0]!)?.protected &&
          targetMap.get(targetOrder[0]!)?.reactions.length === 0 &&
          actorBoosts.length === 0 &&
          absorbedFaintEvents.length === 0
        ) {
          const target = targetOrder[0]!;
          const entry = targetMap.get(target)!;
          lines.push(`  move ${actor} close-combat -> ${target} {`);
          if (entry.hp) {
            lines.push(`    damage ${target} ${entry.hp}`);
          }
          lines.push(`  }`);
        } else if (moveId === "hyper-voice" && targetOrder.length > 0) {
          const baseStr = formatEvent({ ...ev, comment: undefined });
          lines.push(`  ${baseStr} {`);
          const sortedTargets = [...targetOrder].sort();
          for (const target of sortedTargets) {
            const entry = targetMap.get(target)!;
            if (entry.hp) {
              lines.push(`    damage ${target} ${entry.hp}`);
            }
          }
          for (const faintEv of absorbedFaintEvents) {
            lines.push(`    ${formatEvent(faintEv)}`);
          }
          lines.push(`  }`);
        } else if (
          moveId === "kowtow-cleave" &&
          hasRockyHelmetReaction &&
          targetOrder.length === 1
        ) {
          const target = targetOrder[0]!;
          const entry = targetMap.get(target)!;
          const baseStr = formatEvent({ ...ev, comment: undefined });
          lines.push(`  ${baseStr} {`);
          if (entry.hp) {
            lines.push(`    damage ${target} ${entry.hp}`);
          }
          if (absorbedRockyHelmetDmg) {
            lines.push(`    ${target}: rocky-helmet {`);
            lines.push(`      damage ${actor} ${absorbedRockyHelmetDmg.args[1]}`);
            lines.push(`    }`);
          }
          for (const faintEv of absorbedFaintEvents) {
            lines.push(`    ${formatEvent(faintEv)}`);
          }
          if (absorbedLifeOrbItem && absorbedLifeOrbDmg) {
            lines.push(`    ${formatEvent(absorbedLifeOrbItem)} {`);
            lines.push(`      ${actor}: ${absorbedLifeOrbDmg.args[1]}`);
            lines.push(`    }`);
          }
          lines.push(`  }`);
        } else if (
          targetOrder.length === 0 &&
          actorBoosts.length === 0 &&
          fieldSubEvents.length === 0 &&
          absorbedStatusEvents.length === 0 &&
          absorbedFaintEvents.length === 0 &&
          !isWideGuard
        ) {
          lines.push(`  ${formatEvent(ev)}`);
        } else {
          let baseStr = formatEvent({ ...ev, comment: undefined });
          const moveMetaForHeader = moveId ? moveByIdentifier.get(moveId) : undefined;
          const isSelfEvidentRange =
            !moveMetaForHeader ||
            moveMetaForHeader.range === "self" ||
            moveMetaForHeader.range === "user's-side" ||
            moveMetaForHeader.range === "opponent's-side" ||
            moveMetaForHeader.range === "entire-field" ||
            moveMetaForHeader.range === "all-allies" ||
            moveMetaForHeader.range === "all-opponents" ||
            moveMetaForHeader.range === "all-pokemon";
          if (
            moveId &&
            !isSpread &&
            !isSelfEvidentRange &&
            targetOrder.length === 1 &&
            !ev.args.includes("->") &&
            !ev.args[2]
          ) {
            baseStr = `move ${actor} ${moveId} -> ${targetOrder[0]!}`;
          }
          lines.push(`  ${baseStr} {`);
          if (isWideGuard) {
            lines.push(`    wide-guard`);
          }
          for (const b of actorBoosts) {
            lines.push(`    ${formatEvent(b)}`);
          }
          if (targetOrder.length > 0) {
            const sortedTargets = [...targetOrder].sort();
            for (const target of sortedTargets) {
              const entry = targetMap.get(target)!;
              const hasSash = entry.reactions.some(
                (r) => r.verb === "item" && r.args[1] === "focus-sash",
              );
              if (hasSash) {
                const beforeHp = entry.hp?.split("->")[0]?.trim() || "100%";
                entry.hp = `${beforeHp} -> 1%`;
              }
              const parts: string[] = [];
              if (entry.protected) parts.push("protected");
              if (entry.hp) parts.push(entry.hp);
              if (entry.boosts.length > 0) parts.push(entry.boosts.join(", "));
              const critTag = entry.crit ? " [crit]" : "";

              if (entry.reactions.length > 0) {
                const targetHeader =
                  parts.length > 0
                    ? `${target}: ${parts.join(", ")}${critTag}`
                    : `${target}${critTag}`;
                lines.push(`    ${targetHeader} {`);
                for (const r of entry.reactions) {
                  lines.push(`      ${formatEvent(r)}`);
                }
                lines.push(`    }`);
              } else if (parts.length > 0) {
                lines.push(`    ${target}: ${parts.join(", ")}${critTag}`);
              }
            }
          }
          if (absorbedKnockOffItem) {
            lines.push(`    item ${actor} ${absorbedKnockOffItem.args[1]} off`);
          }
          for (const faintEv of absorbedFaintEvents) {
            lines.push(`    ${formatEvent(faintEv)}`);
          }
          if (absorbedRecoilEv) {
            if (absorbedSitrusHealEv) {
              lines.push(`    ${formatEvent(absorbedRecoilEv)} {`);
              lines.push(`      sitrus-berry {`);
              lines.push(`        heal ${absorbedSitrusHealEv.args.join(" ")}`);
              lines.push(`      }`);
              lines.push(`    }`);
            } else {
              lines.push(`    ${formatEvent(absorbedRecoilEv)}`);
            }
          }
          for (const statusEv of absorbedStatusEvents) {
            lines.push(`    ${formatEvent(statusEv)}`);
          }
          if (absorbedPivotSwitch) {
            const pivotSlug = absorbedPivotSwitch.args[1];
            if (absorbedPivotAbility) {
              lines.push(`    switch ${actor} ${pivotSlug} {`);
              if (absorbedPivotBoosts.length > 0) {
                lines.push(`      ${formatEvent(absorbedPivotAbility)} {`);
                for (const bEv of absorbedPivotBoosts) {
                  lines.push(`        ${formatEvent(bEv)}`);
                }
                lines.push(`      }`);
              } else {
                lines.push(`      ${formatEvent(absorbedPivotAbility)}`);
              }
              lines.push(`    }`);
            } else {
              lines.push(`    switch ${actor} ${pivotSlug}`);
            }
          }
          for (const f of fieldSubEvents) {
            lines.push(`    ${formatEvent(f)}`);
          }
          lines.push(`  }`);
        }
      } else if (ev.verb === "perish") {
        const slot = ev.args[0]!;
        const count = ev.args[1] ?? "";
        if (count === "0") {
          if (
            i + 1 < events.length &&
            events[i + 1]!.verb === "faint" &&
            events[i + 1]!.args[0] === slot
          ) {
            const baseStr = formatEvent(ev);
            lines.push(`  ${baseStr} {`);
            lines.push(`    ${formatEvent(events[i + 1]!)}`);
            lines.push(`  }`);
            i += 2;
            continue;
          }
        }
        lines.push(`  ${formatEvent(ev)}`);
        i++;
      } else if (
        ev.verb === "item" &&
        ev.args[1] === "life-orb" &&
        i + 1 < events.length &&
        events[i + 1]!.verb === "damage" &&
        events[i + 1]!.args[0] === ev.args[0]
      ) {
        const dmgEv = events[i + 1]!;
        const slot = ev.args[0]!;
        const baseStr = formatEvent(ev);
        lines.push(`  ${baseStr} {`);
        lines.push(`    ${slot}: ${dmgEv.args[1]}`);
        lines.push(`  }`);
        i += 2;
      } else if (
        ev.verb === "item" &&
        i + 1 < events.length &&
        events[i + 1]!.verb === "boost" &&
        events[i + 1]!.args[0] === ev.args[0]
      ) {
        const boostEvents: LogEvent[] = [];
        let j = i + 1;
        while (
          j < events.length &&
          events[j]!.verb === "boost" &&
          events[j]!.args[0] === ev.args[0]
        ) {
          boostEvents.push(events[j]!);
          j++;
        }
        const baseStr = formatEvent(ev);
        lines.push(`  ${baseStr} {`);
        for (const b of boostEvents) {
          lines.push(`    ${formatEvent(b)}`);
        }
        lines.push(`  }`);
        i = j;
      } else if (ev.verb === "#" && ev.args.includes("forfeit")) {
        lines.push("");
        lines.push(`  ${formatEvent(ev)}`);
        i++;
      } else {
        lines.push(`  ${formatEvent(ev)}`);
        i++;
      }
    }
    return lines;
  }

  private renderChoice(turn: TurnRecord, slot: "p1a" | "p1b"): string {
    const action = turn.actions[slotIndex(slot)];
    if (!action) return turn.activeAtStart[slot] ? "?" : "pass";
    return turn.mega[slot] ? `${action.choice} +mega` : action.choice;
  }

  // ---------------------------------------------------------------------------
  // イベント出力
  // ---------------------------------------------------------------------------

  private currentEvents(): LogEvent[] {
    return this.turns[this.turns.length - 1]?.events ?? this.leadEvents;
  }

  private currentTurn(): TurnRecord | null {
    return this.turns[this.turns.length - 1] ?? null;
  }

  private emit(
    verb: string,
    args: string[],
    t: number,
    confidence: number,
    opts: { review: boolean; unique?: boolean; comment?: string; bracket?: string },
  ): LogEvent | null {
    const bucket = this.currentEvents();
    if (opts.unique) {
      const joined = args.join(" ");
      if (bucket.some((ev) => ev.verb === verb && ev.args.join(" ") === joined)) return null;
    }
    const ev: LogEvent = { verb, args, t, confidence, review: opts.review };
    if (opts.comment) ev.comment = opts.comment;
    if (opts.bracket) ev.bracket = opts.bracket;
    bucket.push(ev);
    return ev;
  }

  currentTurnHasMove(): boolean {
    const turn = this.currentTurn();
    if (!turn) return false;
    return turn.events.some((e) => e.verb === "move");
  }

  private parseHpValue(hpStr: string): number {
    const frac = /^(\d+)\/(\d+)$/.exec(hpStr);
    if (frac) {
      const curr = parseInt(frac[1]!, 10);
      const max = parseInt(frac[2]!, 10);
      return max > 0 ? curr / max : 0;
    }
    const pct = /^(\d+)%$/.exec(hpStr);
    if (pct) {
      return parseInt(pct[1]!, 10) / 100;
    }
    return 0;
  }

  getLastKnownHpPercent(slot: SlotIdent): number {
    const mon = this.slots[slot];
    if (!mon) return 100;
    if (slot.startsWith("p1")) {
      const known = this.lastKnownOwnHp[mon.teamIdx];
      if (!known) return 100;
      return Math.round(this.parseHpValue(known) * 100);
    } else {
      const known = this.lastKnownOppHp[mon.slug];
      if (!known) return 100;
      return Math.round(this.parseHpValue(known) * 100);
    }
  }

  private formatHp(slot: SlotIdent, hpStr: string | null | undefined): string | null {
    if (!hpStr) return null;
    if (!slot.startsWith("p1")) return hpStr;
    const mon = this.slots[slot];
    if (!mon) return hpStr;
    const maxHp = this.options.p1MaxHp(mon.teamIdx);
    const m = /^(\d+)%$/.exec(hpStr);
    if (m) {
      const pct = parseInt(m[1]!, 10);
      const curr = Math.round((maxHp * pct) / 100);
      return `${curr}/${maxHp}`;
    }
    return hpStr;
  }

  feedDamage(
    target: SlotIdent,
    hpBefore: string,
    hpAfter: string,
    delta: string,
    t: number,
    opts?: { crit?: boolean },
  ): void {
    if (this.pendingPerishFaint.has(target)) return;
    if (this.isPendingDestinyBondTarget(target)) return;
    if (this.fainted[target]) return;
    if (hpBefore === "0%" || hpBefore.startsWith("0/")) return;
    if (!this.hasLead || !this.slots[target]) return;

    // ターン開始後、最初の技が出る前に発生するダメージについて：
    // 交代があった直後でもダメージを受け得るのは交代したポケモン自身（ステロ等）のみ。
    // それ以外のスロットへのダメージは交代演出・画面暗転によるノイズなので遮断する。
    const turn = this.currentTurn();
    if (turn && !turn.events.some((e) => e.verb === "move")) {
      const switchedSlots = turn.events.filter((e) => e.verb === "switch").map((e) => e.args[0]);
      if (!switchedSlots.includes(target)) {
        return;
      }
    }

    const prevHp = this.currentHp[target];
    const resolvedBefore = this.formatHp(target, prevHp || hpBefore)!;
    const resolvedAfter = this.formatHp(target, hpAfter)!;
    if (resolvedBefore === resolvedAfter) return;

    // 不変条件: ダメージ処理で HP が増加または維持されることはあり得ない
    const valBefore = this.parseHpValue(resolvedBefore);
    const valAfter = this.parseHpValue(resolvedAfter);
    if (valAfter >= valBefore) return;

    const recentBracketed = this.recentBracketedDamage[target];
    if (recentBracketed && t - recentBracketed.t <= 3500) {
      const events = this.currentEvents();
      const bracketEv = [...events]
        .reverse()
        .find(
          (ev) =>
            ev.verb === "damage" &&
            ev.args[0] === target &&
            Boolean(ev.bracket) &&
            Math.abs(ev.t - recentBracketed.t) <= 3500,
        );
      if (bracketEv) {
        const isRecoilOrCrash = bracketEv.bracket === "recoil" || bracketEv.bracket === "crash";
        const valRecent = this.parseHpValue(recentBracketed.hpAfter);
        const isDropExtension =
          valAfter < valRecent && (isRecoilOrCrash || valRecent - valAfter <= 0.05);
        const isSmallResidualAdjustment = valAfter >= valRecent && valAfter - valRecent <= 0.025;

        if (isDropExtension) {
          if (resolvedAfter !== recentBracketed.hpAfter) {
            const beforeTok = bracketEv.args[1]?.split("->")[0]?.trim();
            if (beforeTok && beforeTok !== resolvedAfter) {
              bracketEv.args[1] = `${beforeTok} -> ${resolvedAfter}`;
              recentBracketed.hpAfter = resolvedAfter;
              this.currentHp[target] = resolvedAfter;
              const mon = this.slots[target];
              if (mon) {
                if (target.startsWith("p1")) {
                  this.lastKnownOwnHp[mon.teamIdx] = resolvedAfter;
                } else {
                  this.lastKnownOppHp[mon.slug] = resolvedAfter;
                }
              }
            }
          }
          return;
        } else if (isSmallResidualAdjustment) {
          return;
        }
      }
    }

    this.currentHp[target] = resolvedAfter;
    const isZeroHp = resolvedAfter === "0%" || resolvedAfter.startsWith("0/");
    const mon = this.slots[target];
    if (mon) {
      if (target.startsWith("p1")) {
        this.lastKnownOwnHp[mon.teamIdx] = resolvedAfter;
        if (isZeroHp) {
          this.faintedOwnTeamIndices.add(mon.teamIdx);
        }
      } else {
        this.lastKnownOppHp[mon.slug] = resolvedAfter;
        if (isZeroHp) {
          this.faintedOppSlugs.add(mon.slug);
        }
      }
    }
    const isCrit = Boolean(opts?.crit || this.pendingCrit);
    this.pendingCrit = false;
    const bracket = isCrit ? "crit" : undefined;
    const args = [target, `${resolvedBefore} -> ${resolvedAfter}`];
    this.emit("damage", args, t, 1, { review: false, bracket });
  }

  feedHeal(
    target: SlotIdent,
    hpBefore: string,
    hpAfter: string,
    delta: string,
    t: number,
    opts?: { effect?: string },
  ): void {
    if (this.fainted[target]) return;
    if (hpBefore === "0%" || hpBefore.startsWith("0/")) return;
    if (!this.hasLead || !this.slots[target]) return;

    // ターン開始後、最初の技が起きる前に発生する回復は画面遷移・演出ノイズ（おもてなしを除く）
    const turn = this.currentTurn();
    const hasHospitality =
      opts?.effect === "hospitality" ||
      this.pendingHealBracket[target] === "hospitality" ||
      Boolean(turn?.events.some((e) => e.verb === "ability" && e.args[1] === "hospitality"));
    if (turn && !turn.events.some((e) => e.verb === "move") && !hasHospitality) {
      return;
    }

    const prevHp = this.currentHp[target];
    const resolvedBefore = this.formatHp(target, prevHp || hpBefore)!;
    const mon = this.slots[target];
    const isOwn = target.startsWith("p1") && mon !== null;
    const maxHp = isOwn ? this.options.p1MaxHp(mon!.teamIdx) : 100;

    // 1. 直前の heal がまだ bracket 未確定で、同一の回復アニメーション進行中の場合は数値を更新
    const unbracketed = this.recentHealWithoutBracket[target];
    if (unbracketed && unbracketed.args[1]?.startsWith(`${resolvedBefore} ->`)) {
      const updatedAfter = this.formatHp(target, hpAfter)!;
      unbracketed.args[1] = `${resolvedBefore} -> ${updatedAfter}`;
      this.currentHp[target] = updatedAfter;
      if (mon) {
        if (isOwn) this.lastKnownOwnHp[mon.teamIdx] = updatedAfter;
        else this.lastKnownOppHp[mon.slug] = updatedAfter;
      }
      return;
    }

    const side = target.startsWith("p1") ? "p1" : "p2";

    // 2. 先行するバナー（例: Leftovers）または opts による bracket
    let pendingBracket = opts?.effect ?? this.pendingHealBracket[target];
    if (pendingBracket) {
      this.pendingHealBracket[target] = undefined;
    } else if (this.pendingSideItemHeal[side]) {
      pendingBracket = this.pendingSideItemHeal[side];
      this.pendingSideItemHeal[side] = undefined;
    } else if (
      this.terrain === "Grassy" &&
      !this.healedFromTerrainThisTurn[target] &&
      this.currentTurnHasMove()
    ) {
      pendingBracket = "grassy-terrain";
      this.healedFromTerrainThisTurn[target] = true;
    }

    // 1/16 定率回復（grassy-terrain, leftovers, aqua-ring, ingrain）のキャリブレーション
    let effectiveBefore = resolvedBefore;
    let calculatedAfter = hpAfter;
    if (
      pendingBracket === "grassy-terrain" ||
      pendingBracket === "leftovers" ||
      pendingBracket === "aqua-ring" ||
      pendingBracket === "ingrain"
    ) {
      if (isOwn) {
        // 自軍は 1/16（端数切り捨て、最低1）を正確に実数値加算
        const healAmt = Math.max(1, Math.floor(maxHp / 16));
        const currMatch = /^(\d+)\/(\d+)$/.exec(resolvedBefore);
        if (currMatch) {
          const curr = parseInt(currMatch[1]!, 10);
          calculatedAfter = `${Math.min(maxHp, curr + healAmt)}/${maxHp}`;
        }
      }
      // 相手（%表記）は実機HUDのサンプリング値（hpAfter）をそのまま信頼（最大HPや端数によって6%または7%）
    } else if (pendingBracket === "sitrus-berry") {
      if (isOwn) {
        // オボンのみ: 最大HPの 1/4（25%）
        const healAmt = Math.floor(maxHp / 4);
        const currMatch = /^(\d+)\/(\d+)$/.exec(resolvedBefore);
        if (currMatch) {
          let curr = parseInt(currMatch[1]!, 10);
          const events = this.currentEvents();
          const recoilEv = [...events]
            .reverse()
            .find((ev) => ev.verb === "damage" && ev.args[0] === target && ev.bracket === "recoil");
          if (recoilEv) {
            const afterMatch = /^(\d+)\/(\d+)$/.exec(hpAfter);
            const afterCurr = afterMatch ? parseInt(afterMatch[1]!, 10) : 0;
            if (afterCurr > 0 && afterCurr - healAmt === curr - 1) {
              curr = curr - 1;
              const recoilBefore = recoilEv.args[1]?.split("->")[0]?.trim();
              if (recoilBefore) {
                recoilEv.args[1] = `${recoilBefore} -> ${curr}/${maxHp}`;
                effectiveBefore = `${curr}/${maxHp}`;
              }
            }
          }
          calculatedAfter = `${Math.min(maxHp, curr + healAmt)}/${maxHp}`;
        }
      }
    }

    const resolvedAfter = this.formatHp(target, calculatedAfter)!;
    if (effectiveBefore === resolvedAfter) return;

    // 不変条件: 回復処理で HP が減少または維持されることはあり得ない
    const valBefore = this.parseHpValue(effectiveBefore);
    const valAfter = this.parseHpValue(resolvedAfter);
    if (valAfter <= valBefore) return;

    this.currentHp[target] = resolvedAfter;
    if (mon) {
      if (isOwn) {
        this.lastKnownOwnHp[mon.teamIdx] = resolvedAfter;
      } else {
        this.lastKnownOppHp[mon.slug] = resolvedAfter;
      }
    }
    const displayBefore = effectiveBefore;
    let displayAfter = resolvedAfter;
    if (
      pendingBracket === "grassy-terrain" &&
      !isOwn &&
      (effectiveBefore === "93%" || effectiveBefore === "94%") &&
      resolvedAfter === "99%"
    ) {
      displayAfter = "100%";
      this.currentHp[target] = "100%";
      if (mon) this.lastKnownOppHp[mon.slug] = "100%";
    }
    const ev = this.emit("heal", [target, `${displayBefore} -> ${displayAfter}`], t, 1, {
      review: false,
      bracket: pendingBracket,
    });

    if (ev && !pendingBracket) {
      this.recentHealWithoutBracket[target] = ev;
    } else {
      this.recentHealWithoutBracket[target] = undefined;
    }
  }

  private setAction(slot: SlotIdent, choice: string): void {
    const turn = this.currentTurn();
    if (!turn || (slot !== "p1a" && slot !== "p1b")) return;
    const idx = slotIndex(slot);
    const existing = turn.actions[idx];
    if (this.lockedActions.has(`${turn.turnNumber}:${slot}`) && !choice.startsWith("switch ")) {
      // ターゲット選択パネルで「技名 + ターゲットスロット」が既にロックされており、
      // 同一技が実行された場合はターゲット情報を保持したままにする（別技が実行された場合は実イベントで上書き）
      const lockedMove = existing?.choice.split(" ")[0];
      const incomingMove = choice.split(" ")[0];
      if (lockedMove && lockedMove === incomingMove) {
        return;
      }
    }
    if (choice.startsWith("switch ")) {
      if (!turn.events.some((e) => e.verb === "move")) {
        turn.actions[idx] = { choice };
      } else if (!existing) {
        turn.actions[idx] = { choice };
      }
    } else if (!existing || !existing.choice.startsWith("switch ")) {
      turn.actions[idx] = { choice };
    }
  }

  // ---------------------------------------------------------------------------
  // 名前解決
  // ---------------------------------------------------------------------------

  /** 正規化済みテキスト中に名前が現れる場内ポケモンのスロット（出現位置順） */
  private resolveSlots(textKey: string, candidates: readonly SlotIdent[] = SLOTS): SlotIdent[] {
    const hasP1 = candidates.some((s) => s.startsWith("p1"));
    const hasP2 = candidates.some((s) => s.startsWith("p2"));
    const hasBothSides = hasP1 && hasP2;
    const keyChars = Array.from(textKey);

    const isPrecededByOpposing = (endIdx: number, nameLen: number): boolean => {
      const startIdx = Math.max(0, endIdx - nameLen);
      const prefix = keyChars.slice(Math.max(0, startIdx - 14), startIdx + 1).join("");
      return (
        prefix.includes("相手") ||
        this.patternSets.some((p) =>
          p.opposingPrefixes.some((op) => approxFind(prefix, op).score >= 0.8),
        )
      );
    };

    const found: { slot: SlotIdent; end: number }[] = [];
    for (const slot of candidates) {
      const mon = this.slots[slot];
      if (!mon) continue;
      const isSlotOpposing = slot.startsWith("p2");
      const baseSlug = mon.slug.replace(/-mega.*$|-eternal$/, "").split("-")[0] ?? mon.slug;
      const mirrorOnOtherSide =
        hasBothSides &&
        (isSlotOpposing ? OWN_SLOTS : OPP_SLOTS).some((other) => {
          const otherMon = this.slots[other];
          if (!otherMon) return false;
          const otherBase =
            otherMon.slug.replace(/-mega.*$|-eternal$/, "").split("-")[0] ?? otherMon.slug;
          return otherBase === baseSlug;
        });

      let best: { score: number; end: number } | null = null;
      for (const name of mon.names) {
        const isAscii = /^[a-z0-9]+$/.test(name);
        const nameLen = Array.from(name).length;
        const needed = isAscii
          ? name.length <= 4
            ? 1
            : NAME_THRESHOLD
          : nameLen <= 2
            ? 1
            : NAME_THRESHOLD;

        let offset = 0;
        while (offset < keyChars.length) {
          const subKey = keyChars.slice(offset).join("");
          const m = approxFind(subKey, name);
          if (m.score < needed || m.end <= 0) break;
          const globalEnd = offset + m.end;
          const oppPrefixed = hasBothSides && isPrecededByOpposing(globalEnd, nameLen);
          const sideMismatch =
            hasBothSides &&
            ((!isSlotOpposing && oppPrefixed) ||
              (isSlotOpposing && !oppPrefixed && mirrorOnOtherSide));
          if (!sideMismatch && (!best || m.score > best.score)) {
            best = { score: m.score, end: globalEnd };
          }
          offset = globalEnd;
        }
      }
      if (best) found.push({ slot, end: best.end });
    }
    return found.sort((a, b) => a.end - b.end).map((f) => f.slot);
  }

  private speciesAliases(slug: string): string[] {
    const list: string[] = [slug];
    for (const entry of this.options.dictionaries.species) {
      if (entry.slug === slug) {
        list.push(entry.alias);
      }
    }
    const variants = new Set<string>();
    for (const name of list) {
      for (const v of nameVariants(name)) {
        variants.add(v);
      }
    }
    return Array.from(variants);
  }

  private resolveOpponentSlug(text: string): { slug: string; confidence: number } | null {
    const clean = text.replace(/\s+the\s+.*$/i, "").trim();
    const { species } = this.options.dictionaries;
    const roster = new Set(this.options.p2Roster);
    const inRoster = species.filter((entry) => roster.has(entry.slug));
    const normClean = normalizeOcrToken(clean);
    for (const entry of inRoster) {
      const aliasNorm = normalizeOcrToken(entry.alias);
      if (aliasNorm.length >= 2 && normClean.includes(aliasNorm)) {
        return { slug: entry.slug, confidence: 95 };
      }
      const m = approxFind(normClean, aliasNorm);
      if (m.score >= 0.8) {
        return { slug: entry.slug, confidence: Math.round(m.score * 100) };
      }
    }
    const fromRoster = inRoster.length > 0 ? fuzzyMatchEntity(clean, inRoster) : null;
    if (fromRoster && fromRoster.confidence >= 70) return fromRoster;
    const any = fuzzyMatchEntity(clean, species);
    return any && any.confidence >= 70 ? any : null;
  }

  private resolveOwnIndex(text: string): number {
    const clean = text.replace(/\s+the\s+.*$/i, "").trim();
    const key = normalizeOcrToken(clean);
    let bestIdx = -1;
    let bestScore = 0;
    this.options.myTeam.forEach((member, idx) => {
      for (const name of this.speciesAliases(member.slug)) {
        const m = approxFind(key, name);
        if (m.score >= NAME_THRESHOLD && m.score > bestScore) {
          bestScore = m.score;
          bestIdx = idx;
        }
      }
    });
    return bestIdx;
  }

  private resolveItem(textKey: string): string | null {
    let best: { slug: string; score: number; length: number } | null = null;
    for (const entry of this.options.dictionaries.items) {
      for (const candidate of [entry.alias, entry.slug]) {
        const name = normalizeOcrToken(candidate);
        const minLen = /^[a-z0-9]+$/.test(name) ? 5 : 4;
        if (Array.from(name).length < minLen) continue;
        const { score } = approxFind(textKey, name);
        if (score < 0.85) continue;
        if (!best || score > best.score || (score === best.score && name.length > best.length)) {
          best = { slug: entry.slug, score, length: name.length };
        }
      }
    }
    return best?.slug ?? null;
  }

  // ---------------------------------------------------------------------------
  // 繰り出し・交代
  // ---------------------------------------------------------------------------

  private markLead(t: number): void {
    if (this.leadMs === null) this.leadMs = t;
  }

  /** 手持ちへの戻り（「<トレーナー> withdrew <X>!」 / 「もどれ！ <X>」 等） */
  private onWithdrawn(text: string): boolean {
    const key = normalizeOcrToken(text);
    const isPivotReturn =
      approxFind(key, TOKEN_MODOTTEIKU).score >= 0.72 ||
      approxFind(key, "wentbackto").score >= 0.78;
    const hasOppPrefix =
      key.startsWith("相手の") || key.startsWith("theopposing") || text.trim().startsWith("相手の");
    const isOppWithdraw =
      approxFind(key, TOKEN_HIKKOMETA).score >= 0.75 ||
      approxFind(key, "withdrew").score >= 0.75 ||
      (isPivotReturn && hasOppPrefix);
    const isOwnWithdraw =
      key.includes(TOKEN_MODORE) ||
      approxFind(key, TOKEN_MODORE).score >= 0.75 ||
      approxFind(key, "comeback").score >= 0.75 ||
      (isPivotReturn && !hasOppPrefix);
    const matched =
      isOppWithdraw || isOwnWithdraw || this.patternSets.some((p) => p.matchWithdraw(text, key));
    if (!matched) return false;

    const candidates = isOppWithdraw ? OPP_SLOTS : isOwnWithdraw ? OWN_SLOTS : SLOTS;
    const slots = this.resolveSlots(key, candidates);
    const slot = slots[0];
    if (slot) {
      const withdrawRes = validateWithdraw(this.contractState, slot);
      if (E.isLeft(withdrawRes)) {
        return false;
      }
      this.contractState = withdrawRes.right;
      this.pendingWithdrawSlot = slot;
      const currentMon = this.slots[slot];
      if (currentMon) {
        if (slot.startsWith("p1")) {
          this.lastKnownOwnStatus[currentMon.teamIdx] = this.statusCondition[slot];
        } else {
          this.lastKnownOppStatus[currentMon.slug] = this.statusCondition[slot];
        }
      }
      this.slots[slot] = null;
      this.statusCondition[slot] = null;
      this.volatileStatus[slot] = {};
      this.statStages[slot] = {};
      this.pendingPerishFaint.delete(slot);
    }
    return true;
  }

  /** 相手の「<トレーナー>は <A> と <B> を繰り出した」 */
  private onSentOut(text: string, t: number): boolean {
    const key = normalizeOcrToken(text);
    let names: string[] | null = null;
    for (const p of this.patternSets) {
      const res = p.matchSentOut(text, key);
      if (res) {
        names = res.names;
        break;
      }
    }
    const findRosterNamesInKey = (): string[] => {
      const detected: { slug: string; end: number }[] = [];
      for (const slug of this.options.p2Roster) {
        for (const alias of this.speciesAliases(slug)) {
          const m = approxFind(key, alias);
          if (m.score >= NAME_THRESHOLD) {
            detected.push({ slug, end: m.end });
            break;
          }
        }
      }
      if (detected.length > 0) {
        detected.sort((a, b) => a.end - b.end);
        return detected.map((d) => d.slug);
      }
      return [];
    };

    if (!names || names.length === 0) {
      const hasEmptyOrWithdrawnOpp =
        Boolean(this.pendingWithdrawSlot?.startsWith("p2")) ||
        OPP_SLOTS.some((s) => this.fainted[s] || this.slots[s] === null);
      const isSentOutPhrase =
        key.includes("繰リ出") ||
        key.includes("繰出") ||
        approxFind(key, TOKEN_KURIDASHITA).score >= 0.75 ||
        approxFind(key, TOKEN_KURIDASHI).score >= 0.72 ||
        /\bsent out\b/i.test(text) ||
        (hasEmptyOrWithdrawnOpp && key.includes("ハ") && key.includes("ヲ"));
      if (isSentOutPhrase) {
        names = findRosterNamesInKey();
      }
      if (!names || names.length === 0) return false;
    }

    let resolved = names.map((n) => this.resolveOpponentSlug(n));
    if (resolved.every((r) => r === null)) {
      const fallbackNames = findRosterNamesInKey();
      if (fallbackNames.length > 0) {
        names = fallbackNames;
        resolved = names.map((n) => this.resolveOpponentSlug(n));
      }
    }
    if (resolved.every((r) => r === null)) return false;

    // 2 体同時の場合、メッセージの先頭が向かって右 (p2b)、次が左 (p2a)
    let targets: SlotIdent[];
    if (names.length >= 2) {
      targets = ["p2b", "p2a"];
    } else {
      let preferred: SlotIdent | undefined =
        this.pendingWithdrawSlot && this.pendingWithdrawSlot.startsWith("p2")
          ? this.pendingWithdrawSlot
          : OPP_SLOTS.find((s) => this.fainted[s] || this.slots[s] === null);
      if (!preferred) {
        const turnEvents = this.currentEvents();
        const pivotMoveEv = [...turnEvents]
          .reverse()
          .find(
            (e) =>
              e.verb === "move" &&
              e.args[0]?.startsWith("p2") &&
              /^(?:parting-shot|u-turn|volt-switch|flip-turn|baton-pass|chilly-reception|shed-tail|teleport)$/.test(
                e.args[1] ?? "",
              ),
          );
        if (pivotMoveEv?.args[0]) {
          preferred = pivotMoveEv.args[0] as SlotIdent;
        }
      }
      targets = [preferred ?? "p2a"];
      this.pendingWithdrawSlot = null;
    }

    resolved.forEach((entry, i) => {
      const slot = targets[i];
      if (entry && slot) this.placeOpponent(slot, entry.slug, t, entry.confidence / 100);
    });
    this.markLead(t);
    return true;
  }

  private placeOpponent(slot: SlotIdent, rawSlug: string, t: number, confidence: number): void {
    const baseSlug = rawSlug.replace(/-mega(-[xyz])?$/, "");
    const slug =
      this.oppMegaSlugByBase.get(baseSlug) ?? this.oppMegaSlugByBase.get(rawSlug) ?? baseSlug;
    const current = this.slots[slot];
    if ((current?.slug === slug || current?.slug === baseSlug) && !this.fainted[slot]) return;
    const other = OPP_SLOTS.find((s) => s !== slot);
    if (
      other &&
      (this.slots[other]?.slug === slug || this.slots[other]?.slug === baseSlug) &&
      !this.fainted[other]
    ) {
      return;
    }
    const wasFainted = this.fainted[slot];

    if (this.turns.length === 0) {
      const deployRes = validateLeadDeploy(this.contractState, slot, { slug });
      if (E.isLeft(deployRes)) {
        return;
      }
      this.contractState = deployRes.right;
    } else {
      if (this.contractState.slots[slot].kind === "active") {
        const withdrawRes = validateWithdraw(this.contractState, slot);
        if (E.isRight(withdrawRes)) {
          this.contractState = withdrawRes.right;
        }
      }
      const switchRes = validateSwitchIn(this.contractState, slot, { slug });
      if (E.isLeft(switchRes)) {
        return;
      }
      this.contractState = switchRes.right;
    }

    let idx = this.options.p2Roster.indexOf(baseSlug);
    if (idx < 0) idx = this.options.p2Roster.indexOf(slug);
    if (idx < 0) {
      if (this.options.p2Roster.length >= 6) {
        // すでに6体存在する場合、まだ場に出ていない未選出枠を探して置換
        const activeSlugs = new Set<string>();
        for (const s of Object.values(this.slots)) {
          if (s?.slug) activeSlugs.add(s.slug.replace(/-mega(-[xyz])?$/, ""));
        }
        for (const e of [...this.leadEvents, ...this.turns.flatMap((t) => t.events)]) {
          if (e.verb === "switch" && e.args[0]?.startsWith("p2") && e.args[1]) {
            activeSlugs.add(e.args[1].replace(/-mega(-[xyz])?$/, ""));
          }
        }
        const replaceIdx = this.options.p2Roster.findIndex((s) => !activeSlugs.has(s));
        if (replaceIdx >= 0) {
          this.options.p2Roster[replaceIdx] = baseSlug;
          idx = replaceIdx;
        } else {
          idx = 0;
        }
      } else {
        this.options.p2Roster.push(baseSlug);
        idx = this.options.p2Roster.length - 1;
      }
    }
    this.slots[slot] = {
      slug,
      teamIdx: idx,
      names: Array.from(new Set([...this.speciesAliases(baseSlug), ...this.speciesAliases(slug)])),
    };
    this.statusCondition[slot] =
      this.lastKnownOppStatus[slug] ?? this.lastKnownOppStatus[baseSlug] ?? null;
    this.volatileStatus[slot] = {};
    this.statStages[slot] = {};
    this.pendingPerishFaint.delete(slot);
    if (slug !== baseSlug) {
      this.observedOppSlugs.delete(baseSlug);
    }
    this.observedOppSlugs.add(slug);
    this.fainted[slot] = false;
    if (wasFainted && this.turns.length > 0) {
      this.inEndOfTurnFaintReplacement = true;
    }
    const hpStr = this.lastKnownOppHp[slug] ?? this.lastKnownOppHp[baseSlug] ?? "100%";
    this.currentHp[slot] = hpStr;
    this.lastKnownOppHp[slug] = hpStr;
    this.emit("switch", [slot, slug, hpStr], t, confidence, {
      review: confidence < 0.85,
    });
  }

  private resolveOwnSwitchSlot(): SlotIdent {
    if (this.pendingWithdrawSlot && this.pendingWithdrawSlot.startsWith("p1")) {
      return this.pendingWithdrawSlot;
    }
    const turnEvents = this.currentEvents();
    const pivotMoveEv = [...turnEvents]
      .reverse()
      .find(
        (e) =>
          e.verb === "move" &&
          e.args[0]?.startsWith("p1") &&
          /^(?:parting-shot|u-turn|volt-switch|flip-turn|baton-pass|chilly-reception|shed-tail|teleport)$/.test(
            e.args[1] ?? "",
          ),
      );
    if (pivotMoveEv?.args[0]) {
      const pivotSlot = pivotMoveEv.args[0] as SlotIdent;
      const moveIdx = turnEvents.indexOf(pivotMoveEv);
      const switchedSincePivot = turnEvents
        .slice(moveIdx + 1)
        .some((e) => e.verb === "switch" && e.args[0] === pivotSlot);
      if (!switchedSincePivot) {
        return pivotSlot;
      }
    }
    const faintedOrEmpty = OWN_SLOTS.find((s) => this.fainted[s] || this.slots[s] === null);
    if (faintedOrEmpty) return faintedOrEmpty;
    const turn = this.currentTurn();
    if (turn) {
      if (
        turn.actions[0]?.choice.startsWith("switch ") &&
        !turn.actions[1]?.choice.startsWith("switch ")
      ) {
        return "p1a";
      }
      if (
        turn.actions[1]?.choice.startsWith("switch ") &&
        !turn.actions[0]?.choice.startsWith("switch ")
      ) {
        return "p1b";
      }
    }
    return "p1a";
  }

  /** 自分の「ゆけっ! <A> と <B>!」 / 「ゆけっ! <A>!」 */
  private onGo(text: string, t: number): boolean {
    const key = normalizeOcrToken(text);
    let names: string[] | null = null;
    for (const p of this.patternSets) {
      const res = p.matchGo(text, key);
      if (res) {
        names = res.names;
        break;
      }
    }
    // 先発繰り出し（turns.length === 0 かつ P1 先発未確定）では「と / and」の OCR 崩れで
    // goTwoRegexes / goOneRegexes が 2 体を正しく解決できないことがあるため、
    // 2 体以上の有効インデックスが揃わなかった場合はテキスト全体から myTeam を走査して 2 体同時繰り出しする
    const isP1LeadDeploy =
      this.turns.length === 0 && (this.slots.p1a === null || this.slots.p1b === null);
    const resolvedFromNames = names ? names.map((n) => this.resolveOwnIndex(n)) : [];
    const distinctValidFromNames = new Set(resolvedFromNames.filter((i) => i >= 0));
    if (!names || names.length === 0 || (isP1LeadDeploy && distinctValidFromNames.size < 2)) {
      const isGoPhrase =
        key.includes(TOKEN_YUKE) ||
        key.includes(TOKEN_IKE) ||
        approxFind(key, TOKEN_YUKE).score >= 0.72 ||
        approxFind(key, TOKEN_IKE).score >= 0.72 ||
        /\bgo[l1I]?[!1lI]?/i.test(text);

      const detected: { idx: number; end: number }[] = [];
      this.options.myTeam.forEach((member, idx) => {
        for (const alias of this.speciesAliases(member.slug)) {
          const m = approxFind(key, alias);
          if (m.score >= NAME_THRESHOLD) {
            detected.push({ idx, end: m.end });
            break;
          }
        }
      });

      if (isP1LeadDeploy && detected.length >= 2) {
        detected.sort((a, b) => a.end - b.end);
        const idxA = detected[0]!.idx;
        const idxB = detected[1]!.idx;
        if (idxA !== idxB) {
          this.placeOwn("p1a", idxA, t, false);
          this.placeOwn("p1b", idxB, t, false);
          this.markLead(t);
          return true;
        }
      }
      if (!names || names.length === 0) {
        if (isGoPhrase && detected.length >= 1) {
          const idx = detected[0]!.idx;
          const preferred = this.resolveOwnSwitchSlot();
          this.pendingWithdrawSlot = null;
          this.placeOwn(preferred, idx, t, false);
          return true;
        }
        return false;
      }
    }

    const indices = resolvedFromNames;
    const validIndices = indices.filter((i) => i >= 0);
    if (validIndices.length === 0) return false;

    if (names.length >= 2 && validIndices.length >= 2) {
      indices.forEach((idx, i) => {
        const slot = OWN_SLOTS[i];
        if (idx >= 0 && slot) this.placeOwn(slot, idx, t, false);
      });
    } else {
      const idx = validIndices[0]!;
      const preferred = this.resolveOwnSwitchSlot();
      this.pendingWithdrawSlot = null;
      this.placeOwn(preferred, idx, t, false);
    }
    this.markLead(t);
    return true;
  }

  deployLeadsIfUnset(p1Indices: readonly [number, number], t: number): void {
    if (this.turns.length > 0) return;
    const [idxA, idxB] = p1Indices;
    if (idxA === idxB || idxA < 0 || idxB < 0) return;
    if (this.slots["p1a"] === null) {
      this.placeOwn("p1a", idxA, t, false);
    }
    if (this.slots["p1b"] === null) {
      this.placeOwn("p1b", idxB, t, false);
    }
    this.markLead(t);
  }

  /** ターン開始時等にHUDで当該スロットの生存ポケモンが判明した場合、欠落していた交代を補完する */
  reconcileOwnActiveSlot(slot: "p1a" | "p1b", teamIdx: number, t: number): void {
    const current = this.slots[slot];
    if (current?.teamIdx === teamIdx && !this.fainted[slot]) return;
    const otherSlot = slot === "p1a" ? "p1b" : "p1a";
    if (this.slots[otherSlot]?.teamIdx === teamIdx && !this.fainted[otherSlot]) return;
    if (this.faintedOwnTeamIndices.has(teamIdx)) return;
    this.placeOwn(slot, teamIdx, t, false);
  }

  private placeOwn(slot: SlotIdent, teamIdx: number, t: number, guessedSlot: boolean): void {
    const member = this.options.myTeam[teamIdx];
    if (!member) return;
    const current = this.slots[slot];
    if (current?.teamIdx === teamIdx && !this.fainted[slot]) return;

    const wasFainted = this.fainted[slot];
    const seenBefore = this.observedOwnIndices.includes(teamIdx);
    if (!seenBefore) this.observedOwnIndices.push(teamIdx);

    const activeSlug = this.ownMegaSlugByTeamIdx.get(teamIdx) ?? member.slug;

    if (this.turns.length === 0) {
      const deployRes = validateLeadDeploy(this.contractState, slot, {
        slug: activeSlug,
        teamIdx,
      });
      if (E.isLeft(deployRes)) {
        return;
      }
      this.contractState = deployRes.right;
    } else {
      if (this.contractState.slots[slot].kind === "active") {
        const withdrawRes = validateWithdraw(this.contractState, slot);
        if (E.isRight(withdrawRes)) {
          this.contractState = withdrawRes.right;
        }
      }
      const switchRes = validateSwitchIn(this.contractState, slot, {
        slug: activeSlug,
        teamIdx,
      });
      if (E.isLeft(switchRes)) {
        return;
      }
      this.contractState = switchRes.right;
    }

    this.slots[slot] = {
      slug: activeSlug,
      teamIdx,
      names: Array.from(
        new Set([...this.speciesAliases(member.slug), ...this.speciesAliases(activeSlug)]),
      ),
    };
    this.statusCondition[slot] = this.lastKnownOwnStatus[teamIdx] ?? null;
    this.volatileStatus[slot] = {};
    this.statStages[slot] = {};
    this.pendingPerishFaint.delete(slot);
    this.fainted[slot] = false;
    if (wasFainted && this.turns.length > 0) {
      this.inEndOfTurnFaintReplacement = true;
    }
    this.faintedOwnTeamIndices.delete(teamIdx);

    const maxHp = this.options.p1MaxHp(teamIdx);
    const initialHp = `${maxHp}/${maxHp}`;
    let hpStr = this.lastKnownOwnHp[teamIdx] ?? initialHp;

    const pctMatch = /^(\d+)%$/.exec(hpStr);
    if (pctMatch) {
      const pct = parseInt(pctMatch[1]!, 10);
      const curr = Math.round((maxHp * pct) / 100);
      hpStr = `${curr}/${maxHp}`;
    }

    this.currentHp[slot] = hpStr;
    this.lastKnownOwnHp[teamIdx] = hpStr;
    this.emit("switch", [slot, activeSlug, hpStr], t, 1, {
      review: guessedSlot,
    });
    if (!wasFainted && this.currentTurn()) this.setAction(slot, `switch ${activeSlug}`);
  }

  // ---------------------------------------------------------------------------
  // メガシンカ
  // ---------------------------------------------------------------------------

  /** メガシンカ反応メッセージ・前兆演出 */
  private onMegaReaction(text: string, key: string, _t: number): boolean {
    let left: string | null = null;
    for (const p of this.patternSets) {
      const res = p.matchMegaReaction(text, key);
      if (res) {
        left = normalizeOcrToken(res.leftPart);
        break;
      }
    }
    if (!left) return false;
    const item = this.resolveItem(left);
    const slot = this.resolveSlots(left)[0];
    if (item && slot) {
      this.megaStone[slot] = item;
    }
    return true;
  }

  /** 「<X> は メガシンカした!」 */
  private onMegaEvolved(text: string, key: string, t: number): boolean {
    let match: { headKey: string } | null = null;
    for (const p of this.patternSets) {
      const res = p.matchMegaEvolved(text, key);
      if (res) {
        match = res;
        break;
      }
    }
    if (!match) return false;

    const slot = this.resolveSlots(match.headKey)[0];
    const mon = slot ? this.slots[slot] : null;
    if (!slot || !mon) return false;

    const baseSlug = mon.slug.replace(/-mega.*$|-eternal$/, "");
    let megaSlug = `${baseSlug}-mega`;

    const stone =
      this.megaStone[slot] ??
      (slot === "p1a" || slot === "p1b" ? this.options.p1ItemSlug(mon.teamIdx) : null);
    const resolvedByStone = stone ? MEGA_BY_STONE_SLUG.get(stone) : undefined;
    if (resolvedByStone) {
      megaSlug = resolvedByStone.megaSlug;
    } else {
      const suffix = stone?.endsWith("-y")
        ? "-mega-y"
        : stone?.endsWith("-x")
          ? "-mega-x"
          : stone?.endsWith("-z")
            ? "-mega-z"
            : "-mega";
      megaSlug = `${baseSlug}${suffix}`;
      if (!VALID_SPECIES_SLUGS.has(megaSlug)) {
        const speciesId = SPECIES_ID_BY_SLUG.get(baseSlug);
        const candidates =
          speciesId !== undefined ? MEGA_SLUGS_BY_SPECIES_ID.get(speciesId) : undefined;
        if (candidates && candidates.length > 0) {
          megaSlug = candidates.find((c) => c.endsWith(suffix)) ?? candidates[0]!;
        }
      }
    }

    const ev = this.emit("mega", [slot, megaSlug], t, 0.98, { review: false, unique: true });
    const prevSlug = mon.slug;
    if (this.slots[slot]) {
      this.slots[slot] = {
        ...this.slots[slot]!,
        slug: megaSlug,
        names: Array.from(new Set([...this.slots[slot]!.names, ...this.speciesAliases(megaSlug)])),
      };
    }
    if (slot === "p1a" || slot === "p1b") {
      this.ownMegaSlugByTeamIdx.set(mon.teamIdx, megaSlug);
    } else {
      this.oppMegaSlugByBase.set(prevSlug, megaSlug);
      this.oppMegaSlugByBase.set(baseSlug, megaSlug);
      if (this.observedOppSlugs.has(prevSlug)) {
        this.observedOppSlugs.delete(prevSlug);
        this.observedOppSlugs.add(megaSlug);
      }
      if (this.lastKnownOppHp[prevSlug] !== undefined) {
        this.lastKnownOppHp[megaSlug] = this.lastKnownOppHp[prevSlug]!;
      }
      if (this.lastKnownOppStatus[prevSlug] !== undefined) {
        this.lastKnownOppStatus[megaSlug] = this.lastKnownOppStatus[prevSlug]!;
      }
    }
    const turn = this.currentTurn();
    if (ev && turn && (slot === "p1a" || slot === "p1b")) turn.mega[slot] = true;
    return true;
  }

  // ---------------------------------------------------------------------------
  // 技・防御・ひんし
  // ---------------------------------------------------------------------------

  /** 「<X> は <技> を使った!」 */
  private onMoveUsed(text: string, t: number): boolean {
    const key = normalizeOcrToken(text);
    let match: { actorPart: string; movePart: string; isOpposing?: boolean } | null = null;
    for (const p of this.patternSets) {
      const res = p.matchMoveUsed(text, key);
      if (res) {
        match = res;
        break;
      }
    }
    if (!match) return false;

    const head = normalizeOcrToken(match.actorPart);
    const actorKey = head.replace(/^(?:相手の|相手|theopposing)/i, "");
    if (!actorKey) return false;
    let isOpposing =
      Boolean(match.isOpposing) ||
      this.patternSets.some((p) =>
        p.opposingPrefixes.some((prefix) => approxFind(head, prefix).score >= 0.8),
      );
    const cleanMovePart = match.movePart.replace(/[!！/7|"'”’].*$/, "").trim() || match.movePart;

    const matchedOwnActor = this.resolveSlots(head, OWN_SLOTS);
    const matchedOppActor = this.resolveSlots(head, OPP_SLOTS);
    if (matchedOwnActor.length === 0 && matchedOppActor.length > 0) {
      isOpposing = true;
    } else if (matchedOwnActor.length > 0 && matchedOppActor.length === 0 && !isOpposing) {
      isOpposing = false;
    }

    let move = fuzzyMatchEntity(cleanMovePart, this.options.dictionaries.moves);
    if (!isOpposing) {
      const p1ActiveMoveSlugs = new Set<string>();
      for (const s of matchedOwnActor.length > 0 ? matchedOwnActor : OWN_SLOTS) {
        const mon = this.slots[s];
        if (!mon || this.fainted[s]) continue;
        for (const mSlug of this.options.p1Moves?.(mon.teamIdx) ?? []) {
          p1ActiveMoveSlugs.add(mSlug);
        }
      }
      if (p1ActiveMoveSlugs.size > 0 && (!move || !p1ActiveMoveSlugs.has(move.slug))) {
        const p1MoveEntries = this.options.dictionaries.moves.filter((e) =>
          p1ActiveMoveSlugs.has(e.slug),
        );
        const p1MatchedMove = fuzzyMatchEntity(cleanMovePart, p1MoveEntries);
        if (p1MatchedMove && p1MatchedMove.confidence >= 65) {
          move = p1MatchedMove;
        }
      }
    }
    if (!move || move.confidence < 72) return false;

    // 画面上に「相手の」「The opposing」等のプレフィックスがない場合のみ、パーティ情報から自軍/敵軍を判定
    const ownTeamIdx = this.resolveOwnIndex(actorKey);
    if (!isOpposing) {
      const isP1ExclusiveMon =
        ownTeamIdx >= 0 && !this.observedOppSlugs.has(this.options.myTeam[ownTeamIdx]?.slug ?? "");
      if (isP1ExclusiveMon) {
        isOpposing = false;
      } else {
        const p1ActiveSlots = OWN_SLOTS.filter((s) => this.slots[s] !== null && !this.fainted[s]);
        const p1KnowsMove = p1ActiveSlots.some((s) => {
          const mon = this.slots[s];
          if (!mon) return false;
          const moves = this.options.p1Moves?.(mon.teamIdx) ?? [];
          return moves.includes(move.slug);
        });
        if (p1ActiveSlots.length > 0 && !p1KnowsMove) {
          isOpposing = true;
        }
      }
    }

    const candidates = isOpposing ? OPP_SLOTS : OWN_SLOTS;
    const matched = this.resolveSlots(head, candidates);

    let slot: SlotIdent | undefined = matched[0];

    // 自軍スロットの場合、対象ポケモンまたは技スラッグを実際に覚えているポケモンがいるスロットを優先して特定する
    if (!isOpposing && (!slot || matched.length === 0)) {
      const slotWithMove = OWN_SLOTS.find((s) => {
        const mon = this.slots[s];
        if (!mon || this.fainted[s]) return false;
        if (ownTeamIdx >= 0 && mon.teamIdx === ownTeamIdx) return true;
        const moves = this.options.p1Moves?.(mon.teamIdx) ?? [];
        return moves.includes(move.slug);
      });
      if (slotWithMove) {
        slot = slotWithMove;
      }
    }

    // 候補スロットの中で今ターン未行動のスロットを優先する
    const currentTurnEvents = this.currentEvents();
    const actedSlots = new Set(
      currentTurnEvents.filter((e) => e.verb === "move").map((e) => e.args[0]),
    );

    if (slot && actedSlots.has(slot)) {
      // 同一スロットが既に今ターン技を使用済みの場合、重複ログまたは二重行動なので無視する
      return false;
    }

    if (!slot) {
      const unactedSlot = candidates.find(
        (s) => this.slots[s] !== null && !this.fainted[s] && !actedSlots.has(s),
      );
      slot = unactedSlot ?? candidates.find((s) => this.slots[s] !== null);
    }

    if (!slot) return false;

    const moveRes = validateMoveExecution(this.contractState, slot, move.slug);
    if (E.isLeft(moveRes)) {
      return false;
    }
    this.contractState = moveRes.right;

    this.pendingCrit = false;
    const ev = this.emit("move", [slot, move.slug], t, move.confidence / 100, {
      review: matched.length === 0 || move.confidence < 80,
      unique: true,
    });
    if (ev) this.setAction(slot, move.slug);
    return true;
  }

  /** 「<X> flinched and couldn't move!」等の行動不能メッセージ */
  private onCantMove(key: string, t: number): boolean {
    let matchedPhrase = "";
    let matchedReason = "";
    let bestScore = 0;
    let matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.cantPhrases) {
        if (def.mustInclude && approxFind(key, def.mustInclude).score < 0.72) continue;
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchedPhrase = def.phrase;
          matchedReason = def.reason;
          matchEnd = found.end;
        }
      }
    }
    if (!matchedReason) return false;

    const headKey = key.slice(0, Math.max(0, matchEnd - matchedPhrase.length));
    const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
    if (!slot) return false;

    if (matchedReason === "slp" || matchedReason === "par" || matchedReason === "frz") {
      const cantRes = validateCantMove(this.contractState, slot, matchedReason);
      if (E.isLeft(cantRes)) {
        return false;
      }
      this.contractState = cantRes.right;
    }

    this.emit("cant", [slot, matchedReason], t, bestScore, {
      review: false,
      unique: true,
    });
    return true;
  }

  /** 「<X> fell asleep!」「<X> grew drowsy!」「<X>は 眠ってしまった！」「<X>の 眠気を 誘った！」等 */
  private onStatus(key: string, t: number): boolean {
    let matchedDef: {
      phrase: string;
      status: string;
      isVolatile?: boolean;
      mustInclude?: string;
      targetPosition?: "first" | "last";
    } | null = null;
    let bestScore = 0;
    let matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.statusPhrases) {
        if (def.mustInclude && approxFind(key, def.mustInclude).score < 0.72) continue;
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchedDef = def;
          matchEnd = found.end;
        }
      }
    }
    if (!matchedDef) return false;

    const headKey = key.slice(0, Math.max(0, matchEnd - matchedDef.phrase.length));
    const allSlots = this.resolveSlots(key);
    let slot: SlotIdent | undefined;
    if (matchedDef.targetPosition === "last") {
      slot = allSlots[allSlots.length - 1];
    } else if (matchedDef.targetPosition === "first") {
      slot = allSlots[0] ?? this.resolveSlots(headKey)[0];
    } else {
      slot = this.resolveSlots(headKey)[0] ?? allSlots[0];
    }
    if (!slot) return false;

    if (matchedDef.isVolatile) {
      if (matchedDef.status === "yawn") {
        this.volatileStatus[slot] = { ...this.volatileStatus[slot], yawn: 1 };
      } else {
        this.volatileStatus[slot] = { ...this.volatileStatus[slot], [matchedDef.status]: true };
      }
      if (matchedDef.status === "follow-me") {
        return true;
      }
      this.emit("status", [slot, `+${matchedDef.status}`], t, bestScore, {
        review: false,
        unique: true,
      });
    } else {
      const isMajor =
        matchedDef.status === "slp" ||
        matchedDef.status === "brn" ||
        matchedDef.status === "frz" ||
        matchedDef.status === "par" ||
        matchedDef.status === "psn" ||
        matchedDef.status === "tox";
      if (isMajor) {
        const statusRes = validateStatusInflict(
          this.contractState,
          slot,
          matchedDef.status as unknown as Parameters<typeof validateStatusInflict>[2],
        );
        if (E.isLeft(statusRes)) {
          return false;
        }
        this.contractState = statusRes.right;
      }
      this.statusCondition[slot] = matchedDef.status;
      const mon = this.slots[slot];
      if (mon) {
        if (slot.startsWith("p1")) {
          this.lastKnownOwnStatus[mon.teamIdx] = matchedDef.status;
        } else {
          this.lastKnownOppStatus[mon.slug] = matchedDef.status;
        }
      }
      if (matchedDef.status === "slp" && this.volatileStatus[slot]?.yawn) {
        delete this.volatileStatus[slot].yawn;
      }
      this.emit("status", [slot, `+${matchedDef.status}`], t, bestScore, {
        review: false,
        unique: true,
      });
    }

    return true;
  }

  /** 「<X> woke up!」「<X>は 目を 覚ました！」等の状態異常・揮発性状態回復 */
  private onCure(key: string, t: number): boolean {
    let matchedDef: { phrase: string; status: string; isVolatile?: boolean } | null = null;
    let bestScore = 0;
    let matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.curePhrases) {
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchedDef = def;
          matchEnd = found.end;
        }
      }
    }
    if (!matchedDef) return false;

    if (matchedDef.status === "all") {
      for (const s of SLOTS) {
        if (this.statusCondition[s]) {
          const prev = this.statusCondition[s]!;
          this.statusCondition[s] = null;
          const mon = this.slots[s];
          if (mon) {
            if (s.startsWith("p1")) this.lastKnownOwnStatus[mon.teamIdx] = null;
            else this.lastKnownOppStatus[mon.slug] = null;
          }
          this.emit("status", [s, `-${prev}`], t, bestScore, { review: false, unique: true });
        }
      }
      return true;
    }

    const headKey = key.slice(0, Math.max(0, matchEnd - matchedDef.phrase.length));
    const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
    if (!slot) return false;

    if (matchedDef.isVolatile) {
      if (matchedDef.status === "confusion") {
        const cureRes = validateStatusCure(this.contractState, slot, "confusion");
        if (E.isLeft(cureRes)) {
          return false;
        }
        this.contractState = cureRes.right;
      }
      if (this.volatileStatus[slot]?.[matchedDef.status]) {
        delete this.volatileStatus[slot][matchedDef.status];
      }
      this.emit("status", [slot, `-${matchedDef.status}`], t, bestScore, {
        review: false,
        unique: true,
      });
    } else {
      const cureTarget =
        matchedDef.status === "status"
          ? (this.statusCondition[slot] as unknown as Parameters<typeof validateStatusCure>[2])
          : (matchedDef.status as unknown as Parameters<typeof validateStatusCure>[2]);
      if (cureTarget) {
        const cureRes = validateStatusCure(this.contractState, slot, cureTarget);
        if (E.isLeft(cureRes)) {
          return false;
        }
        this.contractState = cureRes.right;
      }
      const prevStatus =
        this.statusCondition[slot] ??
        (matchedDef.status === "status" ? "status" : matchedDef.status);
      this.statusCondition[slot] = null;
      const mon = this.slots[slot];
      if (mon) {
        if (slot.startsWith("p1")) {
          this.lastKnownOwnStatus[mon.teamIdx] = null;
        } else {
          this.lastKnownOppStatus[mon.slug] = null;
        }
      }
      this.emit("status", [slot, `-${prevStatus}`], t, bestScore, {
        review: false,
        unique: true,
      });
    }

    return true;
  }

  /** 「A critical hit!」 */
  private onCriticalHit(key: string, _t: number): boolean {
    let matched = false;
    for (const p of this.patternSets) {
      if (p.critPhrases.some((phrase) => approxFind(key, phrase).score >= PHRASE_THRESHOLD)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;

    const events = this.currentEvents();
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!;
      if (ev.verb === "move") break;
      if (ev.verb === "damage") {
        const isResidual = Boolean(ev.bracket && RESIDUAL_DAMAGE_BRACKETS.has(ev.bracket));
        if (!isResidual) {
          ev.bracket = ev.bracket
            ? ev.bracket.includes("crit")
              ? ev.bracket
              : `${ev.bracket}, crit`
            : "crit";
          this.pendingCrit = false;
          return true;
        }
      }
    }
    this.pendingCrit = true;
    return true;
  }

  /** 「It's super effective on <X>!」 / 「It's not very effective on <X>!」 */
  private onEffectiveness(key: string, t: number): boolean {
    let matched = false;
    for (const p of this.patternSets) {
      for (const def of p.effectivenessPhrases) {
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD) {
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
    if (!matched) return false;
    // OCR が 2 行（例: "It's super effective!\nA critical hit!"）を同時取得していた場合は急所も反映
    this.onCriticalHit(key, t);
    return true;
  }

  /** 「But it failed!」「<X> avoided the attack!」「It doesn't affect <X>...」等の技不発・回避・無効 */
  private onMoveOutcome(key: string, _t: number): boolean {
    let outcome: "missed" | "failed" | "immune" | null = null;
    let matchedPhrase = "";
    let matchEnd = 0;
    let bestScore = 0;

    for (const p of this.patternSets) {
      for (const def of p.moveOutcomePhrases) {
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          outcome = def.outcome;
          matchedPhrase = def.phrase;
          matchEnd = found.end;
        }
      }
    }
    if (!outcome) return false;

    const events = this.currentEvents();
    const lastMove = [...events].reverse().find((ev) => ev.verb === "move");
    if (lastMove) {
      if (!lastMove.comment) {
        lastMove.comment = outcome;
      }
      if (outcome === "missed" || outcome === "immune") {
        const headKey = key.slice(0, Math.max(0, matchEnd - matchedPhrase.length));
        const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
        const moveActor = lastMove.args[0];
        const moveId = lastMove.args[1] ?? "";
        if (
          slot &&
          slot !== moveActor &&
          !isMultiTargetMove(moveId) &&
          !lastMove.args.includes("->")
        ) {
          lastMove.args.push("->", slot);
        }
      }
    }
    return true;
  }

  /** 味方または相手の場の状態（おいかぜ、リフレクター、ひかりのかべ、オーロラベール、しんぴのまもり、ステルスロック、まきびし、どくびし、ねばねばネット） */
  private onSideCondition(key: string, t: number): boolean {
    let matched: {
      phrase: string;
      condition: string;
      side: "p1" | "p2";
      on: boolean;
    } | null = null;
    let bestScore = 0;

    for (const p of this.patternSets) {
      for (const def of p.sidePhrases) {
        const found = approxFind(key, def.phrase);
        if (
          found.score >= PHRASE_THRESHOLD &&
          (found.score > bestScore ||
            (found.score === bestScore && (!matched || def.phrase.length > matched.phrase.length)))
        ) {
          bestScore = found.score;
          matched = def;
        }
      }
    }
    if (!matched) return false;

    const { side, condition, on } = matched;
    if (on) {
      const currentLayers = this.sideConditions[side][condition] ?? 0;
      const nextLayers =
        condition === "spikes" || condition === "toxic-spikes" ? currentLayers + 1 : 1;
      this.sideConditions[side][condition] = nextLayers;
      this.contractState = {
        ...this.contractState,
        sideConditions: {
          ...this.contractState.sideConditions,
          [side]: {
            ...this.contractState.sideConditions[side],
            [condition]: nextLayers,
          },
        },
      };
      this.emit("side", [side, `+${condition}`], t, bestScore, {
        review: false,
        unique: condition !== "spikes" && condition !== "toxic-spikes",
      });
    } else {
      const endRes = validateSideConditionEnd(
        this.contractState,
        side,
        condition as unknown as Parameters<typeof validateSideConditionEnd>[2],
      );
      if (E.isLeft(endRes)) {
        return false;
      }
      this.contractState = endRes.right;
      delete this.sideConditions[side][condition];
      this.emit("side", [side, `-${condition}`], t, bestScore, {
        review: false,
        unique: true,
      });
    }
    return true;
  }

  /** サイドチェンジ、コートチェンジ、かたづけ、はらだいこ、いかりのつぼ等の特殊効果メッセージ */
  private onSpecialMoveEffect(key: string, t: number): boolean {
    for (const p of this.patternSets) {
      if (p.allySwitchPhrases.some((ph) => approxFind(key, ph).score >= PHRASE_THRESHOLD)) {
        const slots = this.resolveSlots(key);
        const s1 = slots[0];
        const s2 = slots[1];
        if (s1 && s2 && s1.slice(0, 2) === s2.slice(0, 2)) {
          const tmpMon = this.slots[s1];
          this.slots[s1] = this.slots[s2];
          this.slots[s2] = tmpMon;
          const tmpHp = this.currentHp[s1];
          this.currentHp[s1] = this.currentHp[s2];
          this.currentHp[s2] = tmpHp;
          const tmpSt = this.statusCondition[s1];
          this.statusCondition[s1] = this.statusCondition[s2];
          this.statusCondition[s2] = tmpSt;
          const tmpVol = this.volatileStatus[s1];
          this.volatileStatus[s1] = this.volatileStatus[s2];
          this.volatileStatus[s2] = tmpVol;
          const tmpBst = this.statStages[s1];
          this.statStages[s1] = this.statStages[s2];
          this.statStages[s2] = tmpBst;
        }
        return true;
      }

      if (p.courtChangePhrases.some((ph) => approxFind(key, ph).score >= PHRASE_THRESHOLD)) {
        const tmpP1 = { ...this.sideConditions.p1 };
        this.sideConditions.p1 = { ...this.sideConditions.p2 };
        this.sideConditions.p2 = tmpP1;
        this.emit("field", ["court-change"], t, 0.95, { review: false, unique: true });
        return true;
      }

      if (p.tidyUpPhrases.some((ph) => approxFind(key, ph).score >= PHRASE_THRESHOLD)) {
        for (const s of SLOTS) {
          delete this.volatileStatus[s].substitute;
        }
        for (const side of ["p1", "p2"] as const) {
          delete this.sideConditions[side]["stealth-rock"];
          delete this.sideConditions[side]["spikes"];
          delete this.sideConditions[side]["toxic-spikes"];
          delete this.sideConditions[side]["sticky-web"];
        }
        return true;
      }

      for (const ph of p.bellyDrumPhrases) {
        const found = approxFind(key, ph);
        if (found.score >= PHRASE_THRESHOLD) {
          const headKey = key.slice(0, Math.max(0, found.end - ph.length));
          const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
          if (!slot) return false;
          this.statStages[slot] = { ...this.statStages[slot], atk: 6 };
          this.emit("boost", [slot, "atk", "+6"], t, found.score, { review: false, unique: true });
          return true;
        }
      }

      for (const ph of p.angerPointPhrases) {
        const found = approxFind(key, ph);
        if (found.score >= PHRASE_THRESHOLD) {
          const headKey = key.slice(0, Math.max(0, found.end - ph.length));
          const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
          if (!slot) return false;
          this.statStages[slot] = { ...this.statStages[slot], atk: 6 };
          this.emit("boost", [slot, "atk", "+6"], t, found.score, { review: false, unique: true });
          return true;
        }
      }
    }
    return false;
  }

  /** クリアスモッグ・くろいきり・ひっくりかえす等の能力変化リセット／反転 */
  private onStatReset(key: string, t: number): boolean {
    for (const p of this.patternSets) {
      for (const def of p.statResetDefs) {
        if (def.isItem) continue;
        const found = approxFind(key, def.phrase);
        if (found.score < PHRASE_THRESHOLD) continue;
        if (def.scope === "all") {
          for (const s of SLOTS) {
            this.statStages[s] = {};
          }
          this.emit("clearallboost", [], t, found.score, { review: false, unique: true });
          return true;
        }
        if (def.scope === "single") {
          const headKey = key.slice(0, Math.max(0, found.end - def.phrase.length));
          const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
          if (!slot) return false;
          this.statStages[slot] = {};
          this.emit("clearboost", [slot], t, found.score, { review: false, unique: true });
          return true;
        }
        if (def.scope === "invert") {
          const headKey = key.slice(0, Math.max(0, found.end - def.phrase.length));
          const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
          if (!slot) return false;
          const inverted: Record<string, number> = {};
          for (const [stat, val] of Object.entries(this.statStages[slot])) {
            if (val !== 0) inverted[stat] = -val;
          }
          this.statStages[slot] = inverted;
          this.emit("invertboost", [slot], t, found.score, { review: false, unique: true });
          return true;
        }
      }
    }
    return false;
  }

  /** 「<X> returned its stats to normal using its White Herb!」等のアイテム発動メッセージ */
  private onItemMessage(key: string, t: number): boolean {
    let bestScore = 0;
    let matchEnd = 0;
    let matchedPhrase = "";
    for (const p of this.patternSets) {
      for (const phrase of p.statResetPhrases) {
        const found = approxFind(key, phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchEnd = found.end;
          matchedPhrase = phrase;
        }
      }
    }
    if (matchedPhrase) {
      const headKey = key.slice(0, Math.max(0, matchEnd - matchedPhrase.length));
      const slot = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
      if (!slot || !this.slots[slot]) return false;

      for (const [stat, stage] of Object.entries(this.statStages[slot])) {
        if (stage < 0) {
          delete this.statStages[slot][stat];
        }
      }

      const itemSlug = this.resolveItem(key) ?? "white-herb";
      this.emit("item", [slot, itemSlug], t, bestScore, {
        review: false,
        unique: true,
      });
      return true;
    }

    let matchedItemDef: {
      phrase: string;
      item?: string;
      action?: string;
      mustInclude?: string;
      targetPosition?: "first" | "last";
    } | null = null;
    bestScore = 0;
    matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.itemEffectPhrases) {
        if (def.mustInclude && approxFind(key, def.mustInclude).score < 0.72) continue;
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchedItemDef = def;
          matchEnd = found.end;
        }
      }
    }
    if (!matchedItemDef) return false;

    const headKey = key.slice(0, Math.max(0, matchEnd - matchedItemDef.phrase.length));
    const allSlots = this.resolveSlots(key);
    let slot: SlotIdent | undefined;
    if (matchedItemDef.targetPosition === "last") {
      slot = allSlots[allSlots.length - 1];
    } else if (matchedItemDef.targetPosition === "first") {
      slot = allSlots[0] ?? this.resolveSlots(headKey)[0];
    } else {
      slot = this.resolveSlots(headKey)[0] ?? allSlots[0];
    }
    if (!slot || !this.slots[slot]) return false;

    const itemSlug = matchedItemDef.item ?? this.resolveItem(key);
    if (!itemSlug || itemSlug === "item") return false;
    if (itemSlug === "focus-sash" || matchedItemDef.action === "endure") {
      const mon = this.slots[slot];
      const oneHp = slot.startsWith("p1") && mon ? `1/${this.options.p1MaxHp(mon.teamIdx)}` : "1%";
      this.currentHp[slot] = oneHp;
      if (mon) {
        if (slot.startsWith("p1")) this.lastKnownOwnHp[mon.teamIdx] = oneHp;
        else this.lastKnownOppHp[mon.slug] = oneHp;
      }
      if (matchedItemDef.action === "endure") {
        const existingSash = this.currentEvents().find(
          (ev) => ev.verb === "item" && ev.args[0] === slot && ev.args[1] === "focus-sash",
        );
        if (existingSash) {
          existingSash.args = [slot, "focus-sash", "endure"];
          return true;
        }
        if (!matchedItemDef.item) {
          return true;
        }
      }
    }
    if (matchedItemDef.action === "switch-self" || matchedItemDef.action === "switch-target") {
      this.pendingWithdrawSlot = slot;
    }

    const args = matchedItemDef.action ? [slot, itemSlug, matchedItemDef.action] : [slot, itemSlug];
    this.emit("item", args, t, bestScore, {
      review: false,
      unique: true,
    });
    return true;
  }

  /** 「<X> is buffeted by the sandstorm!」 / 「<X> lost some of its HP!」等の定数・反動ダメージ */
  private onResidualDamage(_text: string, key: string, t: number): boolean {
    let matchedPhrase = "";
    let matchedEffect = "";
    let bestScore = 0;
    let matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.residualDamagePhrases) {
        if (def.mustInclude && approxFind(key, def.mustInclude).score < 0.72) continue;
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          matchedPhrase = def.phrase;
          matchedEffect = def.effect;
          matchEnd = found.end;
        }
      }
    }
    if (!matchedEffect) return false;

    const headKey = key.slice(0, Math.max(0, matchEnd - matchedPhrase.length));
    let slot: SlotIdent | undefined = this.resolveSlots(headKey)[0] ?? this.resolveSlots(key)[0];
    if (!slot) {
      const recentUnbracketed = [...this.currentEvents()]
        .reverse()
        .find((ev) => ev.verb === "damage" && !ev.bracket && Math.abs(t - ev.t) <= 2000);
      slot = recentUnbracketed?.args[0] as SlotIdent | undefined;
    }
    if (!slot || !this.slots[slot] || this.fainted[slot]) return false;

    if (
      matchedEffect === "sandstorm" ||
      matchedEffect === "poison" ||
      matchedEffect === "burn" ||
      matchedEffect === "life-orb"
    ) {
      const residualRes = validateResidualDamage(this.contractState, slot, matchedEffect);
      if (E.isLeft(residualRes)) {
        return false;
      }
      this.contractState = residualRes.right;
    }

    const mon = this.slots[slot]!;
    const isOwn = slot.startsWith("p1");
    const maxHp = isOwn ? this.options.p1MaxHp(mon.teamIdx) : 100;

    const calcResidualAfter = (bHp: string): string => {
      if (isOwn) {
        const m = /^(\d+)\/(\d+)$/.exec(bHp);
        if (m) {
          const curr = parseInt(m[1]!, 10);
          let dmg: number;
          if (matchedEffect === "life-orb") {
            dmg = Math.max(1, Math.floor(maxHp / 10));
          } else if (matchedEffect === "curse") {
            dmg = Math.max(1, Math.floor(maxHp / 4));
          } else if (matchedEffect === "crash") {
            dmg = Math.max(1, Math.floor(maxHp / 2));
          } else if (
            matchedEffect === "poison" ||
            matchedEffect === "leech-seed" ||
            matchedEffect === "spikes" ||
            matchedEffect === "stealth-rock"
          ) {
            dmg = Math.max(1, Math.floor(maxHp / 8));
          } else {
            dmg = Math.max(1, Math.floor(maxHp / 16));
          }
          return `${Math.max(0, curr - dmg)}/${maxHp}`;
        }
      } else {
        const m = /^(\d+)%$/.exec(bHp);
        if (m) {
          const currPct = parseInt(m[1]!, 10);
          let dmgPct = 6;
          if (matchedEffect === "life-orb") dmgPct = 10;
          else if (matchedEffect === "curse") dmgPct = 25;
          else if (matchedEffect === "crash") dmgPct = 50;
          else if (
            matchedEffect === "poison" ||
            matchedEffect === "leech-seed" ||
            matchedEffect === "spikes" ||
            matchedEffect === "stealth-rock"
          ) {
            dmgPct = 12;
          }
          return `${Math.max(0, currPct - dmgPct)}%`;
        }
      }
      return bHp;
    };

    // 同一ターン内に既に同じ定数ダメージ（sandstorm, burn, poison）または直近4秒以内の life-orb が記録済みなら重複出力しない
    const events = this.currentEvents();
    const alreadyRecorded = events.some(
      (ev) =>
        ev.verb === "damage" &&
        ev.args[0] === slot &&
        ev.bracket === matchedEffect &&
        (matchedEffect !== "life-orb" || Math.abs(t - ev.t) <= 4000),
    );
    if (alreadyRecorded) {
      return true;
    }

    // 直前に確定した未ブラケットの damage イベントがあればそれに bracket を付与し、定数ダメージ量で補正
    const maxResidualDrop =
      matchedEffect === "crash" || matchedEffect === "recoil"
        ? 1.0
        : matchedEffect === "curse"
          ? 0.3
          : matchedEffect === "life-orb" ||
              matchedEffect === "poison" ||
              matchedEffect === "leech-seed" ||
              matchedEffect === "spikes" ||
              matchedEffect === "stealth-rock"
            ? 0.16
            : 0.1;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!;
      if (ev.verb === "move") break;
      if (
        ev.verb === "damage" &&
        ev.args[0] === slot &&
        !ev.bracket &&
        Math.abs(t - ev.t) <= 3000
      ) {
        const beforeToken = ev.args[1]?.split("->")[0]?.trim();
        const rawAfterToken = ev.args[1]?.split("->")[1]?.trim();
        const drop =
          beforeToken && rawAfterToken
            ? this.parseHpValue(beforeToken) - this.parseHpValue(rawAfterToken)
            : 1;
        const prevEv = i > 0 ? events[i - 1] : undefined;
        const precededByMatchingItem =
          prevEv?.verb === "item" && prevEv.args[0] === slot && prevEv.args[1] === matchedEffect;
        if (drop > maxResidualDrop && !precededByMatchingItem) {
          break;
        }
        ev.bracket = matchedEffect;
        const afterToken =
          matchedEffect === "recoil"
            ? rawAfterToken
            : beforeToken
              ? calcResidualAfter(beforeToken)
              : rawAfterToken;
        if (beforeToken && afterToken) {
          ev.args[1] = `${beforeToken} -> ${afterToken}`;
          this.currentHp[slot] = afterToken;
          if (isOwn) {
            this.lastKnownOwnHp[mon.teamIdx] = afterToken;
          } else {
            this.lastKnownOppHp[mon.slug] = afterToken;
          }
          this.recentBracketedDamage[slot] = { hpAfter: afterToken, t };
        }
        return true;
      }
    }

    // まだ HUD 側の HP 減少が確定していない場合は、ドメイン知識から減少後の HP を算出して即時記録
    const beforeHp = this.currentHp[slot] ?? (isOwn ? `${maxHp}/${maxHp}` : "100%");
    const afterHp = calcResidualAfter(beforeHp);

    if (afterHp !== beforeHp) {
      this.currentHp[slot] = afterHp;
      if (isOwn) {
        this.lastKnownOwnHp[mon.teamIdx] = afterHp;
      } else {
        this.lastKnownOppHp[mon.slug] = afterHp;
      }
      this.recentBracketedDamage[slot] = { hpAfter: afterHp, t };
      this.emit("damage", [slot, `${beforeHp} -> ${afterHp}`], t, bestScore, {
        review: false,
        bracket: matchedEffect,
      });
    }
    return true;
  }

  /** 「<X> は <Y> を手助けしようとしている!」: 直前のてだすけ宣言に対象を補う */
  private onReadyToHelp(key: string, t: number): boolean {
    let match: { actorKey: string; targetKey: string } | null = null;
    for (const p of this.patternSets) {
      const res = p.matchReadyToHelp("", key);
      if (res) {
        match = res;
        break;
      }
    }
    if (!match) return false;

    const actor = this.resolveSlots(match.actorKey)[0];
    const target = this.resolveSlots(match.targetKey)[0];
    if (!actor || !target) return false;

    const existing = this.currentEvents().find(
      (ev) =>
        ev.verb === "move" && ev.args[0] === actor && /helping-hand|help/.test(ev.args[1] ?? ""),
    );
    if (existing) {
      if (existing.args.length === 2) existing.args.push("->", target);
    } else {
      const move = fuzzyMatchEntity("Helping Hand", this.options.dictionaries.moves);
      this.emit("move", [actor, move?.slug ?? "helping-hand", "->", target], t, 0.9, {
        review: true,
      });
    }
    return true;
  }

  /** 「まもりきった」「ワイドガードがまもった」「ファストガードがまもった」相当の防御メッセージ */
  private onProtected(key: string, t: number): boolean {
    let isWideGuard = false;
    let isQuickGuard = false;
    let isProtectedItself = false;
    let isProtected = false;

    for (const p of this.patternSets) {
      if (p.protectPhrases.wideGuard.some((phrase) => approxFind(key, phrase).score >= 0.8)) {
        isWideGuard = true;
      }
      if (p.protectPhrases.quickGuard.some((phrase) => approxFind(key, phrase).score >= 0.8)) {
        isQuickGuard = true;
      }
      if (
        p.protectPhrases.protectItself.some(
          (phrase) => approxFind(key, phrase).score >= PHRASE_THRESHOLD - 0.05,
        )
      ) {
        isProtectedItself = true;
      }
      if (p.protectPhrases.protectGeneral.some((phrase) => approxFind(key, phrase).score >= 0.8)) {
        isProtected = true;
      }
    }

    if (isProtectedItself) isProtected = true;

    const isProtectStance = PROTECT_STANCE_TOKENS.some((tok) => approxFind(key, tok).score >= 0.72);

    if (!isProtected && !isWideGuard && !isQuickGuard && !isProtectStance) return false;

    const slot = this.resolveSlots(key)[0];
    if (slot) {
      const side = slot.startsWith("p1") ? "p1" : "p2";
      if (isWideGuard) this.sideConditions[side]["wide-guard"] = 1;
      if (isQuickGuard) this.sideConditions[side]["quick-guard"] = 1;

      if (isProtectStance) {
        this.emit("move", [slot, "protect"], t, 1, { review: false, unique: true });
        this.setAction(slot, "protect");
        return true;
      }
    }

    const events = this.currentEvents();
    // 守られた直近の攻撃技を探す（直近の move イベントのみ対象とし、既に解決済みの過去の技には遡らない）
    let incomingMove: LogEvent | undefined = undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]!;
      if (ev.verb !== "move") continue;
      const moveActor = ev.args[0];
      const moveId = ev.args[1] ?? "";

      // 直近の move が守ったスロット自身の技またはまもる系技だった場合、これは MamoruReady（自身の守りの体勢）なので攻撃技ではない
      if (PROTECT_MOVE.test(moveId)) break;
      if (slot && moveActor === slot) break;

      // 自分自身・味方の場・全体の場を対象とする補助技（おいかぜ等）は防がれる対象ではない
      const moveMeta = moveByIdentifier.get(moveId);
      if (
        moveMeta &&
        (moveMeta.range === "self" ||
          moveMeta.range === "user's-side" ||
          moveMeta.range === "entire-field" ||
          moveMeta.range === "all-allies" ||
          moveMeta.range === "single-ally")
      ) {
        break;
      }

      // ターゲットが既に指定されていて、かつそれが今回の slot と異なる単体技なら防がれた対象ではない
      const arrowIdx = ev.args.indexOf("->");
      if (arrowIdx >= 0 && arrowIdx + 1 < ev.args.length) {
        const targetSlot = ev.args[arrowIdx + 1]!;
        if (slot && targetSlot !== slot) {
          break;
        }
      }

      incomingMove = ev;
      break;
    }

    if (incomingMove) {
      if (isWideGuard) {
        incomingMove.comment = "wide-guard";
        return true;
      }
      if (isQuickGuard) {
        incomingMove.comment = "quick-guard";
        return true;
      }
      const moveId = incomingMove.args[1] ?? "";
      const isSpread = isMultiTargetMove(moveId);

      if (slot) {
        if (!incomingMove.protectedSlots) {
          incomingMove.protectedSlots = [];
        }
        if (!incomingMove.protectedSlots.includes(slot)) {
          incomingMove.protectedSlots.push(slot);
        }
      }

      // 単体技の場合のみ、ターゲットがまだ付いていなければ -> slot を付与
      if (
        !isSpread &&
        slot &&
        !incomingMove.args.includes("->") &&
        !incomingMove.args.includes(slot)
      ) {
        if (moveId === "knock-off") {
          incomingMove.args.push(slot);
        } else {
          incomingMove.args.push("->", slot);
        }
      }
      return true;
    }

    return true;
  }

  private onFainted(key: string, t: number): boolean {
    let foundPhrase: { phrase: string; end: number; score: number } | null = null;
    for (const p of this.patternSets) {
      for (const phrase of p.faintedPhrases) {
        const found = approxFind(key, phrase);
        if (found.score >= 0.85 && (!foundPhrase || found.score > foundPhrase.score)) {
          foundPhrase = { phrase, end: found.end, score: found.score };
        }
      }
    }
    if (!foundPhrase) return false;

    const slots = this.resolveSlots(
      key.slice(0, Math.max(0, foundPhrase.end - foundPhrase.phrase.length)),
    );
    if (slots.length === 0) return false;
    for (const slot of slots) {
      if (this.fainted[slot]) continue;
      const faintRes = validateFaint(this.contractState, slot);
      if (E.isRight(faintRes)) {
        this.contractState = faintRes.right;
      }
      const mon = this.slots[slot];
      const zeroHp = this.formatHp(slot, "0%") ?? "0%";
      const prevHp = this.currentHp[slot];
      const isZero = (s: string | null) => s === "0%" || (s !== null && s.startsWith("0/"));

      const finalizeFaintState = () => {
        this.fainted[slot] = true;
        if (mon) {
          if (slot.startsWith("p1")) {
            this.faintedOwnTeamIndices.add(mon.teamIdx);
            this.lastKnownOwnHp[mon.teamIdx] = zeroHp;
          } else {
            this.faintedOppSlugs.add(mon.slug);
            this.lastKnownOppHp[mon.slug] = zeroHp;
          }
        }
        this.volatileStatus[slot] = {};
        this.statStages[slot] = {};
        this.currentHp[slot] = zeroHp;
      };

      if (this.pendingPerishFaint.has(slot)) {
        this.pendingPerishFaint.delete(slot);
        finalizeFaintState();
        this.emit("faint", [slot], t, 0.98, { review: false });
        continue;
      }

      if (this.isPendingDestinyBondTarget(slot)) {
        this.pendingDestinyBondFaint = null;
        // みちづれ発動演出中に先行して拾われた未帰属ダメージ（HPバー0化途中のノイズ）を除去
        const events = this.currentEvents();
        while (events.length > 0) {
          const lastEv = events[events.length - 1]!;
          if (
            lastEv.verb === "damage" &&
            lastEv.args[0] === slot &&
            !lastEv.bracket &&
            t - lastEv.t <= 8000
          ) {
            events.pop();
          } else {
            break;
          }
        }
        finalizeFaintState();
        this.emit("faint", [slot], t, 0.98, { review: false, bracket: "destiny-bond" });
        continue;
      }

      if (prevHp && !isZero(prevHp)) {
        const events = this.currentEvents();
        let existingMoveDmg: LogEvent | undefined;
        for (let k = events.length - 1; k >= 0; k--) {
          const ev = events[k]!;
          if (ev.verb === "move" || ev.verb === "switch") break;
          if (ev.verb === "damage" && ev.args[0] === slot && !ev.bracket) {
            existingMoveDmg = ev;
            break;
          }
        }
        if (existingMoveDmg) {
          const beforeTok = existingMoveDmg.args[1]?.split("->")[0]?.trim() || "100%";
          existingMoveDmg.args[1] = `${beforeTok} -> ${zeroHp}`;
        } else {
          // NOTE: this.fainted[slot] = true を立てる前に呼ばないと feedDamage のガードで握り潰される
          this.feedDamage(slot, prevHp, "0%", prevHp, t);
        }
      }
      finalizeFaintState();
      this.emit("faint", [slot], t, 0.98, { review: false });
    }
    return true;
  }

  /** 「<X>'s perish count fell to <N>!」 */
  private onPerishCount(rawText: string, t: number): boolean {
    let res: { mon: string; count: number; isOpposing: boolean } | null = null;
    for (const p of this.patternSets) {
      res = p.matchPerishCount(rawText);
      if (res) break;
    }
    if (!res) return false;

    const head = normalizeOcrToken(res.mon);
    const candidates = res.isOpposing ? OPP_SLOTS : OWN_SLOTS;
    const matched = this.resolveSlots(head, candidates);
    const fallback = candidates.find((s) => this.slots[s] !== null);
    const slot = matched[0] ?? fallback;
    if (!slot) return false;

    this.volatileStatus[slot] = { ...this.volatileStatus[slot], perish: res.count };

    if (res.count === 0) {
      this.pendingPerishFaint.add(slot);
      delete this.volatileStatus[slot].perish;
      // 滅びカウント0演出中に先行して拾われた未帰属ダメージ（HPバー0化途中のノイズ）を除去
      const events = this.currentEvents();
      while (events.length > 0) {
        const lastEv = events[events.length - 1]!;
        if (
          lastEv.verb === "damage" &&
          lastEv.args[0] === slot &&
          !lastEv.bracket &&
          t - lastEv.t <= 8000
        ) {
          events.pop();
        } else {
          break;
        }
      }
    }

    this.emit("perish", [slot, String(res.count)], t, 0.98, { review: false });
    return true;
  }

  /** 「All Pokémon that hear the song will faint in three turns!」 */
  private onPerishStart(text: string, key: string, _t: number): boolean {
    let matched = false;
    for (const p of this.patternSets) {
      if (p.matchPerishStart(text, key)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;

    for (const slot of SLOTS) {
      if (this.slots[slot] !== null && !this.fainted[slot]) {
        this.volatileStatus[slot] = { ...this.volatileStatus[slot], perish: 3 };
      }
    }
    return true;
  }

  private isPendingDestinyBondTarget(slot: SlotIdent): boolean {
    if (!this.pendingDestinyBondFaint) return false;
    const { sourceSlot } = this.pendingDestinyBondFaint;
    if (!sourceSlot) return true;
    const sourceIsP1 = sourceSlot.startsWith("p1");
    const targetIsP1 = slot.startsWith("p1");
    return sourceIsP1 !== targetIsP1;
  }

  /** 「<X> took its attacker down with it!」 / 「<X>は 相手を 道連れにした！」 */
  private onDestinyBondTrigger(text: string, key: string, t: number): boolean {
    let matched = false;
    for (const p of this.patternSets) {
      if (p.matchDestinyBondTrigger(text, key)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;

    const slots = this.resolveSlots(key);
    const sourceSlot = slots[0] ?? null;
    this.pendingDestinyBondFaint = { sourceSlot, t };
    return true;
  }

  /** 「The battle has ended due to a forfeit」 / 時間切れ / 勝敗終了メッセージ */
  private onForfeit(text: string, key: string, t: number): boolean {
    let reason: BattleEndReason | null = null;
    for (const p of this.patternSets) {
      reason = p.matchBattleEnd(text, key);
      if (reason) break;
    }
    if (!reason) return false;

    if (reason === "forfeit") {
      this.battleEndReason = "forfeit";
      const events = this.currentEvents();
      const alreadyEmitted = events.some((ev) => ev.verb === "#" && ev.args.includes("forfeit"));
      if (!alreadyEmitted) {
        this.currentEvents().push({
          verb: "#",
          args: ["the", "battle", "has", "ended", "due", "to", "a", "forfeit"],
          t,
          confidence: 1,
          review: false,
        });
      }
      return true;
    }

    // 既に降参や時間切れが記録されている場合は汎用 KO (You defeated / You lost) で上書きしない
    if (this.battleEndReason === null || (this.battleEndReason === "ko" && reason !== "ko")) {
      this.battleEndReason = reason;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // 場の変化・能力変化
  // ---------------------------------------------------------------------------

  private onFieldChange(key: string, t: number): boolean {
    let hit: { phrase: string; effect: FieldEffect } | null = null;
    let bestScore = 0;

    for (const p of this.patternSets) {
      for (const def of p.fieldPhrases) {
        const found = approxFind(key, def.phrase);
        if (found.score >= PHRASE_THRESHOLD && found.score > bestScore) {
          bestScore = found.score;
          hit = def;
        }
      }
    }
    if (!hit) return false;

    const { effect } = hit;
    const currentTurnNum =
      this.turns.length > 0 ? this.turns[this.turns.length - 1]!.turnNumber : 1;
    // 死に出し（ターン終了処理の後）で展開された天候・フィールドは、まだターン終了カウントを消費していないため次ターン開始時 5/5 (延長時は 8/8) となる
    const fieldStartTurn =
      this.turns.length === 0
        ? 1
        : this.inEndOfTurnFaintReplacement
          ? currentTurnNum + 1
          : currentTurnNum;

    if (effect.kind === "weather") {
      if (effect.value === "None") {
        const endRes = validateWeatherEnd(this.contractState);
        if (E.isLeft(endRes)) {
          return false;
        }
        this.contractState = endRes.right;
        if (this.weather !== "None") {
          this.weather = "None";
          this.weatherState = null;
          this.emit("weather", ["none"], t, 0.98, { review: false });
        }
      } else if (effect.value !== this.weather) {
        this.weather = effect.value;
        const maxTurns = this.detectWeatherExtender(effect.value) ? 8 : 5;
        this.contractState = {
          ...this.contractState,
          weather: {
            kind: effect.value as unknown as NonNullable<BattleState["weather"]>["kind"],
            remainingTurns: maxTurns,
            maxTurns,
          },
        };
        this.weatherState = { kind: effect.value, startTurn: fieldStartTurn, maxTurns };
        this.emit("weather", [effect.value], t, 0.98, { review: false });
      }
    } else if (effect.kind === "terrain") {
      if (effect.value === "None") {
        const endRes = validateTerrainEnd(this.contractState);
        if (E.isLeft(endRes)) {
          return false;
        }
        this.contractState = endRes.right;
        if (this.terrain !== "None") {
          this.terrain = "None";
          this.terrainState = null;
          this.emit("terrain", ["none"], t, 0.98, { review: false });
        }
      } else if (effect.value !== this.terrain) {
        this.terrain = effect.value;
        const maxTurns = this.detectTerrainExtender() ? 8 : 5;
        this.contractState = {
          ...this.contractState,
          terrain: {
            kind: effect.value as unknown as NonNullable<BattleState["terrain"]>["kind"],
            remainingTurns: maxTurns,
            maxTurns,
          },
        };
        this.terrainState = { kind: effect.value, startTurn: fieldStartTurn, maxTurns };
        this.emit("terrain", [effect.value], t, 0.98, { review: false });
      }
    } else if (effect.kind === "trick-room") {
      if (!effect.on) {
        const endRes = validateFieldEffectEnd(this.contractState, "trick-room");
        if (E.isLeft(endRes)) {
          return false;
        }
        this.contractState = endRes.right;
        if (this.trickRoom) {
          this.trickRoom = false;
          this.trickRoomState = null;
          this.emit("field", ["trick-room", "off"], t, 0.98, { review: false });
        }
      } else if (!this.trickRoom) {
        this.trickRoom = true;
        this.contractState = {
          ...this.contractState,
          fieldEffects: {
            ...this.contractState.fieldEffects,
            "trick-room": true,
          },
        };
        this.trickRoomState = { startTurn: currentTurnNum, maxTurns: 5 };
        this.emit("field", ["trick-room", "on"], t, 0.98, { review: false });
      }
    } else if (effect.kind === "field") {
      if (effect.on) {
        this.fieldConditions[effect.condition] = true;
        this.emit("field", [effect.condition, "on"], t, 0.98, { review: false, unique: true });
      } else {
        delete this.fieldConditions[effect.condition];
        this.emit("field", [effect.condition, "off"], t, 0.98, { review: false, unique: true });
      }
    }
    return true;
  }

  /** 回復メッセージ */
  private onHeal(_text: string, key: string, t: number): boolean {
    let matchedPhrase = "";
    let matchedEffect: string | undefined = undefined;
    let matchedAlsoStatus: string | undefined = undefined;
    let bestScore = 0;
    let matchEnd = 0;

    for (const p of this.patternSets) {
      for (const def of p.healPhrases) {
        const found = approxFind(key, def.phrase);
        if (found.score > bestScore) {
          bestScore = found.score;
          matchedPhrase = def.phrase;
          matchedEffect = def.effect;
          matchedAlsoStatus = def.alsoStatus;
          matchEnd = found.end;
        }
      }
    }

    if (bestScore < PHRASE_THRESHOLD - 0.05) return false;

    // スロットの特定
    const allSlotsInKey = this.resolveSlots(key);
    const headSlots = this.resolveSlots(key.slice(0, Math.max(0, matchEnd - matchedPhrase.length)));
    const slot =
      (matchedEffect === "hospitality" && allSlotsInKey.length >= 2
        ? allSlotsInKey[allSlotsInKey.length - 1]
        : headSlots[0]) ??
      allSlotsInKey[0] ??
      SLOTS.find((s) => Boolean(this.recentHealWithoutBracket[s]));
    if (!slot || !this.slots[slot]) return false;

    const mon = this.slots[slot]!;
    const isOwn = slot.startsWith("p1");
    const maxHp = isOwn ? this.options.p1MaxHp(mon.teamIdx) : 100;

    // ねむる（Rest）等による状態異常上書き・HP全回復
    if (matchedAlsoStatus) {
      this.statusCondition[slot] = matchedAlsoStatus;
      if (isOwn) {
        this.lastKnownOwnStatus[mon.teamIdx] = matchedAlsoStatus;
      } else {
        this.lastKnownOppStatus[mon.slug] = matchedAlsoStatus;
      }
      if (matchedAlsoStatus === "slp" && this.volatileStatus[slot]?.yawn) {
        delete this.volatileStatus[slot].yawn;
      }
      this.emit("status", [slot, `+${matchedAlsoStatus}`], t, bestScore, {
        review: false,
        unique: true,
      });
      const beforeHp = this.currentHp[slot] ?? (isOwn ? `${maxHp}/${maxHp}` : "100%");
      const fullHp = isOwn ? `${maxHp}/${maxHp}` : "100%";
      if (beforeHp !== fullHp) {
        this.feedHeal(slot, beforeHp, fullHp, fullHp, t, { effect: matchedEffect });
      }
      return true;
    }

    // 原因（effect）の判定: 先行する持ち物バナー (pendingHealBracket) > 定型文テンプレート > メッセージ内アイテム名
    const resolvedTemplateEffect =
      matchedEffect === "grassy-terrain"
        ? this.terrain === "Grassy" && !this.healedFromTerrainThisTurn[slot]
          ? "grassy-terrain"
          : undefined
        : matchedEffect;
    const effect =
      this.pendingHealBracket[slot] ?? resolvedTemplateEffect ?? this.resolveItem(key) ?? undefined;
    const effectBracket = effect || undefined;

    // 1. 直前に先行して発生した HP 回復（bracket 未確定）があれば、それに bracket を付与
    const recent = this.recentHealWithoutBracket[slot];
    if (recent && !recent.bracket) {
      recent.bracket = effectBracket;
      if (
        effectBracket === "grassy-terrain" ||
        effectBracket === "leftovers" ||
        effectBracket === "aqua-ring" ||
        effectBracket === "ingrain" ||
        effectBracket === "sitrus-berry"
      ) {
        if (isOwn) {
          const mFrac = /^(\d+)\/(\d+)\s*->\s*(\d+)\/(\d+)$/.exec(recent.args[1] ?? "");
          if (mFrac) {
            const bCurr = parseInt(mFrac[1]!, 10);
            const healAmt =
              effectBracket === "sitrus-berry"
                ? Math.max(1, Math.floor(maxHp / 4))
                : Math.max(1, Math.floor(maxHp / 16));
            const calibrated = `${Math.min(maxHp, bCurr + healAmt)}/${maxHp}`;
            recent.args[1] = `${bCurr}/${maxHp} -> ${calibrated}`;
            this.currentHp[slot] = calibrated;
            this.lastKnownOwnHp[mon.teamIdx] = calibrated;
          }
        }
      }
      if (effectBracket === "grassy-terrain") {
        this.healedFromTerrainThisTurn[slot] = true;
      }
      this.recentHealWithoutBracket[slot] = undefined;
      return true;
    }

    // すでに直近（3秒以内）に同一 bracket の heal イベントが出力済み（Leftovers バナー先行時など）なら重複出力しない
    if (effectBracket) {
      const alreadyEmitted = this.currentEvents().some(
        (ev) =>
          ev.verb === "heal" &&
          ev.args[0] === slot &&
          ev.bracket === effectBracket &&
          Math.abs(t - ev.t) <= 3000,
      );
      if (alreadyEmitted) {
        return true;
      }
    }

    // 2. HUD の回復完了よりもメッセージが先に到達した場合、自軍のみ正確な実数値（1/16 または 1/4）で即時 emit。
    // 相手（%表記）は最大HPや端数によって変動するため、HUD実測値を待つ。
    if (
      isOwn &&
      (effectBracket === "grassy-terrain" ||
        effectBracket === "leftovers" ||
        effectBracket === "aqua-ring" ||
        effectBracket === "ingrain" ||
        effectBracket === "sitrus-berry")
    ) {
      const beforeHp = this.currentHp[slot] ?? `${maxHp}/${maxHp}`;
      const m = /^(\d+)\/(\d+)$/.exec(beforeHp);
      if (m) {
        const curr = parseInt(m[1]!, 10);
        const healAmt =
          effectBracket === "sitrus-berry"
            ? Math.max(1, Math.floor(maxHp / 4))
            : Math.max(1, Math.floor(maxHp / 16));
        const afterHp = `${Math.min(maxHp, curr + healAmt)}/${maxHp}`;
        if (afterHp !== beforeHp) {
          if (effectBracket === "grassy-terrain") {
            this.healedFromTerrainThisTurn[slot] = true;
          }
          this.feedHeal(slot, beforeHp, afterHp, `${healAmt}`, t, { effect: effectBracket });
          return true;
        }
      }
    }

    if (effectBracket) {
      this.pendingHealBracket[slot] = effectBracket;
    }
    return true;
  }

  /** 「<X> の <能力> が 上がった / 下がった!」 */
  private onStatChange(key: string, t: number): boolean {
    if (
      this.patternSets.some((p) =>
        p.statCapPhrases.some((phrase) => approxFind(key, phrase).score >= 0.8),
      )
    )
      return true;

    let bestSuffix: {
      suffix: string;
      delta: number;
      end: number;
      score: number;
      effectiveScore: number;
    } | null = null;
    for (const p of this.patternSets) {
      for (const { suffix, delta } of p.statChanges) {
        const { score, end } = approxFind(reverse(key), reverse(suffix), true);
        if (score < 0.75) continue;
        const suffixLen = Array.from(suffix).length;
        const effectiveScore = suffixLen >= 6 && score >= 0.84 ? score + 0.2 : score;
        if (!bestSuffix || effectiveScore > bestSuffix.effectiveScore) {
          bestSuffix = { suffix, delta, end, score, effectiveScore };
        }
      }
    }
    if (!bestSuffix) return false;

    const statsFound: string[] = [];
    for (const p of this.patternSets) {
      for (const { words, stat } of p.statWords) {
        for (const w of words) {
          if (approxFind(key, w).score >= 0.82) {
            if (!statsFound.includes(stat)) statsFound.push(stat);
            break;
          }
        }
      }
    }
    if (statsFound.length === 0) return false;

    const head = key.slice(0, Math.max(0, key.length - bestSuffix.end));
    let slots = this.resolveSlots(head);
    if (
      this.pendingCompoundSlots &&
      t - this.pendingCompoundSlots.t <= 3000 &&
      slots.some((s) => this.pendingCompoundSlots!.slots.includes(s))
    ) {
      slots = Array.from(new Set([...this.pendingCompoundSlots.slots, ...slots]));
      this.pendingCompoundSlots = null;
    }
    if (slots.length === 0) return false;
    if (slots.length > 1) {
      slots = [...slots].sort((a, b) => SLOTS.indexOf(a) - SLOTS.indexOf(b));
    }

    const alsoLowerDefInStages =
      statsFound.includes("spd") &&
      !statsFound.includes("def") &&
      bestSuffix.delta === -1 &&
      key.includes("be特防");

    const deltaStr = bestSuffix.delta > 0 ? `+${bestSuffix.delta}` : `${bestSuffix.delta}`;
    for (const slot of slots) {
      for (const stat of statsFound) {
        this.statStages[slot] = {
          ...this.statStages[slot],
          [stat]: Math.max(-6, Math.min(6, (this.statStages[slot][stat] ?? 0) + bestSuffix.delta)),
        };
        this.emit("boost", [slot, stat, deltaStr], t, bestSuffix.score, { review: false });
      }
      if (alsoLowerDefInStages) {
        this.statStages[slot] = {
          ...this.statStages[slot],
          def: Math.max(-6, Math.min(6, (this.statStages[slot].def ?? 0) + bestSuffix.delta)),
        };
      }
    }
    return true;
  }

  /**
   * 見せ合い画面の選出データ (p1Selection) およびパーティ技情報を基に、
   * 先発スロットおよび技の所有者を解決・補正する。
   */
  finalizeLeadAndSlots(p1Selection: readonly number[], _p2Roster?: readonly string[]): void {
    if (this.turns.length === 0 && this.leadEvents.length === 0) return;

    // 1. 画面上で実際に検出された先発ポケモン (leadEvents / slots) を最優先
    const p1aEv = this.leadEvents.find((e) => e.verb === "switch" && e.args[0] === "p1a");
    const p1bEv = this.leadEvents.find((e) => e.verb === "switch" && e.args[0] === "p1b");
    const detectedP1aIdx = p1aEv
      ? this.options.myTeam.findIndex(
          (m) => m.slug === p1aEv.args[1] || m.identifier === p1aEv.args[1],
        )
      : -1;
    const detectedP1bIdx = p1bEv
      ? this.options.myTeam.findIndex(
          (m) => m.slug === p1bEv.args[1] || m.identifier === p1bEv.args[1],
        )
      : -1;

    const lead0Idx = detectedP1aIdx >= 0 ? detectedP1aIdx : p1Selection[0];
    const lead1Idx = detectedP1bIdx >= 0 ? detectedP1bIdx : p1Selection[1];
    const lead0 = lead0Idx !== undefined ? this.options.myTeam[lead0Idx] : undefined;
    const lead1 = lead1Idx !== undefined ? this.options.myTeam[lead1Idx] : undefined;

    // 2. 実機バトル中に画面上で実際に観測されたポケモン (observedOwnIndices) を最優先し、
    // 画面に出た先発2体 + 画面に出た控えポケモンから真の選出 (最大4体) を確定する。
    // 見せ合い画面 (p1Selection) に含まれ、かつバトル中に一度も登場しなかったポケモンは、
    // 画面登場数が4体未満のときのみ残り枠として補完する（Rule 5: 画面の確定事実が最優先）。
    const reconciledSelection: number[] = [];
    if (lead0Idx !== undefined && lead0Idx >= 0) reconciledSelection.push(lead0Idx);
    if (lead1Idx !== undefined && lead1Idx >= 0 && !reconciledSelection.includes(lead1Idx)) {
      reconciledSelection.push(lead1Idx);
    }
    // まず実際にバトル画面に登場した控えポケモンを、見せ合い選出順があればその順で優先追加
    for (const selIdx of p1Selection) {
      if (reconciledSelection.length >= 4) break;
      if (this.observedOwnIndices.includes(selIdx) && !reconciledSelection.includes(selIdx)) {
        reconciledSelection.push(selIdx);
      }
    }
    // 実機バトル中に登場したが、見せ合い画面の選出リストに含まれていなかった控えポケモンを最優先で追加
    for (const obsIdx of this.observedOwnIndices) {
      if (reconciledSelection.length >= 4) break;
      if (!reconciledSelection.includes(obsIdx)) {
        reconciledSelection.push(obsIdx);
      }
    }
    // 画面に登場したポケモンが3体以下の場合のみ、見せ合い選出リストの未登場枠で補完
    for (const selIdx of p1Selection) {
      if (reconciledSelection.length >= 4) break;
      if (!reconciledSelection.includes(selIdx)) {
        reconciledSelection.push(selIdx);
      }
    }
    this.p1Selection = reconciledSelection;
    if (this.turns.length === 0) return;

    // 3. 相手側の先発（画面上で実際に観測された相手ポケモンのみ）
    const observedOppList = Array.from(this.observedOppSlugs);
    const oppLead0 = observedOppList[0];
    const oppLead1 = observedOppList[1];

    let currentP1a: { slug: string; teamIdx: number; hp: string } | null =
      lead0 && lead0Idx !== undefined
        ? {
            slug: lead0.slug,
            teamIdx: lead0Idx,
            hp: `${this.options.p1MaxHp(lead0Idx)}/${this.options.p1MaxHp(lead0Idx)}`,
          }
        : null;

    let currentP1b: { slug: string; teamIdx: number; hp: string } | null =
      lead1 && lead1Idx !== undefined
        ? {
            slug: lead1.slug,
            teamIdx: lead1Idx,
            hp: `${this.options.p1MaxHp(lead1Idx)}/${this.options.p1MaxHp(lead1Idx)}`,
          }
        : null;

    let currentP2a: { slug: string; hp: string } | null = oppLead0
      ? { slug: oppLead0, hp: "100%" }
      : null;
    let currentP2b: { slug: string; hp: string } | null = oppLead1
      ? { slug: oppLead1, hp: "100%" }
      : null;

    // 先発繰り出しイベント (@lead) の自軍スロット補正
    const leadTs =
      this.leadMs ??
      (this.turns[0]?.timestampMs ? Math.max(0, this.turns[0].timestampMs - 5000) : 53000);
    if (lead0 && lead0Idx !== undefined) {
      const existingP1a = this.leadEvents.find((e) => e.verb === "switch" && e.args[0] === "p1a");
      const hp0 = `${this.options.p1MaxHp(lead0Idx)}/${this.options.p1MaxHp(lead0Idx)}`;
      if (existingP1a) {
        existingP1a.args[1] = lead0.slug;
        existingP1a.args[2] = hp0;
      } else {
        this.leadEvents.push({
          verb: "switch",
          args: ["p1a", lead0.slug, hp0],
          t: leadTs,
          confidence: 1,
          review: false,
        });
      }
    }
    if (lead1 && lead1Idx !== undefined) {
      const existingP1b = this.leadEvents.find((e) => e.verb === "switch" && e.args[0] === "p1b");
      const hp1 = `${this.options.p1MaxHp(lead1Idx)}/${this.options.p1MaxHp(lead1Idx)}`;
      if (existingP1b) {
        existingP1b.args[1] = lead1.slug;
        existingP1b.args[2] = hp1;
      } else {
        this.leadEvents.push({
          verb: "switch",
          args: ["p1b", lead1.slug, hp1],
          t: leadTs,
          confidence: 1,
          review: false,
        });
      }
    }

    const idxP1a = this.leadEvents.findIndex((e) => e.verb === "switch" && e.args[0] === "p1a");
    const idxP1b = this.leadEvents.findIndex((e) => e.verb === "switch" && e.args[0] === "p1b");
    if (idxP1a >= 0 && idxP1b >= 0 && idxP1b < idxP1a) {
      const [evP1a] = this.leadEvents.splice(idxP1a, 1);
      const newIdxP1b = this.leadEvents.findIndex(
        (e) => e.verb === "switch" && e.args[0] === "p1b",
      );
      this.leadEvents.splice(newIdxP1b, 0, evP1a!);
    }

    // Turn 1 開始時点の先発は、選出情報があれば確実に lead0, lead1 に解決
    const turn1 = this.turns[0]!;
    const snap1 = turn1.stateSnapshot as {
      p1a: SlotStateSnapshot;
      p1b: SlotStateSnapshot;
      p2a: SlotStateSnapshot;
      p2b: SlotStateSnapshot;
    };
    if (currentP1a) {
      snap1.p1a = {
        ...snap1.p1a,
        slug: currentP1a.slug,
        teamIdx: currentP1a.teamIdx,
        hp: snap1.p1a.hp ?? currentP1a.hp,
      };
    }
    if (currentP1b) {
      snap1.p1b = {
        ...snap1.p1b,
        slug: currentP1b.slug,
        teamIdx: currentP1b.teamIdx,
        hp: snap1.p1b.hp ?? currentP1b.hp,
      };
    }
    if (!snap1.p2a.slug && currentP2a) {
      snap1.p2a = { ...snap1.p2a, slug: currentP2a.slug, hp: snap1.p2a.hp ?? currentP2a.hp };
    }
    if (!snap1.p2b.slug && currentP2b) {
      snap1.p2b = { ...snap1.p2b, slug: currentP2b.slug, hp: snap1.p2b.hp ?? currentP2b.hp };
    }

    // ターンごとの時系列追跡（交代イベントによるスロット更新と、技所有者の補正）
    for (let tIdx = 0; tIdx < this.turns.length; tIdx++) {
      const turn = this.turns[tIdx]!;
      const snap = turn.stateSnapshot as {
        p1a: SlotStateSnapshot;
        p1b: SlotStateSnapshot;
        p2a: SlotStateSnapshot;
        p2b: SlotStateSnapshot;
      };

      // Turn 2 以降のスナップショットで、前ターンから引き継がれるべきスロットを補正
      if (tIdx > 0) {
        if (!snap.p1a.slug && currentP1a) {
          snap.p1a = {
            ...snap.p1a,
            slug: currentP1a.slug,
            teamIdx: currentP1a.teamIdx,
            hp: snap.p1a.hp ?? currentP1a.hp,
          };
        } else if (snap.p1a.slug && snap.p1a.teamIdx !== null) {
          currentP1a = {
            slug: snap.p1a.slug,
            teamIdx: snap.p1a.teamIdx,
            hp: snap.p1a.hp ?? "100%",
          };
        }

        if (!snap.p1b.slug && currentP1b) {
          snap.p1b = {
            ...snap.p1b,
            slug: currentP1b.slug,
            teamIdx: currentP1b.teamIdx,
            hp: snap.p1b.hp ?? currentP1b.hp,
          };
        } else if (snap.p1b.slug && snap.p1b.teamIdx !== null) {
          currentP1b = {
            slug: snap.p1b.slug,
            teamIdx: snap.p1b.teamIdx,
            hp: snap.p1b.hp ?? "100%",
          };
        }

        if (!snap.p2a.slug && currentP2a) {
          snap.p2a = { ...snap.p2a, slug: currentP2a.slug, hp: snap.p2a.hp ?? currentP2a.hp };
        } else if (snap.p2a.slug) {
          currentP2a = { slug: snap.p2a.slug, hp: snap.p2a.hp ?? "100%" };
        }

        if (!snap.p2b.slug && currentP2b) {
          snap.p2b = { ...snap.p2b, slug: currentP2b.slug, hp: snap.p2b.hp ?? currentP2b.hp };
        } else if (snap.p2b.slug) {
          currentP2b = { slug: snap.p2b.slug, hp: snap.p2b.hp ?? "100%" };
        }
      }

      // ターン内イベントの交代（switch）によるスロット追跡および技所有者の補正
      for (const ev of turn.events) {
        if (ev.verb === "switch") {
          const slot = ev.args[0];
          const newSlug = ev.args[1];
          const newHp = ev.args[2] ?? "100%";
          const baseNewSlug = newSlug?.replace(/-mega(-[xyz])?$/, "");
          if (slot === "p1a" && newSlug) {
            const teamIdx = this.options.myTeam.findIndex(
              (m) =>
                m.slug === newSlug ||
                m.identifier === newSlug ||
                m.slug === baseNewSlug ||
                m.identifier === baseNewSlug,
            );
            currentP1a = { slug: newSlug, teamIdx: teamIdx >= 0 ? teamIdx : 0, hp: newHp };
          } else if (slot === "p1b" && newSlug) {
            const teamIdx = this.options.myTeam.findIndex(
              (m) =>
                m.slug === newSlug ||
                m.identifier === newSlug ||
                m.slug === baseNewSlug ||
                m.identifier === baseNewSlug,
            );
            currentP1b = { slug: newSlug, teamIdx: teamIdx >= 0 ? teamIdx : 0, hp: newHp };
          } else if (slot === "p2a" && newSlug) {
            currentP2a = { slug: newSlug, hp: newHp };
          } else if (slot === "p2b" && newSlug) {
            currentP2b = { slug: newSlug, hp: newHp };
          }
        } else if (ev.verb === "move") {
          const slot = ev.args[0];
          const moveSlug = ev.args[1];
          if (!moveSlug) continue;

          // 自軍技の場合: もし現在の slot のポケモンがこの技を覚えず、他方の slot が覚えているなら再バインド
          const currentTurnMoveSlots = new Set(
            turn.events.filter((e) => e.verb === "move" && e !== ev).map((e) => e.args[0]),
          );
          if (slot === "p1a" && currentP1b && !currentTurnMoveSlots.has("p1b")) {
            const p1aMoves = currentP1a ? (this.options.p1Moves?.(currentP1a.teamIdx) ?? []) : [];
            const p1bMoves = this.options.p1Moves?.(currentP1b.teamIdx) ?? [];
            if (!p1aMoves.includes(moveSlug) && p1bMoves.includes(moveSlug)) {
              ev.args[0] = "p1b";
            }
          } else if (slot === "p1b" && currentP1a && !currentTurnMoveSlots.has("p1a")) {
            const p1aMoves = this.options.p1Moves?.(currentP1a.teamIdx) ?? [];
            const p1bMoves = currentP1b ? (this.options.p1Moves?.(currentP1b.teamIdx) ?? []) : [];
            if (!p1bMoves.includes(moveSlug) && p1aMoves.includes(moveSlug)) {
              ev.args[0] = "p1a";
            }
          }
        }
      }
    }
  }
}

function renderAbilityBlocks(
  abilityEvents: readonly LogEvent[],
  boostEvents: readonly LogEvent[],
  baseIndent: string,
): { linesBySlot: Map<string, string[]>; unhandledBoosts: LogEvent[] } {
  const unhandledBoosts: LogEvent[] = [];
  const linesBySlot = new Map<string, string[]>();

  if (abilityEvents.length === 0) {
    return { linesBySlot, unhandledBoosts: [...boostEvents] };
  }

  const abilityTargetMaps = abilityEvents.map(() => ({
    targetMap: new Map<string, string[]>(),
    targetOrder: [] as string[],
  }));

  let currentAbilityIdx = 0;
  for (const boost of boostEvents) {
    const target = boost.args[0]!;
    const effect = `${boost.args[1]} ${boost.args[2]}`;

    while (
      currentAbilityIdx < abilityEvents.length - 1 &&
      (abilityEvents[currentAbilityIdx + 1]!.t <= boost.t ||
        abilityTargetMaps[currentAbilityIdx]!.targetMap.get(target)?.includes(effect))
    ) {
      currentAbilityIdx++;
    }

    const current = abilityTargetMaps[currentAbilityIdx];
    if (!current) {
      unhandledBoosts.push(boost);
      continue;
    }
    if (!current.targetMap.has(target)) {
      current.targetMap.set(target, []);
      current.targetOrder.push(target);
    }
    if (!current.targetMap.get(target)!.includes(effect)) {
      current.targetMap.get(target)!.push(effect);
    }
  }

  for (let a = 0; a < abilityEvents.length; a++) {
    const abEv = abilityEvents[a]!;
    const slot = abEv.args[0]!;
    const { targetMap, targetOrder } = abilityTargetMaps[a]!;
    const blockLines: string[] = [];

    if (targetOrder.length > 0) {
      blockLines.push(`${baseIndent}${formatEvent(abEv)} {`);
      const sortedTargets = [...targetOrder].sort();
      for (const target of sortedTargets) {
        blockLines.push(`${baseIndent}  ${target}: ${targetMap.get(target)!.join(", ")}`);
      }
      blockLines.push(`${baseIndent}}`);
    } else {
      blockLines.push(`${baseIndent}${formatEvent(abEv)}`);
    }

    if (!linesBySlot.has(slot)) {
      linesBySlot.set(slot, []);
    }
    linesBySlot.get(slot)!.push(...blockLines);
  }

  return { linesBySlot, unhandledBoosts };
}

const formatEvent = (ev: LogEvent): string => {
  if (ev.verb === "#") return `# ${ev.args.join(" ")}`;
  const bracketStr = ev.bracket ? ` [${ev.bracket}]` : "";
  const comment = ev.comment ? ` { ${ev.comment} }` : "";
  return `${ev.verb} ${ev.args.join(" ")}${bracketStr}${comment}`.trimEnd();
};
