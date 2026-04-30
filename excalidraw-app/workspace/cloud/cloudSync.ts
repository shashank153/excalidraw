import { loadScreenScene, saveScreenScene } from "../sceneStorage";
import { saveWorkspace } from "../storage";

import {
  ensureFolder,
  fetchJsonFile,
  findFile,
  listChildren,
  upsertJsonFile,
} from "./driveApi";

import type { ScreenScene, WorkspaceState } from "../types";

const FOLDER_NAME = "Excalidraw Workspace";
const WORKSPACE_FILENAME = "workspace.json";
const SCREEN_FILE_PREFIX = "screen-";
const SCREEN_FILE_SUFFIX = ".json";

const screenFileName = (id: string) =>
  `${SCREEN_FILE_PREFIX}${id}${SCREEN_FILE_SUFFIX}`;

export type CloudSaveResult = {
  workspaceFileId: string;
  screenCount: number;
};

export const saveWorkspaceToDrive = async (
  workspaceState: WorkspaceState,
): Promise<CloudSaveResult> => {
  const folder = await ensureFolder(FOLDER_NAME);

  // Index existing files by name so we can upsert by id rather than create
  // duplicates.
  const existing = await listChildren(folder.id);
  const existingByName = new Map(existing.map((f) => [f.name, f]));

  // 1) Workspace metadata file.
  const workspaceFile = await upsertJsonFile({
    name: WORKSPACE_FILENAME,
    parentId: folder.id,
    content: workspaceState,
    existingId: existingByName.get(WORKSPACE_FILENAME)?.id,
  });

  // 2) One file per screen, only for screens that have scene data locally.
  let screenCount = 0;
  for (const screenId of Object.keys(workspaceState.screens)) {
    const scene = loadScreenScene(screenId);
    if (!scene) {
      continue;
    }
    const fileName = screenFileName(screenId);
    await upsertJsonFile({
      name: fileName,
      parentId: folder.id,
      content: scene,
      existingId: existingByName.get(fileName)?.id,
    });
    screenCount += 1;
  }

  return {
    workspaceFileId: workspaceFile.id,
    screenCount,
  };
};

export type CloudLoadResult = {
  workspace: WorkspaceState;
  screensRestored: number;
};

export const loadWorkspaceFromDrive =
  async (): Promise<CloudLoadResult | null> => {
    const folder = await findFile({
      name: FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder",
    });
    if (!folder) {
      return null;
    }
    const files = await listChildren(folder.id);
    const workspaceFile = files.find((f) => f.name === WORKSPACE_FILENAME);
    if (!workspaceFile) {
      return null;
    }
    const workspace = await fetchJsonFile<WorkspaceState>(workspaceFile.id);

    // Pull every screen-{id}.json file in parallel; keep going even if some
    // individual fetches fail (one missing scene shouldn't block the rest).
    const screenFiles = files.filter(
      (f) =>
        f.name.startsWith(SCREEN_FILE_PREFIX) &&
        f.name.endsWith(SCREEN_FILE_SUFFIX),
    );
    const settled = await Promise.allSettled(
      screenFiles.map(async (file) => {
        const id = file.name.slice(
          SCREEN_FILE_PREFIX.length,
          file.name.length - SCREEN_FILE_SUFFIX.length,
        );
        const scene = await fetchJsonFile<ScreenScene>(file.id);
        return { id, scene };
      }),
    );
    let screensRestored = 0;
    for (const result of settled) {
      if (result.status === "fulfilled") {
        saveScreenScene(result.value.id, result.value.scene);
        screensRestored += 1;
      }
    }

    // Persist the workspace metadata locally so the app picks it up on its
    // next render via useWorkspace's loadWorkspace().
    saveWorkspace(workspace);

    return { workspace, screensRestored };
  };
