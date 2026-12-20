import { describe, expect, it } from "vitest";
import { isRight } from "fp-ts/lib/Either";
import { importSets } from "@/lib/pokepaste";
import { VideoKifuAnalyzer } from "./analyzer";
import { DIGIT_4_TEMPLATE_12X10 } from "./digitRecognition";
import { analyzeVideoFrameRgba } from "./frameSampling";
import { detectVideoMatchSegments, segmentFramesIntoMatches } from "./matchSegmentation";
import { DEFAULT_CHAMPIONS_ROI_LAYOUT, toPixelBounds } from "./roiLayout";
import type {
  ChampionsEntityDictionaries,
  HpBarMeasurement,
  NormalizedRect,
  RoiOcrHint,
  VideoFrameAnalysis,
  VideoFrameCaptured,
  VideoFrameSource,
  VideoScreenPhase,
} from "./types";

const HIDDEN_HP: HpBarMeasurement = {
  visible: false,
  percent: 0,
  colorZone: "Hidden",
  exactHp: null,
};

const VISIBLE_HP: HpBarMeasurement = {
  visible: true,
  percent: 100,
  colorZone: "Green",
  exactHp: 100,
};

function makeFrameAnalysis(
  timeSec: number,
  phase: VideoScreenPhase,
  overrides?: Partial<VideoFrameAnalysis>,
): VideoFrameAnalysis {
  const hasBattleHuds = phase === "CommandSelect" || phase === "MoveSelect";
  return {
    timestampMs: Math.round(timeSec * 1000),
    phase,
    hpBars: hasBattleHuds
      ? [VISIBLE_HP, VISIBLE_HP, VISIBLE_HP, VISIBLE_HP]
      : [HIDDEN_HP, HIDDEN_HP, HIDDEN_HP, HIDDEN_HP],
    activeP1Slot: phase === "MoveSelect" ? 0 : null,
    selectedMoveIndex: null,
    previewSelectedP1Indices: [],
    messageBoxVisible: false,
    commandTimerVisible: hasBattleHuds,
    isMoveTime45: false,
    p1AbilityBannerVisible: false,
    p2AbilityBannerVisible: false,
    messageRoiHash: 0,
    abilityRoiHash: 0,
    resultScreenOutcome: null,
    resultRatingBoxVisible: false,
    resultRatingRoiHash: 0,
    ...overrides,
  };
}

const TEST_POKEPASTE = `
Gengar @ Gengarite
Ability: Cursed Body
Level: 50
EVs: 32 SpA / 32 Spe / 2 HP
Timid Nature
- Shadow Ball
- Sludge Bomb
- Protect
- Perish Song

Incineroar @ Sitrus Berry
Ability: Intimidate
Level: 50
EVs: 32 HP / 32 Def / 2 SpD
Impish Nature
- Fake Out
- Flare Blitz
- Parting Shot
- Protect

Rillaboom @ Assault Vest
Ability: Grassy Surge
Level: 50
EVs: 32 HP / 32 Atk / 2 SpD
Adamant Nature
- Fake Out
- Wood Hammer
- Grassy Glide
- Protect

Kingambit @ Black Glasses
Ability: Defiant
Level: 50
EVs: 32 HP / 32 Atk / 2 SpD
Adamant Nature
- Kowtow Cleave
- Sucker Punch
- Iron Head
- Protect

Hippowdon @ Leftovers
Ability: Sand Stream
Level: 50
EVs: 32 HP / 32 Def / 2 SpD
Impish Nature
- Earthquake
- Yawn
- Slack Off
- Protect

Sneasler @ Focus Sash
Ability: Unburden
Level: 50
EVs: 32 Atk / 32 Spe / 2 HP
Jolly Nature
- Close Combat
- Dire Claw
- Fake Out
- Protect
`.trim();

