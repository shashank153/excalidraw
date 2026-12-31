import {
  exportScene,
  getDataURL,
  getNonDeletedElements,
  loadFromBlob,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";

import { isInitializedImageElement } from "@excalidraw/element";

import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";

import { get, post, put } from "./api";

export type SceneContent = {
  id: string;
  name: string;
  elements: ExcalidrawElement[];
  appState: Partial<AppState>;
};

/** which link gives access to a scene's images, when it isn't the session */
export type FileAccess = {
  share?: string | null;
  link?: string;
  presentation?: string;
  remote?: string;
};

const fileUrl = (sceneId: string, fileId: string, access: FileAccess) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(access)) {
    if (value) {
      params.set(key, value);
    }
  }
  const query = params.toString();
  return `/api/scenes/${sceneId}/files/${fileId}${query ? `?${query}` : ""}`;
};

export const loadImages = async (
  sceneId: string,
  elements: readonly ExcalidrawElement[],
  known: BinaryFiles = {},
  access: FileAccess = {},
): Promise<BinaryFileData[]> => {
  const wanted = new Set<FileId>();
  for (const element of elements) {
    if (
      isInitializedImageElement(element) &&
      !element.isDeleted &&
      !known[element.fileId]
    ) {
      wanted.add(element.fileId);
    }
  }
  const loaded = await Promise.all(
    [...wanted].map(async (fileId): Promise<BinaryFileData | null> => {
      const response = await fetch(fileUrl(sceneId, fileId, access)).catch(
        () => null,
      );
      if (!response?.ok) {
        return null;
      }
      const blob = await response.blob();
      return {
        id: fileId,
        mimeType: blob.type as BinaryFileData["mimeType"],
        dataURL: await getDataURL(blob),
        created: Date.now(),
      };
    }),
  );
  return loaded.filter((file) => file !== null);
};

export const uploadImage = (sceneId: string, file: BinaryFileData) =>
  put(`/api/scenes/${sceneId}/files/${file.id}`, { dataURL: file.dataURL });

const toRecord = (files: BinaryFileData[]): BinaryFiles =>
  Object.fromEntries(files.map((file) => [file.id, file]));

export const loadScene = async (sceneId: string) => {
  const scene = await get<SceneContent>(`/api/scenes/${sceneId}`);
  const elements = getNonDeletedElements(restoreElements(scene.elements, null));
  return {
    name: scene.name,
    elements,
    appState: scene.appState,
    files: toRecord(await loadImages(sceneId, elements)),
  };
};

type Drawing = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
};

export const saveThumbnail = async (sceneId: string, drawing: Drawing) => {
  const elements = getNonDeletedElements(drawing.elements);
  if (!elements.length) {
    return;
  }
  const blob = await exportScene({
    type: "png",
    data: { ...drawing, elements },
    config: { maxWidthOrHeight: 560, padding: 16 },
  });
  await put(`/api/scenes/${sceneId}/thumbnail`, {
    dataURL: await getDataURL(blob),
  });
};

export const toExcalidrawFile = ({ elements, appState, files }: Drawing) =>
  serializeAsJSON(elements, appState, files, "local");

export const download = (blob: Blob, fileName: string) => {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
};

export const safeFileName = (name: string) =>
  name.replace(/[\\/:*?"<>|]+/g, "-").trim() || "Untitled";

export const downloadScene = async (
  sceneId: string,
  type: "png" | "svg" | "excalidraw",
) => {
  const scene = await loadScene(sceneId);
  const fileName = `${safeFileName(scene.name)}.${type}`;
  if (type === "excalidraw") {
    const json = toExcalidrawFile(scene);
    download(new Blob([json], { type: "application/json" }), fileName);
    return;
  }
  if (!scene.elements.length) {
    throw new Error("This scene is empty");
  }
  if (type === "png") {
    download(
      await exportScene({
        type,
        data: scene,
        config: { scale: 2, padding: 20 },
      }),
      fileName,
    );
    return;
  }
  const svg = await exportScene({ type, data: scene, config: { padding: 20 } });
  const markup = new XMLSerializer().serializeToString(svg);
  download(new Blob([markup], { type: "image/svg+xml" }), fileName);
};

/** makes a scene out of an `.excalidraw` file, or an image containing one */
export const importFile = async (
  workspaceId: string,
  collectionId: string | null,
  file: File,
) => {
  const drawing = await loadFromBlob(file, null, null);
  const elements = getNonDeletedElements(drawing.elements);
  const { id } = await post<{ id: string }>(
    `/api/workspaces/${workspaceId}/scenes`,
    {
      collectionId,
      name: file.name.replace(/(\.excalidraw)?\.\w+$/, "") || "Imported scene",
      elements,
      appState: drawing.appState,
    },
  );
  const used = new Set(
    elements.map(
      (element) => isInitializedImageElement(element) && element.fileId,
    ),
  );
  for (const image of Object.values(drawing.files)) {
    if (used.has(image.id)) {
      await uploadImage(id, image);
    }
  }
  await saveThumbnail(id, { ...drawing, elements }).catch(() => {});
  return id;
};
