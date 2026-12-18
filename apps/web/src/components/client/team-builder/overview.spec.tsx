import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { ThemeProvider, createTheme } from "@mui/material";
import { I18nextProvider } from "react-i18next";
import i18n from "i18next";
import TeamOverview from "./overview";
import type { Team } from "@/store/team/team";

let mockIsMobile = false;

vi.mock("@mui/material", async () => {
  const actual = await vi.importActual<typeof import("@mui/material")>("@mui/material");
  return {
    ...actual,
    useMediaQuery: () => mockIsMobile,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("next/image", () => ({
  default: ({
    src,
    alt,
    width,
    height,
  }: {
    src: string;
    alt: string;
    width?: number;
    height?: number;
  }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} width={width} height={height} />
  ),
}));

vi.mock("@/components/client/share/ShareButton", () => ({
  ShareButton: () => <button type="button">Share</button>,
}));

vi.mock("@/components/client/team-builder/TeamNotesWorkspace", () => ({
  TeamNotesWorkspace: () => <div data-testid="team-notes-workspace" />,
}));

const sampleTeam: Team = {
  id: "team_01",
  name: "Gardevoir",
  members: [
    {
      boxId: "box_01",
      slug: "gardevoir",
      identifier: "gardevoir",
      ability: 36,
      item: 252,
      gender: { fixed: false },
      nature: { plus: "spa", minus: "atk" },
      evs: { hp: 32, atk: 0, def: 2, spa: 32, spd: 0, spe: 0 },
      moves: [null, null, null, null],
    },
    {
      boxId: "box_02",
      slug: "incineroar",
      identifier: "incineroar",
      ability: 22,
      item: 135,
      gender: { fixed: false },
      nature: { plus: "def", minus: "spa" },
      evs: { hp: 32, atk: 0, def: 10, spa: 0, spd: 14, spe: 10 },
      moves: [null, null, null, null],
    },
    null,
    null,
    null,
    null,
  ],
};

vi.mock("@/hooks/useActiveTeam", () => ({
  useActiveTeam: () => [
    sampleTeam,
    vi.fn(),
    vi.fn(),
    vi.fn(),
    vi.fn(),
    vi.fn(),
    false,
    false,
    vi.fn(),
    vi.fn(),
  ],
}));

const resources = {
  en: {
    translation: {
      teamBuilder: {
        teamName: "Team Name",
        dragToReorder: "Drag to reorder",
        noItem: "No item",
        emptyMember: "Slot {{index}}",
        back: "Back",
        teamOverviewTitle: "Team Overview",
        tabMembers: "Members",
        tabTeamNotes: "Notes",
      },
      pokemon: {
        gardevoir: { name: "Gardevoir" },
        incineroar: { name: "Incineroar" },
      },
      items: {
        "focus-sash": { name: "Focus Sash" },
        "sitrus-berry": { name: "Sitrus Berry" },
      },
    },
  },
};

const testI18n = i18n.createInstance();
await testI18n.init({
  lng: "en",
  fallbackLng: "en",
  resources,
});

function renderOverview(props?: Parameters<typeof TeamOverview>[0]) {
  const theme = createTheme();
  return render(
    <I18nextProvider i18n={testI18n}>
      <ThemeProvider theme={theme}>
        <TeamOverview {...props} />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

function normalizeSnapshotHtml(html: string) {
  return html
    .replace(/css-[a-z0-9]+/g, "css-HASH")
    .replace(/«r[a-z0-9]+»/g, "«rID»")
    .replace(/_r_[a-z0-9]+_/g, "_r_ID_")
    .replace(/aria-describedby="DndDescribedBy-\d+"/g, 'aria-describedby="DndDescribedBy-ID"');
}

describe("TeamOverview viewport baselines", () => {
  beforeEach(() => {
    mockIsMobile = false;
  });

  it("locks in desktop baseline appearance", () => {
    mockIsMobile = false;
    const { container } = renderOverview({ activeSlot: 0 });
    expect(normalizeSnapshotHtml(container.innerHTML)).toMatchSnapshot();
  });

  it("locks in mobile baseline appearance", () => {
    mockIsMobile = true;
    const { container } = renderOverview({ activeSlot: 0, onBack: vi.fn() });
    expect(normalizeSnapshotHtml(container.innerHTML)).toMatchSnapshot();
  });

  it("renders compact mini-icon mode without team name input or inline text labels", () => {
    mockIsMobile = false;
    const onSelectSlot = vi.fn();
    const { queryByLabelText, queryByText, getByTestId } = renderOverview({
      activeSlot: 0,
      compact: true,
      onSelectSlot,
    });

    expect(queryByLabelText("Team Name")).toBeNull();
    expect(queryByText("Gardevoir")).toBeNull();
    expect(queryByText("@ Focus Sash")).toBeNull();

    const slot0 = getByTestId("team-overview-compact-slot-0");
    const slot2 = getByTestId("team-overview-compact-slot-2");
    expect(slot0.querySelector('img[alt="gardevoir"]')).not.toBeNull();
    expect(slot0.querySelector('img[alt="focus-sash"]')).not.toBeNull();
    expect(slot2.textContent).toBe("3");

    slot0.click();
    expect(onSelectSlot).toHaveBeenCalledWith(0);
  });

  it("renders full details when compact is false (e.g. iPad with drawer closed)", () => {
    mockIsMobile = false;
    const { getByLabelText, getByText } = renderOverview({
      activeSlot: 0,
      compact: false,
    });

    expect(getByLabelText("Team Name")).not.toBeNull();
    expect(getByText("Gardevoir")).not.toBeNull();
    expect(getByText("@ Focus Sash")).not.toBeNull();
    expect(getByText("Incineroar")).not.toBeNull();
    expect(getByText("@ Sitrus Berry")).not.toBeNull();
  });
});
