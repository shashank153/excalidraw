import clsx from "clsx";
import { useEffect } from "react";

import { LockedIcon, PlusIcon } from "@excalidraw/excalidraw/components/icons";

import { createScene } from "../actions";
import { useData } from "../api";
import { SORT_LABELS, useSort } from "../pages/Collection";
import { Thumbnail } from "../pages/SceneGrid";
import { Link } from "../router";
import { IconButton, timeAgo, useMenu } from "../ui";

import type { SceneCard, SortOrder, Workspace } from "../api";

/** the other scenes of the collection, next to the canvas */
export const ScenesPanel = ({
  workspace,
  collectionId,
  sceneId,
  revision,
}: {
  workspace: Workspace;
  collectionId: string;
  sceneId: string;
  revision: number;
}) => {
  const collection = workspace.collections.find(
    (item) => item.id === collectionId,
  );
  const { sort, setSort } = useSort();
  const { open, menu } = useMenu();
  const { data: scenes, reload } = useData<SceneCard[]>(
    `/api/workspaces/${workspace.id}/scenes?collection=${collectionId}&sort=${sort}`,
  );
  useEffect(() => {
    if (revision) {
      void reload();
    }
  }, [revision, reload]);

  return (
    <aside className="panel scenes-panel">
      <header>
        <Link
          to={`/w/${workspace.id}/c/${collectionId}`}
          aria-label="Back to the collection"
        >
          ←
        </Link>
        <b>
          {collection?.private ? LockedIcon : collection?.icon}{" "}
          {collection?.name}
        </b>
        <IconButton
          label="Sort"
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
          <span aria-hidden="true">↑↓</span>
        </IconButton>
        {workspace.role !== "viewer" && (
          <IconButton
            label="Create scene"
            onClick={() => createScene(workspace.id, collectionId)}
          >
            {PlusIcon}
          </IconButton>
        )}
      </header>
      <ul>
        {scenes?.map((scene) => (
          <li key={scene.id}>
            <Link
              to={`/s/${scene.id}`}
              className={clsx(scene.id === sceneId && "is-active")}
            >
              <span className="scenes-panel__image">
                <Thumbnail scene={scene} />
              </span>
              <b>{scene.name}</b>
              <small>
                by {scene.author} · {timeAgo(scene.updated_at)}
              </small>
            </Link>
          </li>
        ))}
      </ul>
      {menu}
    </aside>
  );
};
