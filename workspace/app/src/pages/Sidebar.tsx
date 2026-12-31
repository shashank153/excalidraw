import clsx from "clsx";
import { useState } from "react";

import {
  DotsHorizontalIcon,
  LockedIcon,
  PlusIcon,
  searchIcon,
  settingsIcon,
  TrashIcon,
  usersIcon,
  gridIcon,
} from "@excalidraw/excalidraw/components/icons";

import { createWorkspace, moveScene } from "../actions";
import { del, get, patch, post } from "../api";
import { Link, navigate } from "../router";
import { useSession } from "../session";
import {
  attempt,
  Avatar,
  Button,
  confirm,
  EmojiPicker,
  Field,
  IconButton,
  Modal,
  timeAgo,
  useMenu,
} from "../ui";

import type { Collection, Notification, Workspace } from "../api";

export const SCENE_DRAG = "application/x-workspace-scene";

const CollectionModal = ({
  collection,
  onSave,
  onClose,
}: {
  collection?: Collection;
  onSave: (value: { name: string; icon: string }) => Promise<unknown>;
  onClose: () => void;
}) => {
  const [name, setName] = useState(collection?.name ?? "");
  const [icon, setIcon] = useState(collection?.icon ?? "");
  return (
    <Modal
      title={collection ? "Edit collection" : "New collection"}
      onClose={onClose}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (await attempt(() => onSave({ name, icon }))) {
            onClose();
          }
        }}
      >
        <Field label="Name">
          <input
            autoFocus
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label={`Icon ${icon}`}>
          <EmojiPicker
            onPick={(emoji) => setIcon(emoji === icon ? "" : emoji)}
          />
        </Field>
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            {collection ? "Save" : "Create"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
};

export const NotificationBell = () => {
  const { me, reload } = useSession();
  const [items, setItems] = useState<Notification[] | null>(null);
  const open = async () => {
    const loaded = await attempt(() =>
      get<Notification[]>("/api/notifications"),
    );
    if (loaded) {
      setItems(loaded);
      await post("/api/notifications/read").catch(() => {});
      await reload();
    }
  };
  return (
    <>
      <IconButton
        label={me.unread ? `${me.unread} new notifications` : "Notifications"}
        className="bell"
        onClick={open}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path
            strokeWidth="1.700"
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2ZM10 21h4"
          />
        </svg>
        {me.unread > 0 && <b>{Math.min(me.unread, 99)}</b>}
      </IconButton>
      {items && (
        <Modal title="Notifications" onClose={() => setItems(null)}>
          <ul className="notifications">
            {items.map((item) => (
              <li key={item.id} className={clsx(!item.read_at && "is-new")}>
                <Link
                  to={`/s/${item.scene_id}?thread=${item.thread_id}`}
                  onClick={() => setItems(null)}
                >
                  <span>
                    <b>{item.actor_name}</b>{" "}
                    {item.kind === "mention" ? "mentioned you" : "commented"} in{" "}
                    <b>{item.scene_name}</b>
                  </span>
                  <q>{item.excerpt}</q>
                  <small>{timeAgo(item.created_at)}</small>
                </Link>
              </li>
            ))}
          </ul>
          {!items.length && (
            <p className="muted">
              You'll hear about mentions and replies to your comments here.
            </p>
          )}
        </Modal>
      )}
    </>
  );
};