const TEST_DICTIONARIES: ChampionsEntityDictionaries = {
  species: [
    { slug: "gengar", alias: "ゲンガー" },
    { slug: "incineroar", alias: "ガオガエン" },
    { slug: "rillaboom", alias: "ゴリランダー" },
    { slug: "kingambit", alias: "ドドゲザン" },
    { slug: "hippowdon", alias: "カバルドン" },
    { slug: "sneasler", alias: "オオニューラ" },
    { slug: "charizard", alias: "リザードン" },
    { slug: "venusaur", alias: "フシギバナ" },
    { slug: "pelipper", alias: "ペリッパー" },
    { slug: "archaludon", alias: "ブリジュラス" },
  ],
  moves: [
    { slug: "shadow-ball", alias: "シャドーボール" },
    { slug: "grassy-glide", alias: "グラススライダー" },
    { slug: "draco-meteor", alias: "りゅうせいぐん" },
    { slug: "protect", alias: "まもる" },
  ],
  abilities: [],
  items: [],
};

const W = 960;
const H = 540;

function fillNormRect(
  rgba: Uint8ClampedArray,
  x0Frac: number,
  y0Frac: number,
  x1Frac: number,
  y1Frac: number,
  r: number,
  g: number,
  b: number,
): void {
  const x0 = Math.max(0, Math.floor(x0Frac * W));
  const x1 = Math.min(W, Math.ceil(x1Frac * W));
  const y0 = Math.max(0, Math.floor(y0Frac * H));
  const y1 = Math.min(H, Math.ceil(y1Frac * H));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * W + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
}

function createLobbyRgba(): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(W * H * 4);
  fillNormRect(rgba, 0, 0, 1, 1, 20, 24, 28);
  return rgba;
}

function createTeamPreviewRgba(): Uint8ClampedArray {
  const rgba = createLobbyRgba();
  for (let i = 0; i < 6; i++) {
    const yc = (200 + i * 126) / 1080;
    fillNormRect(rgba, 160 / 1920, yc - 0.02, 260 / 1920, yc + 0.02, 95, 90, 225);
    fillNormRect(rgba, 1660 / 1920, yc - 0.02, 1740 / 1920, yc + 0.02, 185, 25, 110);
  }
  return rgba;
}

function createCommandSelectRgba(): Uint8ClampedArray {
  const rgba = createLobbyRgba();
  fillNormRect(rgba, 1460 / 1920, 640 / 1080, 1780 / 1920, 725 / 1080, 150, 230, 80);
  return rgba;
}

function createMoveTime45Rgba(): Uint8ClampedArray {
  const rgba = createCommandSelectRgba();
  const [tx0, ty0, tx1, ty1] = toPixelBounds(DEFAULT_CHAMPIONS_ROI_LAYOUT.commandTimerBox, W, H);
  const boxW = tx1 - tx0;
  const boxH = ty1 - ty0;
  for (let y = ty0; y < ty1; y++) {
    for (let x = tx0; x < tx1; x++) {
      const idx = (y * W + x) * 4;
      rgba[idx] = 25;
      rgba[idx + 1] = 30;
      rgba[idx + 2] = 40;
    }
  }
  const midY = Math.round(ty0 + boxH * 0.46);
  const textEnd = tx0 + Math.floor(boxW * 0.68);
  for (let x = tx0 + 2; x < textEnd; x++) {
    const isWhite = Math.floor((x - tx0) / 2) % 2 === 0;
    const idx = (midY * W + x) * 4;
    const c = isWhite ? 235 : 25;
    rgba[idx] = c;
    rgba[idx + 1] = c;
    rgba[idx + 2] = isWhite ? 235 : 40;
  }
  const dx0 = tx0 + Math.round(boxW * 0.74);
  const dx1 = tx0 + Math.round(boxW * 0.86);
  const dy0 = ty0 + Math.round(boxH * 0.2);
  const dy1 = ty0 + Math.round(boxH * 0.8);
  const pw = Math.max(1, dx1 - dx0);
  const ph = Math.max(1, dy1 - dy0);
  const th = DIGIT_4_TEMPLATE_12X10.length;
  const tw = DIGIT_4_TEMPLATE_12X10[0]?.length ?? 10;
  for (let y = dy0; y < dy1; y++) {
    const ry = Math.floor(((y - dy0) * 18) / ph) - 2;
    for (let x = dx0; x < dx1; x++) {
      const rx = Math.floor(((x - dx0) * 16) / pw) - 2;
      const bit =
        ry >= 0 && ry < th && rx >= 0 && rx < tw ? (DIGIT_4_TEMPLATE_12X10[ry]?.[rx] ?? 0) : 0;
      if (bit === 1) {
        const idx = (y * W + x) * 4;
        rgba[idx] = 235;
        rgba[idx + 1] = 235;
        rgba[idx + 2] = 235;
      }
    }
  }
  return rgba;
}

