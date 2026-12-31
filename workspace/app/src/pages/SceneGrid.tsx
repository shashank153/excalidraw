import clsx from "clsx";
import { lazy, Suspense, useState } from "react";

import {
  DotsHorizontalIcon,
  DuplicateIcon,
  ExportIcon,
  LinkIcon,
  LockedIcon,
  pencilIcon,
  PinIcon,
  presentationIcon,
  share,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";

import {
  duplicateScene,
  moveScene,
  pinScene,
  quickExport,
  renameScene,
  trashScene,
} from "../actions";
import { Link, navigate } from "../router";
import { timeAgo, useMenu } from "../ui";

import { SCENE_DRAG } from "./Sidebar";

import type { ReactNode } from "react";
import type { SceneCard, Workspace } from "../api";
import type { MenuEntry } from "../ui";

const ShareDialog = lazy(() => import("../editor/ShareDialog"));

export const Thumbnail = ({
  scene,
}: {
  scene: Pick<SceneCard, "id" | "thumbnail_at">;
}) =>
  scene.thumbnail_at ? (
    <img
      src={`/api/scenes/${scene.id}/thumbnail?v=${scene.thumbnail_at}`}
      alt=""
      loading="lazy"
      draggable={false}
    />
  ) : (
    <span className="thumbnail-empty">No preview yet</span>
  );

export const SceneGrid = ({
  workspace,
  scenes,
  onChanged,
  showCollection,
  before,
}: {
  workspace: Workspace;
  scenes: SceneCard[];
  onChanged: () => void;
  showCollection?: boolean;
  before?: ReactNode;
}) => {
  const { open, menu } = useMenu();
  const [sharing, setSharing] = useState<SceneCard | null>(null);
  const canEdit = workspace.role !== "viewer";

  const entries = (scene: SceneCard): MenuEntry[] => [
    canEdit && {
      label: "Rename",
      icon: pencilIcon,
      onSelect: async () => (await renameScene(scene)) && onChanged(),
    },
    canEdit && {
      label: "Share",
      icon: share,
      onSelect: () => setSharing(scene),
    },
    {
      label: "Start presentation",
      icon: presentationIcon,
      onSelect: () => navigate(`/present/${scene.id}`),
    },
    {
      label: scene.pinned ? "Unpin" : "Pin",
      icon: PinIcon,
      onSelect: async () => {
        await pinScene(scene);
        onChanged();
      },
    },
    canEdit && {
      label: "Duplicate",
      icon: DuplicateIcon,
      onSelect: async () => {
        await duplicateScene(scene.id);
        onChanged();
      },
    },
    "separator",
    ...(["png", "svg", "excalidraw"] as const).map((type) => ({
      label: `Export as ${type === "excalidraw" ? "file" : type.toUpperCase()}`,
      icon: ExportIcon,
      onSelect: () => void quickExport(scene.id, type),
    })),
    ...(canEdit
      ? ([
          "separator",
          ...workspace.collections
            .filter((item) => item.id !== scene.collection_id)
            .slice(0, 8)
            .map((item) => ({
              label: `Move to ${item.name}`,
              onSelect: async () => {
                await moveScene(scene.id, item);
                onChanged();
              },
            })),
          "separator",
          {
            label: "Delete",
            icon: TrashIcon,
            danger: true,
            onSelect: async () => (await trashScene(scene)) && onChanged(),
          },
        ] as MenuEntry[])
      : []),
  ];

  return (
    <div className="grid">
      {before}
      {scenes.map((scene) => (
        <article
          key={scene.id}
          className="card"
          draggable={canEdit}
          onDragStart={(event) => {
            event.dataTransfer.setData(SCENE_DRAG, scene.id);
            event.dataTransfer.effectAllowed = "move";
          }}
          onContextMenu={(event) => open(event, entries(scene))}
        >
          <Link to={`/s/${scene.id}`} className="card__image" draggable={false}>
            <Thumbnail scene={scene} />
            <time title={new Date(scene.updated_at).toLocaleString()}>
              {timeAgo(scene.updated_at)}
            </time>
          </Link>
          <button
            type="button"
            className="card__menu"
            aria-label={`Options for ${scene.name}`}
            onClick={(event) => open(event, entries(scene))}
          >
            {DotsHorizontalIcon}
          </button>
          <footer>
            <div>
              <Link to={`/s/${scene.id}`} draggable={false}>
                {scene.name}
              </Link>
              <small>
                by {scene.author}
                {showCollection &&
                  ` · ${scene.collection_icon} ${scene.collection_name}`}
              </small>
            </div>
            <span className="card__marks">
              {!!scene.pinned && <i title="Pinned">{PinIcon}</i>}
              {!!scene.private && (
                <i title="Only you can see it">{LockedIcon}</i>
              )}
              {!!scene.shared && <i title="Shared with a link">{LinkIcon}</i>}
            </span>
          </footer>
        </article>
      ))}
      {menu}
      {sharing && (
        <Suspense>
          <ShareDialog
            sceneId={sharing.id}
            onClose={() => {
              setSharing(null);
              onChanged();
            }}
          />
        </Suspense>
      )}
    </div>
  );
};

export const ActionCard = ({
  icon,
  label,
  onClick,
  primary,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  primary?: boolean;
}) => (
  <button
    type="button"
    className={clsx("card card--action", primary && "is-primary")}
    onClick={onClick}
  >
    <span>{icon}</span>
    {label}
  </button>
);