export const Sidebar = ({
  workspace,
  active,
  onSearch,
  onNavigate,
}: {
  workspace: Workspace;
  active: string;
  onSearch: () => void;
  onNavigate: () => void;
}) => {
  const { me } = useSession();
  const { open, menu } = useMenu();
  const [editing, setEditing] = useState<Collection | "new" | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const base = `/w/${workspace.id}`;
  const canEdit = workspace.role !== "viewer";

  const item = (
    to: string,
    key: string,
    icon: React.ReactNode,
    label: string,
  ) => (
    <Link
      to={to}
      className={clsx("side-item", active === key && "is-active")}
      aria-current={active === key ? "page" : undefined}
    >
      <span className="side-item__icon">{icon}</span>
      <span>{label}</span>
    </Link>
  );

  const remove = async (collection: Collection) => {
    const sure = await confirm({
      title: `Delete "${collection.name}"?`,
      text: collection.scenes
        ? `Its scenes (${collection.scenes}) go to the trash, where you can restore them for 30 days.`
        : "The collection is empty.",
      confirm: "Delete",
      danger: true,
    });
    if (
      sure &&
      (await attempt(() => del(`/api/collections/${collection.id}`)))
    ) {
      navigate(base);
    }
  };

  return (
    <nav
      className="sidebar"
      onClick={(event) =>
        (event.target as HTMLElement).closest("a") && onNavigate()
      }
    >
      <button
        type="button"
        className="workspace-switch"
        onClick={(event) =>
          open(event, [
            ...me.workspaces.map((other) => ({
              label: other.name,
              checked: other.id === workspace.id,
              onSelect: () => navigate(`/w/${other.id}`),
            })),
            "separator",
            {
              label: "Create a workspace",
              icon: PlusIcon,
              onSelect: async () => {
                if (await createWorkspace()) {
                  window.location.reload();
                }
              },
            },
          ])
        }
      >
        <span className="workspace-switch__letter">
          {workspace.name[0]?.toUpperCase()}
        </span>
        <b>{workspace.name}</b>
        <span aria-hidden="true">⌄</span>
      </button>

      <button type="button" className="side-item" onClick={onSearch}>
        <span className="side-item__icon">{searchIcon}</span>
        <span>Quick search</span>
        <kbd>⌘P</kbd>
      </button>
      {item(base, "dashboard", gridIcon, "Dashboard")}
      {item(
        `${base}/settings/general`,
        "settings",
        settingsIcon,
        "Workspace settings",
      )}
      {item(`${base}/settings/team`, "team", usersIcon, "Team members")}
      {item(`${base}/trash`, "trash", TrashIcon, "Trash")}

      <div className="sidebar__heading">
        Collections
        {canEdit && (
          <IconButton label="New collection" onClick={() => setEditing("new")}>
            {PlusIcon}
          </IconButton>
        )}
      </div>
      <div className="sidebar__collections">
        {workspace.collections.map((collection) => (
          <div
            key={collection.id}
            className={clsx(
              "side-row",
              dropTarget === collection.id && "is-drop-target",
            )}
            onDragOver={(event) => {
              if (canEdit && event.dataTransfer.types.includes(SCENE_DRAG)) {
                event.preventDefault();
                setDropTarget(collection.id);
              }
            }}
            onDragLeave={() => setDropTarget(null)}
            onDrop={(event) => {
              event.preventDefault();
              setDropTarget(null);
              const sceneId = event.dataTransfer.getData(SCENE_DRAG);
              if (sceneId) {
                void moveScene(sceneId, collection);
              }
            }}
          >
            {item(
              `${base}/c/${collection.id}`,
              collection.id,
              collection.private ? LockedIcon : collection.icon || "◦",
              collection.name,
            )}
            {canEdit && !collection.private && (
              <IconButton
                label={`Options for ${collection.name}`}
                onClick={(event) =>
                  open(event, [
                    {
                      label: "Edit name and icon",
                      onSelect: () => setEditing(collection),
                    },
                    {
                      label: "Delete",
                      icon: TrashIcon,
                      danger: true,
                      onSelect: () => remove(collection),
                    },
                  ])
                }
              >
                {DotsHorizontalIcon}
              </IconButton>
            )}
          </div>
        ))}
      </div>

      <div className="sidebar__user">
        <button
          type="button"
          onClick={(event) =>
            open(event, [
              {
                label: "Profile",
                onSelect: () => navigate(`${base}/settings/profile`),
              },
              {
                label: "Preferences",
                onSelect: () => navigate(`${base}/settings/preferences`),
              },
              "separator",
              {
                label: "Sign out",
                onSelect: async () => {
                  await attempt(() => post("/api/auth/logout"));
                  window.location.href = "/login";
                },
              },
            ])
          }
        >
          <Avatar person={me.user} />
          <span>{me.user.name}</span>
        </button>
        <NotificationBell />
      </div>

      {menu}
      {editing && (
        <CollectionModal
          collection={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSave={async (value) => {
            if (editing !== "new") {
              return patch(`/api/collections/${editing.id}`, value);
            }
            const { id } = await post<{ id: string }>(
              `/api/workspaces/${workspace.id}/collections`,
              value,
            );
            navigate(`${base}/c/${id}`);
            return true;
          }}
        />
      )}
    </nav>
  );
};
