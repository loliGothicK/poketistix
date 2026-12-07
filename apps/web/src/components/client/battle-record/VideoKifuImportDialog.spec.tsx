import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material";
import { I18nextProvider } from "react-i18next";
import i18n from "i18next";
import { isRight } from "fp-ts/lib/Either";
import { importSets } from "@/lib/pokepaste";
import enTranslations from "@locales/en/translation.json";
import * as videoKifuAnalyzer from "@/services/videoKifuAnalyzer";
import { VideoKifuImportDialog } from "./VideoKifuImportDialog";

vi.mock("@/services/videoKifuAnalyzer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/videoKifuAnalyzer")>();
  return {
    ...actual,
    analyzeBattleVideoMatches: vi.fn(),
  };
});

const testI18n = i18n.createInstance();
await testI18n.init({
  lng: "en",
  fallbackLng: "en",
  resources: {
    en: { translation: enTranslations },
  },
});

const theme = createTheme();

const TEAM_POKEPASTE = `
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
`.trim();

const parsedTeam = importSets(TEAM_POKEPASTE);
if (!isRight(parsedTeam)) {
  throw new Error("Invalid test team pokepaste");
}
const teamMembers = parsedTeam.right.members.filter((m): m is NonNullable<typeof m> => m !== null);

const PBN_MATCH_1 = `[PBN "1.0.0"]
[Regulation "M-C"]
[Sheet "CTS"]
[Result "WIN"]

@select 0, 1
@p2 0 charizard
@p2 1 venusaur

@lead @t=12000ms
  switch p1a gengar 137/137
  switch p1b incineroar 202/202
  switch p2a charizard 100%
  switch p2b venusaur 100%

[Turn 1] @t=20000ms
  move p1a shadow-ball -> p2a`;

const PBN_MATCH_2 = `[PBN "1.0.0"]
[Regulation "M-C"]
[Sheet "CTS"]
[Result "LOST"]

@select 2, 3
@p2 0 pelipper
@p2 1 archaludon

@lead @t=190000ms
  switch p1a rillaboom 207/207
  switch p1b kingambit 207/207
  switch p2a pelipper 100%
  switch p2b archaludon 100%

[Turn 1] @t=200000ms
  move p2b draco-meteor -> p1a`;