function createMessageRgba(seed: number): Uint8ClampedArray {
  const rgba = createLobbyRgba();
  const [x0, y0, x1, y1] = toPixelBounds(DEFAULT_CHAMPIONS_ROI_LAYOUT.messageBox, W, H);
  const startX = x0 + ((seed * 7) % Math.max(4, Math.floor((x1 - x0) / 3)));
  for (let y = y0 + 2; y < Math.min(y1 - 1, y0 + 10); y++) {
    for (let x = startX; x < Math.min(x1 - 2, startX + 36); x++) {
      const idx = (y * W + x) * 4;
      rgba[idx] = 245;
      rgba[idx + 1] = 245;
      rgba[idx + 2] = 245;
    }
  }
  return rgba;
}

function createResultOutcomeRgba(outcome: "WIN" | "LOST"): Uint8ClampedArray {
  const rgba = createLobbyRgba();
  fillNormRect(rgba, 0.16, 0.86, 0.38, 0.95, 40, 90, 200);
  fillNormRect(rgba, 0.62, 0.86, 0.84, 0.95, 180, 40, 100);
  const [bx0, bx1] = outcome === "WIN" ? [0.14, 0.36] : [0.64, 0.86];
  fillNormRect(rgba, bx0, 0.54, bx1, 0.72, 210, 210, 60);
  fillNormRect(rgba, bx0, 0.72, bx1, 0.82, 200, 30, 45);
  return rgba;
}

function createRatingCardRgba(seed: number): Uint8ClampedArray {
  const rgba = createLobbyRgba();
  const rect = DEFAULT_CHAMPIONS_ROI_LAYOUT.resultRatingBox;
  fillNormRect(rgba, rect.x, rect.y, rect.x + rect.width, rect.y + rect.height, 45, 75, 165);
  const offset = (seed % 5) * 0.01;
  fillNormRect(
    rgba,
    rect.x + 0.03 + offset,
    rect.y + 0.03,
    rect.x + 0.14 + offset,
    rect.y + 0.07,
    240,
    240,
    240,
  );
  return rgba;
}

