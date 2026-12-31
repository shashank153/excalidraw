import { del, patch, post, put } from "./api";
import { navigate } from "./router";
import { attempt, confirm, prompt, toast, toastError } from "./ui";

import type { Collection, SceneCard } from "./api";

export const createWorkspace = async () => {
  const name = await prompt({
    title: "Create a workspace",
    label: "Workspace name",
    confirm: "Create",
  });
  const created =
    name &&
    (await attempt(() => post<{ id: string }>("/api/workspaces", { name })));
  if (created) {
    navigate(`/w/${created.id}`);
  }
  return !!created;
};

export const createScene = async (
  workspaceId: string,
  collectionId: string | null,
) => {
  const created = await attempt(() =>
    post<{ id: string }>(`/api/workspaces/${workspaceId}/scenes`, {
      collectionId,
    }),
  );
  if (created) {
    navigate(`/s/${created.id}`);
  }
};

export const renameScene = async (scene: { id: string; name: string }) => {
  const name = await prompt({
    title: "Rename scene",
    value: scene.name,
    confirm: "Rename",
  });
  return (
    !!name &&
    !!(await attempt(() => patch(`/api/scenes/${scene.id}`, { name })))
  );
};

export const trashScene = async (scene: { id: string; name: string }) => {
  const done = await attempt(() => del(`/api/scenes/${scene.id}`));
  if (done) {
    toast(`"${scene.name}" moved to trash`);
  }
  return !!done;
};

export const deleteForever = async (scene: SceneCard) =>
  (await confirm({
    title: "Delete permanently?",
    text: `"${scene.name}" and its comments will be gone for everyone. This can't be undone.`,
    confirm: "Delete permanently",
    danger: true,
  })) && !!(await attempt(() => del(`/api/scenes/${scene.id}/permanently`)));

export const moveScene = async (
  sceneId: string,
  target: Pick<Collection, "id" | "name" | "private">,
) => {
  const done = await attempt(() =>
    patch(`/api/scenes/${sceneId}`, { collectionId: target.id }),
  );
  if (done) {
    toast(`Moved to ${target.name}`);
  }
};

export const duplicateScene = (sceneId: string) =>
  attempt(() => post(`/api/scenes/${sceneId}/duplicate`));

export const pinScene = (scene: SceneCard) =>
  attempt(() => put(`/api/scenes/${scene.id}/pin`, { pinned: !scene.pinned }));

export const quickExport = (
  sceneId: string,
  type: "png" | "svg" | "excalidraw",
) =>
  attempt(async () =>
    (await import("./sceneFiles")).downloadScene(sceneId, type),
  );

/** takes `.excalidraw` files, and zips of them as made by the export */
export const importScenes = async (
  workspaceId: string,
  collections: Collection[],
  collectionId: string | null,
  files: File[],
  onProgress: (done: number, total: number) => void = () => {},
) => {
  const { importFile } = await import("./sceneFiles");
  const queue: { file: File; collectionId: string | null }[] = [];
  // the private collection comes last, so its name always means that one:
  // private scenes in an export must not turn up in a shared collection
  const byName = new Map(
    [...collections]
      .sort((a, b) => Number(a.private) - Number(b.private))
      .map((item) => [item.name, item.id]),
  );

  for (const file of files) {
    if (!file.name.endsWith(".zip")) {
      queue.push({ file, collectionId });
      continue;
    }
    const { unzipSync } = await import("fflate");
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
    for (const [path, content] of Object.entries(entries)) {
      const parts = path.split("/");
      const name = parts.pop()!;
      if (!name.endsWith(".excalidraw") || path.startsWith("__MACOSX")) {
        continue;
      }
      const folder = parts.pop();
      let target = collectionId;
      if (folder && !collectionId) {
        if (!byName.has(folder)) {
          const { id } = await post<{ id: string }>(
            `/api/workspaces/${workspaceId}/collections`,
            { name: folder },
          );
          byName.set(folder, id);
        }
        target = byName.get(folder)!;
      }
      queue.push({
        file: new File([content as BlobPart], name, {
          type: "application/json",
        }),
        collectionId: target,
      });
    }
  }

  let done = 0;
  const failed: string[] = [];
  for (const { file, collectionId: target } of queue) {
    onProgress(done, queue.length);
    try {
      await importFile(workspaceId, target, file);
      done++;
    } catch {
      failed.push(file.name);
    }
  }
  if (failed.length) {
    toastError(`Couldn't import ${failed.join(", ")}`);
  }
  if (done) {
    toast(done === 1 ? "Imported 1 scene" : `Imported ${done} scenes`);
  }
  return done;
};

export const pickFiles = (accept: string) =>
  new Promise<File[]>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = accept;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });

export const SCENE_FILES = ".excalidraw,.json,.png,.svg,.zip";
