import type { ScreenId, ScreenScene } from "./types";

const SCENE_PREFIX = "excalidraw-workspace-scene:";

export const sceneStorageKey = (screenId: ScreenId) =>
  `${SCENE_PREFIX}${screenId}`;

export const loadScreenScene = (screenId: ScreenId): ScreenScene | null => {
  try {
    const raw = localStorage.getItem(sceneStorageKey(screenId));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray(parsed.elements) &&
      parsed.appState &&
      typeof parsed.appState === "object"
    ) {
      return parsed as ScreenScene;
    }
  } catch (error) {
    console.warn("Failed to load screen scene:", error);
  }
  return null;
};

export const saveScreenScene = (screenId: ScreenId, scene: ScreenScene) => {
  try {
    localStorage.setItem(sceneStorageKey(screenId), JSON.stringify(scene));
  } catch (error) {
    console.warn("Failed to save screen scene:", error);
  }
};

export const deleteScreenScene = (screenId: ScreenId) => {
  try {
    localStorage.removeItem(sceneStorageKey(screenId));
  } catch (error) {
    console.warn("Failed to delete screen scene:", error);
  }
};
