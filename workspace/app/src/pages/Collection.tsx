import { useEffect, useState } from "react";

import {
  LoadIcon,
  LockedIcon,
  PlusIcon,
} from "@excalidraw/excalidraw/components/icons";

import { createScene, importScenes, pickFiles, SCENE_FILES } from "../actions";
import { patch, useData } from "../api";
import { useSession } from "../session";
import { attempt, Button, Empty, Spinner, useMenu } from "../ui";

import { ActionCard, SceneGrid } from "./SceneGrid";

import type {
  Collection as CollectionType,
  SceneCard,
  SortOrder,
  Workspace,
} from "../api";

export const SORT_LABELS: Record<SortOrder, string> = {
  modified: "Last modified",
  created: "Last created",
  name: "Name",
};

export const useSort = () => {
  const { me } = useSession();
  const [sort, setSort] = useState<SortOrder>(
    me.user.preferences.sort ?? "modified",
  );
  return {
    sort,
    setSort: (next: SortOrder) => {
      setSort(next);
      void attempt(() => patch("/api/me", { preferences: { sort: next } }));
    },
  };
};

export const Collection = ({
  workspace,
  collection,
  revision,
}: {
  workspace: Workspace;
  collection: CollectionType;
  revision: number;
}) => {
  const { sort, setSort } = useSort();
  const { open, menu } = useMenu();
  const [progress, setProgress] = useState("");
  const { data: scenes, reload } = useData<SceneCard[]>(
    `/api/workspaces/${workspace.id}/scenes?collection=${collection.id}&sort=${sort}`,
  );
  useEffect(() => {
    if (revision) {
      void reload();
    }
  }, [revision, reload]);

  const canEdit = workspace.role !== "viewer";
  const runImport = async (files: File[]) => {
    if (files.length) {
      await attempt(() =>
        importScenes(
          workspace.id,
          workspace.collections,
          collection.id,
          files,
          (done, total) => setProgress(`Importing ${done + 1} of ${total}…`),
        ),
      );
      setProgress("");
      await reload();
    }
  };

  return (
    <div
      className="page__content"
      onDragOver={(event) =>
        canEdit &&
        event.dataTransfer.types.includes("Files") &&
        event.preventDefault()
      }
      onDrop={(event) => {
        if (canEdit && event.dataTransfer.files.length) {
          event.preventDefault();
          void runImport([...event.dataTransfer.files]);
        }
      }}
    >
      <header className="page__header">
        <h1>
          <span>{collection.private ? LockedIcon : collection.icon}</span>
          {collection.name}
        </h1>
        <Button
          onClick={(event) =>
            open(
              event,
              (Object.keys(SORT_LABELS) as SortOrder[]).map((key) => ({
                label: SORT_LABELS[key],
                checked: key === sort,
                onSelect: () => setSort(key),
              })),
            )
          }
        >
          {SORT_LABELS[sort]} ↑↓
        </Button>
      </header>
      {!!collection.private && (
        <p className="page__intro">
          This is your private collection. No other team members can see it.
          Drag a scene to a different collection to make it visible to them.
        </p>
      )}
      {scenes ? (
        <SceneGrid
          workspace={workspace}
          scenes={scenes}
          onChanged={reload}
          before={
            canEdit && (
              <div className="card-stack">
                <ActionCard
                  icon={LoadIcon}
                  label={progress || "Import scenes"}
                  onClick={async () => runImport(await pickFiles(SCENE_FILES))}
                />
                <ActionCard
                  primary
                  icon={PlusIcon}
                  label="Create scene"
                  onClick={() => createScene(workspace.id, collection.id)}
                />
              </div>
            )
          }
        />
      ) : (
        <Spinner />
      )}
      {scenes?.length === 0 && !canEdit && <Empty title="No scenes yet" />}
      {menu}
    </div>
  );
};
