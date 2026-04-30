import { exportToCanvas } from "@excalidraw/excalidraw";

import { loadScreenScene } from "./sceneStorage";

import type { ScreenId } from "./types";

const THUMB_PREFIX = "excalidraw-workspace-thumb:";
const MAX_DIMENSION = 480;

const thumbStorageKey = (id: ScreenId) => `${THUMB_PREFIX}${id}`;

export const loadThumbnail = (id: ScreenId): string | null => {
  try {
    return localStorage.getItem(thumbStorageKey(id));
  } catch (error) {
    console.warn("Failed to load thumbnail:", error);
    return null;
  }
};

export const saveThumbnail = (id: ScreenId, dataUrl: string) => {
  try {
    localStorage.setItem(thumbStorageKey(id), dataUrl);
  } catch (error) {
    // Most likely a quota exception; ignore so we degrade to placeholder.
    console.warn("Failed to save thumbnail:", error);
  }
};

export const deleteThumbnail = (id: ScreenId) => {
  try {
    localStorage.removeItem(thumbStorageKey(id));
  } catch (error) {
    console.warn("Failed to delete thumbnail:", error);
  }
};

export const copyThumbnail = (sourceId: ScreenId, targetId: ScreenId) => {
  const src = loadThumbnail(sourceId);
  if (src) {
    saveThumbnail(targetId, src);
  }
};

export const generateScreenThumbnail = async (
  id: ScreenId,
): Promise<string | null> => {
  const scene = loadScreenScene(id);
  if (!scene || scene.elements.length === 0) {
    deleteThumbnail(id);
    return null;
  }
  try {
    const canvas = await exportToCanvas({
      elements: scene.elements,
      appState: scene.appState,
      files: {},
      maxWidthOrHeight: MAX_DIMENSION,
    });
    const dataUrl = canvas.toDataURL("image/png");
    saveThumbnail(id, dataUrl);
    return dataUrl;
  } catch (error) {
    console.warn("Failed to generate thumbnail:", error);
    return null;
  }
};