describe("segmentFramesIntoMatches", () => {
  it("splits consecutive matches including post-match rating cards while skipping lobby gaps", () => {
    const step = 2;
    const frames: VideoFrameAnalysis[] = [];
    for (let t = 0; t <= 360; t += step) {
      if (t >= 10 && t <= 30) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 36 && t <= 110) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 112 && t <= 116) {
        frames.push(makeFrameAnalysis(t, "Unknown", { resultScreenOutcome: "WIN" }));
      } else if (t >= 118 && t <= 124) {
        frames.push(
          makeFrameAnalysis(t, "Unknown", {
            resultRatingBoxVisible: true,
            resultRatingRoiHash: 101,
          }),
        );
      } else if (t >= 180 && t <= 200) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 206 && t <= 290) {
        frames.push(makeFrameAnalysis(t, "MoveSelect"));
      } else if (t >= 292 && t <= 298) {
        frames.push(makeFrameAnalysis(t, "Unknown", { resultScreenOutcome: "LOST" }));
      } else if (t >= 300 && t <= 306) {
        frames.push(
          makeFrameAnalysis(t, "Unknown", {
            resultRatingBoxVisible: true,
            resultRatingRoiHash: 202,
          }),
        );
      } else {
        frames.push(makeFrameAnalysis(t, "Unknown"));
      }
    }

    const segments = segmentFramesIntoMatches(frames, 360, step);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toEqual({
      matchIndex: 0,
      startTimeSec: 8,
      endTimeSec: 126,
      hasTeamPreview: true,
    });
    expect(segments[1]).toEqual({
      matchIndex: 1,
      startTimeSec: 178,
      endTimeSec: 308,
      hasTeamPreview: true,
    });
  });

  it("discards an aborted team preview that never entered battle before a new match preview", () => {
    const step = 2;
    const frames: VideoFrameAnalysis[] = [];
    for (let t = 0; t <= 220; t += step) {
      if (t >= 6 && t <= 16) {
        // Opponent dodges during preview -> returns to lobby for >45s without entering battle
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 70 && t <= 90) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 96 && t <= 160) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 162 && t <= 166) {
        frames.push(makeFrameAnalysis(t, "Unknown", { resultScreenOutcome: "WIN" }));
      } else {
        frames.push(makeFrameAnalysis(t, "Unknown"));
      }
    }

    const segments = segmentFramesIntoMatches(frames, 220, step);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toEqual({
      matchIndex: 0,
      startTimeSec: 68,
      endTimeSec: 168,
      hasTeamPreview: true,
    });
  });

  it("ignores transient mid-battle TeamPreview false positives even after long animations, but splits on sustained >=8s TeamPreview", () => {
    const step = 2;
    const frames: VideoFrameAnalysis[] = [];
    for (let t = 0; t <= 220; t += step) {
      if (t >= 4 && t <= 16) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 20 && t <= 40) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 42 && t <= 70) {
        // Long animation without HUDs (28s), followed by a 2-frame switch-menu false positive
        frames.push(makeFrameAnalysis(t, "BattleAnimation"));
      } else if (t === 72 || t === 74) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 76 && t <= 118) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 120 && t <= 136) {
        // Hard-cut edit directly into Match 2 sustained TeamPreview (>= 8s)
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t >= 140 && t <= 200) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else {
        frames.push(makeFrameAnalysis(t, "Unknown"));
      }
    }

    const segments = segmentFramesIntoMatches(frames, 220, step);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.startTimeSec).toBe(2);
    expect(segments[0]?.endTimeSec).toBe(119.5);
    expect(segments[1]?.startTimeSec).toBe(120);
    expect(segments[1]?.hasTeamPreview).toBe(true);
  });

  it("ignores mid-battle resultRatingBoxVisible false positives and WIN-to-ratingCard transition blips", () => {
    const step = 1;
    const frames: VideoFrameAnalysis[] = [];
    for (let t = 0; t <= 160; t += step) {
      if (t >= 4 && t <= 20) {
        frames.push(makeFrameAnalysis(t, "TeamPreview"));
      } else if (t === 35 || t === 90 || t === 92) {
        // Mid-battle blue background false-triggering ratingCard without prior WIN/LOSS
        frames.push(
          makeFrameAnalysis(t, "BattleAnimation", {
            resultRatingBoxVisible: true,
            resultRatingRoiHash: 999,
          }),
        );
      } else if (t >= 24 && t <= 118) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 120 && t <= 123) {
        frames.push(makeFrameAnalysis(t, "BattleAnimation", { resultScreenOutcome: "WIN" }));
      } else if (t === 125) {
        // 1-frame transition blip between WIN screen and Rating Card
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else if (t >= 127 && t <= 131) {
        frames.push(
          makeFrameAnalysis(t, "BattleAnimation", {
            resultRatingBoxVisible: true,
            resultRatingRoiHash: 101,
          }),
        );
      } else {
        frames.push(makeFrameAnalysis(t, "Unknown"));
      }
    }

    const segments = segmentFramesIntoMatches(frames, 160, step);
    expect(segments).toEqual([
      {
        matchIndex: 0,
        startTimeSec: 3,
        endTimeSec: 133,
        hasTeamPreview: true,
      },
    ]);
  });

  it("does not trigger commandTimerVisible on a post-match rating card with zero battle HUDs", () => {
    const rgba = createRatingCardRgba(1);
    const [tx0, ty0, tx1, ty1] = toPixelBounds(DEFAULT_CHAMPIONS_ROI_LAYOUT.commandTimerBox, W, H);
    const boxW = tx1 - tx0;
    const boxH = ty1 - ty0;
    for (let y = ty0; y < ty1; y++) {
      for (let x = tx0; x < tx1; x++) {
        const idx = (y * W + x) * 4;
        rgba[idx] = 25;
        rgba[idx + 1] = 30;
        rgba[idx + 2] = 40;
      }
    }
    const midY = Math.round(ty0 + boxH * 0.46);
    for (let x = tx0 + 2; x < tx0 + Math.floor(boxW * 0.7); x++) {
      const isWhite = Math.floor((x - tx0) / 2) % 2 === 0;
      const idx = (midY * W + x) * 4;
      rgba[idx] = isWhite ? 235 : 25;
      rgba[idx + 1] = isWhite ? 235 : 30;
      rgba[idx + 2] = isWhite ? 235 : 40;
    }

    const analysis = analyzeVideoFrameRgba(rgba, W, H, 862_000);
    expect(analysis.commandTimerVisible).toBe(false);
    expect(analysis.phase).not.toBe("CommandSelect");
    expect(analysis.resultRatingBoxVisible).toBe(true);
  });

  it("rewinds up to 30s (without overlapping prior match) when a recording starts mid-battle without TeamPreview", () => {
    const step = 2;
    const frames: VideoFrameAnalysis[] = [];
    for (let t = 0; t <= 80; t += step) {
      if (t >= 18 && t <= 72) {
        frames.push(makeFrameAnalysis(t, "CommandSelect"));
      } else {
        frames.push(makeFrameAnalysis(t, "Unknown", { messageBoxVisible: t >= 4 && t <= 16 }));
      }
    }

    const segments = segmentFramesIntoMatches(frames, 80, step);
    expect(segments).toEqual([
      {
        matchIndex: 0,
        startTimeSec: 0,
        endTimeSec: 80,
        hasTeamPreview: false,
      },
    ]);
  });
});

