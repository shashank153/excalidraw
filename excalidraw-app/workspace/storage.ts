import type { Screen, Space, WorkspaceState } from "./types";

const STORAGE_KEY = "excalidraw-workspace-v1";

export const createId = (): string => {
  if (typeof window !== "undefined" && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export const makeDefaultWorkspace = (): WorkspaceState => {
  const screenId = createId();
  const spaceId = createId();
  const now = Date.now();

  const screen: Screen = {
    id: screenId,
    name: "Screen 1",
    createdAt: now,
    updatedAt: now,
  };

  const space: Space = {
    id: spaceId,
    name: "My space",
    screenIds: [screenId],
  };

  return {
    spaces: [space],
    screens: { [screenId]: screen },
    activeSpaceId: spaceId,
    activeScreenId: screenId,
    view: "canvas",
  };
};

const isWorkspaceState = (value: unknown): value is WorkspaceState => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const v = value as Partial<WorkspaceState>;
  return (
    Array.isArray(v.spaces) &&
    typeof v.screens === "object" &&
    v.screens !== null &&
    typeof v.activeSpaceId === "string"
  );
};

export const loadWorkspace = (): WorkspaceState => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (isWorkspaceState(parsed)) {
        // Guard against orphan active ids after manual storage edits.
        const activeSpace =
          parsed.spaces.find((space) => space.id === parsed.activeSpaceId) ??
          parsed.spaces[0];
        const activeSpaceId = activeSpace?.id ?? parsed.activeSpaceId;
        const fallbackScreenId = activeSpace?.screenIds[0] ?? null;
        const activeScreenId =
          parsed.activeScreenId &&
          parsed.screens[parsed.activeScreenId] &&
          activeSpace?.screenIds.includes(parsed.activeScreenId)
            ? parsed.activeScreenId
            : fallbackScreenId;

        return {
          ...parsed,
          activeSpaceId,
          activeScreenId,
          view: parsed.view === "dashboard" ? "dashboard" : "canvas",
        };
      }
    }
  } catch (error) {
    console.warn("Failed to load workspace state:", error);
  }
  return makeDefaultWorkspace();
};

export const saveWorkspace = (state: WorkspaceState) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn("Failed to save workspace state:", error);
  }
};
