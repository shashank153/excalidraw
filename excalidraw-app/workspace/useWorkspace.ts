import { useEffect, useMemo, useRef, useState } from "react";

import {
  deleteScreenScene,
  loadScreenScene,
  saveScreenScene as saveScreenSceneToStorage,
} from "./sceneStorage";
import { createId, loadWorkspace, saveWorkspace } from "./storage";
import { copyThumbnail, deleteThumbnail } from "./thumbnailStorage";

import type {
  Screen,
  ScreenId,
  ScreenScene,
  Space,
  SpaceId,
  WorkspaceState,
} from "./types";

const SAVE_DEBOUNCE_MS = 250;

export type WorkspaceActions = {
  createSpace: (name?: string) => SpaceId;
  renameSpace: (id: SpaceId, name: string) => void;
  deleteSpace: (id: SpaceId) => void;
  switchSpace: (id: SpaceId) => void;

  createScreen: (spaceId?: SpaceId, name?: string) => ScreenId;
  renameScreen: (id: ScreenId, name: string) => void;
  deleteScreen: (id: ScreenId) => void;
  copyScreenToSpace: (screenId: ScreenId, targetSpaceId: SpaceId) => ScreenId;

  saveScreenScene: (id: ScreenId, scene: ScreenScene) => void;

  openScreen: (id: ScreenId) => void;
  openDashboard: () => void;
};