describe("VideoKifuImportDialog multi-match flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-video");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  it("displays detected matches, switches active PBN per match, and saves selected batch entries", async () => {
    const summary1 = {
      ...videoKifuAnalyzer.parsePbnToAnalysisSummary(PBN_MATCH_1),
      detectedRating: 1720,
    };
    const summary2 = {
      ...videoKifuAnalyzer.parsePbnToAnalysisSummary(PBN_MATCH_2),
      detectedRating: 1704,
    };

    vi.mocked(videoKifuAnalyzer.analyzeBattleVideoMatches).mockResolvedValue([
      {
        segment: { matchIndex: 0, startTimeSec: 10, endTimeSec: 90, hasTeamPreview: true },
        summary: summary1,
        error: null,
      },
      {
        segment: { matchIndex: 1, startTimeSec: 170, endTimeSec: 260, hasTeamPreview: true },
        summary: summary2,
        error: null,
      },
      {
        segment: { matchIndex: 2, startTimeSec: 300, endTimeSec: 330, hasTeamPreview: false },
        summary: null,
        error: "Lead deployment was missed",
      },
    ]);

    const onApplyDraft = vi.fn();
    const onImportBatch = vi.fn().mockResolvedValue(undefined);

    render(
      <ThemeProvider theme={theme}>
        <I18nextProvider i18n={testI18n}>
          <VideoKifuImportDialog
            open={true}
            onClose={vi.fn()}
            teamId="team-1"
            teamMembers={teamMembers}
            regulation="M-C"
            onApplyDraft={onApplyDraft}
            onImportBatch={onImportBatch}
          />
        </I18nextProvider>
      </ThemeProvider>,
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const fakeFile = new File([new Uint8Array([0, 1, 2])], "session.mp4", { type: "video/mp4" });
    fireEvent.change(input, { target: { files: [fakeFile] } });

    fireEvent.click(screen.getByText("Extract Kifu from Video"));

    await waitFor(() => {
      expect(screen.getByText("Detected Matches (3)")).toBeDefined();
    });

    expect(screen.getByText("Match #1")).toBeDefined();
    expect(screen.getByText("Match #2")).toBeDefined();
    expect(screen.getByText("Match #3")).toBeDefined();
    expect(screen.getByText("Failed")).toBeDefined();
    expect(screen.getByText("R1720")).toBeDefined();
    expect(screen.getByText("R1704")).toBeDefined();

    // Initially Match #1 is active
    const pbnTextarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(pbnTextarea.value).toContain("@p2 0 charizard");

    // Click Match #2 -> switches editor to Match #2's PBN
    fireEvent.click(screen.getByText("Match #2"));
    expect(pbnTextarea.value).toContain("@p2 0 pelipper");

    // Apply current match (#2) to single-record form
    fireEvent.click(screen.getByText("Apply Current Match to Form"));
    expect(onApplyDraft).toHaveBeenCalledTimes(1);
    expect(onApplyDraft.mock.calls[0]?.[0]?.result).toBe("loss");
    expect(onApplyDraft.mock.calls[0]?.[0]?.rating).toBe("1704");

    // Batch save sends the 2 valid checked matches (#1 and #2)
    fireEvent.click(screen.getByText("Save Selected (2)"));
    await waitFor(() => {
      expect(onImportBatch).toHaveBeenCalledTimes(1);
    });
    const batchArg = onImportBatch.mock.calls[0]?.[0];
    expect(batchArg).toHaveLength(2);
    expect(batchArg[0]?.draft.result).toBe("win");
    expect(batchArg[0]?.startTimeSec).toBe(10);
    expect(batchArg[1]?.draft.result).toBe("loss");
    expect(batchArg[1]?.startTimeSec).toBe(170);
  });

  it("unchecks already-saved matches when batch save fails midway so retry avoids duplicates", async () => {
    const summary1 = videoKifuAnalyzer.parsePbnToAnalysisSummary(PBN_MATCH_1);
    const summary2 = videoKifuAnalyzer.parsePbnToAnalysisSummary(PBN_MATCH_2);

    vi.mocked(videoKifuAnalyzer.analyzeBattleVideoMatches).mockResolvedValue([
      {
        segment: { matchIndex: 0, startTimeSec: 10, endTimeSec: 90, hasTeamPreview: true },
        summary: summary1,
        error: null,
      },
      {
        segment: { matchIndex: 1, startTimeSec: 170, endTimeSec: 260, hasTeamPreview: true },
        summary: summary2,
        error: null,
      },
    ]);

    let attempt = 0;
    const onImportBatch = vi.fn(async (_entries, onEntrySaved) => {
      attempt += 1;
      if (attempt === 1) {
        onEntrySaved?.(0);
        throw new Error("Temporary network error");
      }
      onEntrySaved?.(0);
    });

    render(
      <ThemeProvider theme={theme}>
        <I18nextProvider i18n={testI18n}>
          <VideoKifuImportDialog
            open={true}
            onClose={vi.fn()}
            teamId="team-1"
            teamMembers={teamMembers}
            regulation="M-C"
            onApplyDraft={vi.fn()}
            onImportBatch={onImportBatch}
          />
        </I18nextProvider>
      </ThemeProvider>,
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File([new Uint8Array([1])], "session.mp4", { type: "video/mp4" })] },
    });

    fireEvent.click(screen.getByText("Extract Kifu from Video"));
    await waitFor(() => {
      expect(screen.getByText("Save Selected (2)")).toBeDefined();
    });

    // First attempt saves Match #1, then fails on Match #2
    fireEvent.click(screen.getByText("Save Selected (2)"));
    await waitFor(() => {
      expect(screen.getByText("Temporary network error")).toBeDefined();
    });

    // Match #1 is now unchecked; retry button shows Save Selected (1)
    expect(screen.getByText("Save Selected (1)")).toBeDefined();
    fireEvent.click(screen.getByText("Save Selected (1)"));

    await waitFor(() => {
      expect(onImportBatch).toHaveBeenCalledTimes(2);
    });
    const retryEntries = onImportBatch.mock.calls[1]?.[0];
    expect(retryEntries).toHaveLength(1);
    expect(retryEntries[0]?.matchIndex).toBe(1);
  });
});
