import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "@excalidraw/excalidraw/types";

export type SpaceId = string;
export type ScreenId = string;

export type ScreenScene = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
};

export type Screen = {
  id: ScreenId;
  name: string;
  createdAt: number;
  updatedAt: number;
};

export type Space = {
  id: SpaceId;
  name: string;
  screenIds: ScreenId[];
};

export type WorkspaceView = "dashboard" | "canvas";

export type WorkspaceState = {
  spaces: Space[];
  screens: Record<ScreenId, Screen>;
  activeSpaceId: SpaceId;
  activeScreenId: ScreenId | null;
  view: WorkspaceView;
};