function createTargetSelectRgba(slot: "p2a" | "p2b" | "p1a" | "p1b"): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(W * H * 4);
  const centers: Record<"p2a" | "p2b" | "p1a" | "p1b", [number, number]> = {
    p2a: [720, 330],
    p2b: [1210, 330],
    p1a: [720, 670],
    p1b: [1210, 670],
  };
  const [cx, cy] = centers[slot];
  // Soft lime highlight on the selected target slot card
  fillNormRect(
    buf,
    (cx - 160) / 1920,
    (cy - 60) / 1080,
    (cx + 160) / 1920,
    (cy + 60) / 1080,
    195,
    225,
    110,
  );
  // Target selection panel area (non-zero luma hash so OCR triggers)
  fillNormRect(buf, 1090 / 1920, 515 / 1080, 1405 / 1920, 580 / 1080, 40, 45, 60);
  return buf;
}

describe("VideoKifuAnalyzer.analyzeMatches", () => {
  it("detects and analyzes 2 consecutive matches in one video without cross-match state bleed", async () => {
    const parsedTeam = importSets(TEST_POKEPASTE);
    expect(isRight(parsedTeam)).toBe(true);
    if (!isRight(parsedTeam)) return;
    const myTeam = parsedTeam.right.members.filter((m): m is NonNullable<typeof m> => m !== null);

    // Sanity check our synthetic pixel builders against real analyzeVideoFrameRgba
    expect(analyzeVideoFrameRgba(createTeamPreviewRgba(), W, H, 0).phase).toBe("TeamPreview");
    expect(analyzeVideoFrameRgba(createCommandSelectRgba(), W, H, 0).phase).toBe("CommandSelect");
    expect(analyzeVideoFrameRgba(createMoveTime45Rgba(), W, H, 0).isMoveTime45).toBe(true);
    expect(analyzeVideoFrameRgba(createResultOutcomeRgba("WIN"), W, H, 0).resultScreenOutcome).toBe(
      "WIN",
    );
    expect(analyzeVideoFrameRgba(createRatingCardRgba(1), W, H, 0).resultRatingBoxVisible).toBe(
      true,
    );

    const durationSec = 320;
    const timeline = new Map<
      number,
      { rgba: Uint8ClampedArray; msg?: string; ratingText?: string; targetPanelText?: string }
    >();
    const teamPreviewRgba = createTeamPreviewRgba();
    const commandSelectRgba = createCommandSelectRgba();
    const moveTime45Rgba = createMoveTime45Rgba();
    const winResultRgba = createResultOutcomeRgba("WIN");
    const lossResultRgba = createResultOutcomeRgba("LOST");
    const ratingCard1Rgba = createRatingCardRgba(1);
    const ratingCard2Rgba = createRatingCardRgba(2);

    // Match 1 (10s..92s): Gengar + Incineroar vs Charizard + Venusaur -> WIN, Rating 1720
    for (let t = 10; t <= 24; t++) timeline.set(t, { rgba: teamPreviewRgba });
    timeline.set(28, {
      rgba: createMessageRgba(1),
      msg: "相手は リザードンと フシギバナを くりだした！",
    });
    timeline.set(30, {
      rgba: createMessageRgba(2),
      msg: "ゆけっ！ ゲンガー！ ガオガエン！",
    });
    timeline.set(34, { rgba: moveTime45Rgba });
    for (let t = 35; t <= 57; t++) timeline.set(t, { rgba: commandSelectRgba });
    timeline.set(58, {
      rgba: createTargetSelectRgba("p2b"),
      targetPanelText: "シャドーボール",
    });
    timeline.set(60, {
      rgba: createMessageRgba(3),
      msg: "ゲンガーの シャドーボール！",
    });
    timeline.set(64, {
      rgba: createMessageRgba(4),
      msg: "相手の リザードンは たおれた！",
    });
    timeline.set(68, {
      rgba: createMessageRgba(5),
      msg: "相手の フシギバナは たおれた！",
    });
    for (let t = 72; t <= 78; t++) timeline.set(t, { rgba: winResultRgba });
    for (let t = 80; t <= 86; t++) {
      timeline.set(t, { rgba: ratingCard1Rgba, ratingText: "レート: 1720" });
    }

    // Lobby gap: 87s..169s

    // Match 2 (170s..266s): Rillaboom + Kingambit vs Pelipper + Archaludon -> LOSS, Rating 1704
    for (let t = 170; t <= 184; t++) timeline.set(t, { rgba: teamPreviewRgba });
    timeline.set(188, {
      rgba: createMessageRgba(11),
      msg: "相手は ペリッパーと ブリジュラスを くりだした！",
    });
    timeline.set(190, {
      rgba: createMessageRgba(12),
      msg: "ゆけっ！ ゴリランダー！ ドドゲザン！",
    });
    timeline.set(194, { rgba: moveTime45Rgba });
    for (let t = 195; t <= 220; t++) timeline.set(t, { rgba: commandSelectRgba });
    timeline.set(222, {
      rgba: createMessageRgba(13),
      msg: "相手の ブリジュラスの りゅうせいぐん！",
    });
    timeline.set(226, {
      rgba: createMessageRgba(14),
      msg: "ゴリランダーは たおれた！",
    });
    timeline.set(230, {
      rgba: createMessageRgba(15),
      msg: "ドドゲザンは たおれた！",
    });
    for (let t = 236; t <= 242; t++) timeline.set(t, { rgba: lossResultRgba });
    for (let t = 244; t <= 250; t++) {
      timeline.set(t, { rgba: ratingCard2Rgba, ratingText: "レート: 1704" });
    }

    let currentSec = 0;
    const lobbyRgba = createLobbyRgba();
    const frameSource: VideoFrameSource = {
      durationSec,
      detectedLanguage: "ja",
      async seek(timeSec: number) {
        currentSec = Math.round(timeSec);
      },
      async captureFrame(): Promise<VideoFrameCaptured> {
        const entry = timeline.get(currentSec);
        return {
          rgba: entry?.rgba ?? lobbyRgba,
          width: W,
          height: H,
          timestampMs: currentSec * 1000,
        };
      },
      async recognizeRoiText(rect: NormalizedRect, _hint: RoiOcrHint): Promise<string | null> {
        const entry = timeline.get(currentSec);
        if (!entry) return null;
        if (rect === DEFAULT_CHAMPIONS_ROI_LAYOUT.resultRatingBox) {
          return entry.ratingText ?? null;
        }
        if (rect === DEFAULT_CHAMPIONS_ROI_LAYOUT.messageBox) {
          return entry.msg ?? null;
        }
        if (rect === DEFAULT_CHAMPIONS_ROI_LAYOUT.targetSelectionPanel) {
          return entry.targetPanelText ?? null;
        }
        return null;
      },
    };

    const detectedSegments = await detectVideoMatchSegments(frameSource, { scanStepSec: 2 });
    expect(detectedSegments).toHaveLength(2);

    const progressStages = new Set<string>();
    const analyzer = new VideoKifuAnalyzer({
      myTeam,
      dictionaries: TEST_DICTIONARIES,
      sampleStepSec: 1,
      scanStepSec: 2,
      onProgress: (p) => {
        if (p.stage) progressStages.add(`${p.stage}:${p.matchIndex ?? -1}/${p.totalMatches ?? 0}`);
      },
    });

    const results = await analyzer.analyzeMatches(frameSource);
    expect(results).toHaveLength(2);
    expect(progressStages.has("scanning:-1/0")).toBe(true);
    expect(progressStages.has("analyzing:0/2")).toBe(true);
    expect(progressStages.has("analyzing:1/2")).toBe(true);

    const match1 = results[0]!;
    expect(match1.error).toBeNull();
    expect(match1.summary).not.toBeNull();
    expect(match1.summary?.pbnText).toContain('[Regulation "M-D"]');
    expect(match1.summary?.result).toBe("win");
    expect(match1.summary?.detectedRating).toBe(1720);
    expect(match1.summary?.p1Selection.slice(0, 2)).toEqual([0, 1]);
    expect(match1.summary?.opponentSlugs).toEqual(["charizard", "venusaur"]);
    expect(match1.summary?.turnTimestamps[0]).toBe(28_000);

    const match2 = results[1]!;
    expect(match2.error).toBeNull();
    expect(match2.summary).not.toBeNull();
    expect(match2.summary?.pbnText).toContain('[Regulation "M-D"]');
    expect(match2.summary?.result).toBe("loss");
    expect(match2.summary?.detectedRating).toBe(1704);
    expect(match2.summary?.p1Selection.slice(0, 2)).toEqual([2, 3]);
    expect(match2.summary?.opponentSlugs).toEqual(["pelipper", "archaludon"]);
    expect(match2.summary?.turnTimestamps[0]).toBe(188_000);
  }, 15_000);

  it("isolates validation failure in an incomplete match without aborting valid sibling matches", async () => {
    const parsedTeam = importSets(TEST_POKEPASTE);
    expect(isRight(parsedTeam)).toBe(true);
    if (!isRight(parsedTeam)) return;
    const myTeam = parsedTeam.right.members.filter((m): m is NonNullable<typeof m> => m !== null);

    const durationSec = 180;
    const timeline = new Map<
      number,
      { rgba: Uint8ClampedArray; msg?: string; targetPanelText?: string }
    >();
    const moveTime45Rgba = createMoveTime45Rgba();
    const winResultRgba = createResultOutcomeRgba("WIN");

    // Match 1 (0..60s): Incomplete mid-battle clip where p2 leads were never observed before Turn 1 starts
    timeline.set(10, { rgba: createMessageRgba(1), msg: "ゆけっ！ ゲンガー！ ガオガエン！" });
    timeline.set(46, { rgba: moveTime45Rgba });
    timeline.set(50, { rgba: createMessageRgba(2), msg: "ゲンガーの シャドーボール！" });

    // Match 2 (90..140s): Complete valid match
    timeline.set(95, {
      rgba: createMessageRgba(3),
      msg: "相手は ペリッパーと ブリジュラスを くりだした！",
    });
    timeline.set(97, {
      rgba: createMessageRgba(4),
      msg: "ゆけっ！ ゴリランダー！ ドドゲザン！",
    });
    timeline.set(102, { rgba: moveTime45Rgba });
    timeline.set(106, {
      rgba: createTargetSelectRgba("p2b"),
      targetPanelText: "グラススライダー",
    });
    timeline.set(110, {
      rgba: createMessageRgba(5),
      msg: "ゴリランダーの グラススライダー！",
    });
    timeline.set(113, {
      rgba: createMessageRgba(6),
      msg: "相手の ペリッパーは たおれた！",
    });
    for (let t = 120; t <= 126; t++) timeline.set(t, { rgba: winResultRgba });

    let currentSec = 0;
    const lobbyRgba = createLobbyRgba();
    const frameSource: VideoFrameSource = {
      durationSec,
      detectedLanguage: "ja",
      async seek(timeSec: number) {
        currentSec = Math.round(timeSec);
      },
      async captureFrame(): Promise<VideoFrameCaptured> {
        const entry = timeline.get(currentSec);
        return {
          rgba: entry?.rgba ?? lobbyRgba,
          width: W,
          height: H,
          timestampMs: currentSec * 1000,
        };
      },
      async recognizeRoiText(rect: NormalizedRect): Promise<string | null> {
        if (rect === DEFAULT_CHAMPIONS_ROI_LAYOUT.messageBox) {
          return timeline.get(currentSec)?.msg ?? null;
        }
        if (rect === DEFAULT_CHAMPIONS_ROI_LAYOUT.targetSelectionPanel) {
          return timeline.get(currentSec)?.targetPanelText ?? null;
        }
        return null;
      },
    };

    const analyzer = new VideoKifuAnalyzer({
      myTeam,
      dictionaries: TEST_DICTIONARIES,
      regulation: "M-C",
      sampleStepSec: 1,
    });

    const results = await analyzer.analyzeMatches(frameSource, [
      { matchIndex: 0, startTimeSec: 0, endTimeSec: 60, hasTeamPreview: false },
      { matchIndex: 1, startTimeSec: 90, endTimeSec: 140, hasTeamPreview: false },
    ]);

    expect(results).toHaveLength(2);
    expect(results[0]?.summary).toBeNull();
    expect(results[0]?.error).toContain("LeadSlotUnresolved");
    expect(results[1]?.error).toBeNull();
    expect(results[1]?.summary?.result).toBe("win");
    expect(results[1]?.summary?.opponentSlugs).toEqual(["pelipper", "archaludon"]);
  });
});