export const useWorkspace = (): {
  state: WorkspaceState;
  actions: WorkspaceActions;
} => {
  const [state, setState] = useState<WorkspaceState>(() => loadWorkspace());

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveWorkspace(state);
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
    };
  }, [state]);

  const actions = useMemo<WorkspaceActions>(() => {
    const createSpace: WorkspaceActions["createSpace"] = (name) => {
      const spaceId = createId();
      const screenId = createId();
      const now = Date.now();
      setState((prev) => {
        const space: Space = {
          id: spaceId,
          name: name?.trim() || `Space ${prev.spaces.length + 1}`,
          screenIds: [screenId],
        };
        const screen: Screen = {
          id: screenId,
          name: "Screen 1",
          createdAt: now,
          updatedAt: now,
        };
        return {
          ...prev,
          spaces: [...prev.spaces, space],
          screens: { ...prev.screens, [screenId]: screen },
          activeSpaceId: spaceId,
          activeScreenId: screenId,
          view: "dashboard",
        };
      });
      return spaceId;
    };

    const renameSpace: WorkspaceActions["renameSpace"] = (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }
      setState((prev) => ({
        ...prev,
        spaces: prev.spaces.map((space) =>
          space.id === id ? { ...space, name: trimmed } : space,
        ),
      }));
    };

    const deleteSpace: WorkspaceActions["deleteSpace"] = (id) => {
      setState((prev) => {
        if (prev.spaces.length <= 1) {
          return prev;
        }
        const target = prev.spaces.find((space) => space.id === id);
        if (!target) {
          return prev;
        }
        const remainingSpaces = prev.spaces.filter((space) => space.id !== id);

        // Drop any screens that lived only in this space (i.e. not referenced
        // by any other space after deletion).
        const screenIdsStillReferenced = new Set<ScreenId>();
        remainingSpaces.forEach((space) => {
          space.screenIds.forEach((sid) => screenIdsStillReferenced.add(sid));
        });
        const screens = { ...prev.screens };
        target.screenIds.forEach((sid) => {
          if (!screenIdsStillReferenced.has(sid)) {
            delete screens[sid];
            deleteScreenScene(sid);
            deleteThumbnail(sid);
          }
        });

        const activeSpaceId =
          prev.activeSpaceId === id
            ? remainingSpaces[0].id
            : prev.activeSpaceId;
        const activeSpace =
          remainingSpaces.find((s) => s.id === activeSpaceId) ??
          remainingSpaces[0];
        const activeScreenId =
          prev.activeScreenId && screens[prev.activeScreenId]
            ? prev.activeScreenId
            : activeSpace.screenIds[0] ?? null;

        return {
          ...prev,
          spaces: remainingSpaces,
          screens,
          activeSpaceId,
          activeScreenId,
        };
      });
    };

    const switchSpace: WorkspaceActions["switchSpace"] = (id) => {
      setState((prev) => {
        if (prev.activeSpaceId === id) {
          return prev;
        }
        const space = prev.spaces.find((s) => s.id === id);
        if (!space) {
          return prev;
        }
        return {
          ...prev,
          activeSpaceId: id,
          activeScreenId: space.screenIds[0] ?? null,
        };
      });
    };

    const createScreen: WorkspaceActions["createScreen"] = (spaceId, name) => {
      const screenId = createId();
      const now = Date.now();
      setState((prev) => {
        const targetSpaceId = spaceId ?? prev.activeSpaceId;
        const targetSpace = prev.spaces.find((s) => s.id === targetSpaceId);
        if (!targetSpace) {
          return prev;
        }
        const screen: Screen = {
          id: screenId,
          name: name?.trim() || `Screen ${targetSpace.screenIds.length + 1}`,
          createdAt: now,
          updatedAt: now,
        };
        return {
          ...prev,
          spaces: prev.spaces.map((space) =>
            space.id === targetSpaceId
              ? { ...space, screenIds: [...space.screenIds, screenId] }
              : space,
          ),
          screens: { ...prev.screens, [screenId]: screen },
        };
      });
      return screenId;
    };

    const renameScreen: WorkspaceActions["renameScreen"] = (id, name) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }
      setState((prev) => {
        const screen = prev.screens[id];
        if (!screen) {
          return prev;
        }
        return {
          ...prev,
          screens: {
            ...prev.screens,
            [id]: { ...screen, name: trimmed, updatedAt: Date.now() },
          },
        };
      });
    };

    const deleteScreen: WorkspaceActions["deleteScreen"] = (id) => {
      setState((prev) => {
        if (!prev.screens[id]) {
          return prev;
        }
        // Determine if any space would end up empty after deletion. If so,
        // refuse — every space must keep at least one screen.
        const wouldEmpty = prev.spaces.some(
          (space) =>
            space.screenIds.includes(id) && space.screenIds.length === 1,
        );
        if (wouldEmpty) {
          return prev;
        }

        const spaces = prev.spaces.map((space) => ({
          ...space,
          screenIds: space.screenIds.filter((sid) => sid !== id),
        }));
        const screens = { ...prev.screens };
        delete screens[id];
        deleteScreenScene(id);
        deleteThumbnail(id);

        const activeSpace = spaces.find((s) => s.id === prev.activeSpaceId);
        const activeScreenId =
          prev.activeScreenId === id
            ? activeSpace?.screenIds[0] ?? null
            : prev.activeScreenId;

        return { ...prev, spaces, screens, activeScreenId };
      });
    };

    const copyScreenToSpace: WorkspaceActions["copyScreenToSpace"] = (
      screenId,
      targetSpaceId,
    ) => {
      const newScreenId = createId();
      setState((prev) => {
        const source = prev.screens[screenId];
        const targetSpace = prev.spaces.find((s) => s.id === targetSpaceId);
        if (!source || !targetSpace) {
          return prev;
        }
        const now = Date.now();
        const copy: Screen = {
          id: newScreenId,
          name: `${source.name} (copy)`,
          createdAt: now,
          updatedAt: now,
        };
        // Duplicate the scene blob in localStorage so the copy is independent.
        const sourceScene = loadScreenScene(screenId);
        if (sourceScene) {
          saveScreenSceneToStorage(newScreenId, sourceScene);
        }
        copyThumbnail(screenId, newScreenId);
        return {
          ...prev,
          spaces: prev.spaces.map((space) =>
            space.id === targetSpaceId
              ? { ...space, screenIds: [...space.screenIds, newScreenId] }
              : space,
          ),
          screens: { ...prev.screens, [newScreenId]: copy },
        };
      });
      return newScreenId;
    };

    const saveScreenScene: WorkspaceActions["saveScreenScene"] = (
      id,
      scene,
    ) => {
      saveScreenSceneToStorage(id, scene);
    };

    const openScreen: WorkspaceActions["openScreen"] = (id) => {
      setState((prev) => {
        if (!prev.screens[id]) {
          return prev;
        }
        const owningSpace = prev.spaces.find((space) =>
          space.screenIds.includes(id),
        );
        return {
          ...prev,
          activeScreenId: id,
          activeSpaceId: owningSpace?.id ?? prev.activeSpaceId,
          view: "canvas",
        };
      });
    };

    const openDashboard: WorkspaceActions["openDashboard"] = () => {
      setState((prev) => ({ ...prev, view: "dashboard" }));
    };

    return {
      createSpace,
      renameSpace,
      deleteSpace,
      switchSpace,
      createScreen,
      renameScreen,
      deleteScreen,
      copyScreenToSpace,
      saveScreenScene,
      openScreen,
      openDashboard,
    };
  }, []);

  return { state, actions };
};
