import React, { useEffect, useMemo, useRef, useState } from "react";

import "./Dashboard.scss";
import { loadScreenScene } from "./sceneStorage";
import { generateScreenThumbnail, loadThumbnail } from "./thumbnailStorage";

import type { Screen, Space, WorkspaceState } from "./types";
import type { WorkspaceActions } from "./useWorkspace";

type EditingTarget =
  | { type: "space"; id: string }
  | { type: "screen"; id: string }
  | null;

const InlineRename: React.FC<{
  initialValue: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  className?: string;
}> = ({ initialValue, onCommit, onCancel, className }) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      defaultValue={initialValue}
      className={className}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit(event.currentTarget.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      onBlur={(event) => onCommit(event.currentTarget.value)}
      onClick={(event) => event.stopPropagation()}
    />
  );
};

const SpaceRow: React.FC<{
  space: Space;
  isActive: boolean;
  isEditing: boolean;
  canDelete: boolean;
  onSelect: () => void;
  onStartEdit: () => void;
  onCommit: (name: string) => void;
  onCancel: () => void;
  onDelete: () => void;
}> = ({
  space,
  isActive,
  isEditing,
  canDelete,
  onSelect,
  onStartEdit,
  onCommit,
  onCancel,
  onDelete,
}) => {
  return (
    <div
      className={`dashboard__space${
        isActive ? " dashboard__space--active" : ""
      }`}
      onClick={onSelect}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onStartEdit();
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      {isEditing ? (
        <InlineRename
          initialValue={space.name}
          onCommit={onCommit}
          onCancel={onCancel}
          className="dashboard__space-input"
        />
      ) : (
        <>
          <span className="dashboard__space-name">{space.name}</span>
          <div className="dashboard__space-actions">
            <button
              type="button"
              className="dashboard__icon-button"
              title="Rename"
              onClick={(event) => {
                event.stopPropagation();
                onStartEdit();
              }}
            >
              ✎
            </button>
            <button
              type="button"
              className="dashboard__icon-button dashboard__icon-button--danger"
              title={canDelete ? "Delete space" : "Can't delete the only space"}
              disabled={!canDelete}
              onClick={(event) => {
                event.stopPropagation();
                if (canDelete) {
                  onDelete();
                }
              }}
            >
              ✕
            </button>
          </div>
        </>
      )}
    </div>
  );
};

const ScreenTile: React.FC<{
  screen: Screen;
  isEditing: boolean;
  canDelete: boolean;
  otherSpaces: Space[];
  onOpen: () => void;
  onStartEdit: () => void;
  onCommit: (name: string) => void;
  onCancel: () => void;
  onDelete: () => void;
  onCopyTo: (targetSpaceId: string) => void;
}> = ({
  screen,
  isEditing,
  canDelete,
  otherSpaces,
  onOpen,
  onStartEdit,
  onCommit,
  onCancel,
  onDelete,
  onCopyTo,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const onDocClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
        setCopyMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [menuOpen]);

  // Recompute when the screen metadata changes (e.g. updatedAt bump on rename).
  // localStorage reads are cheap; we use useMemo just to avoid recomputing on
  // every render of the parent grid.
  const elementsCount = useMemo(
    () => loadScreenScene(screen.id)?.elements.length ?? 0,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [screen.id, screen.updatedAt],
  );
  const updatedLabel = useMemo(
    () => new Date(screen.updatedAt).toLocaleString(),
    [screen.updatedAt],
  );

  const [thumbnail, setThumbnail] = useState<string | null>(() =>
    loadThumbnail(screen.id),
  );

  // If we don't have a cached thumbnail yet but the screen has content,
  // lazily generate one. The active screen's thumbnail is also refreshed by
  // App when entering the dashboard, so this mostly handles the rest of the
  // tiles on first dashboard view.
  useEffect(() => {
    if (thumbnail || elementsCount === 0) {
      return;
    }
    let cancelled = false;
    generateScreenThumbnail(screen.id).then((url) => {
      if (!cancelled && url) {
        setThumbnail(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [screen.id, elementsCount, thumbnail]);

  // When the active screen's thumbnail is regenerated by App on dashboard
  // entry, re-read it so the tile updates without a full reload.
  useEffect(() => {
    setThumbnail(loadThumbnail(screen.id));
  }, [screen.id, screen.updatedAt]);

  return (
    <div
      className="dashboard__tile"
      onClick={() => {
        if (!isEditing) {
          onOpen();
        }
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onStartEdit();
      }}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="dashboard__tile-preview">
        {thumbnail ? (
          <img
            src={thumbnail}
            alt={screen.name}
            className="dashboard__tile-thumb"
            draggable={false}
          />
        ) : (
          <div className="dashboard__tile-placeholder">
            <svg
              viewBox="0 0 64 48"
              className="dashboard__tile-placeholder-icon"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="58" height="42" rx="3" />
              <circle cx="16" cy="18" r="4" />
              <path d="M3 38 L20 26 L34 36 L48 22 L61 32" />
            </svg>
            <span className="dashboard__tile-placeholder-label">
              {elementsCount === 0
                ? "Empty canvas"
                : `${elementsCount} element${elementsCount === 1 ? "" : "s"}`}
            </span>
          </div>
        )}
      </div>
      <div className="dashboard__tile-footer">
        {isEditing ? (
          <InlineRename
            initialValue={screen.name}
            onCommit={onCommit}
            onCancel={onCancel}
            className="dashboard__tile-input"
          />
        ) : (
          <>
            <div className="dashboard__tile-meta">
              <span className="dashboard__tile-name">{screen.name}</span>
              <span className="dashboard__tile-updated">
                Updated {updatedLabel}
              </span>
            </div>
            <div className="dashboard__tile-menu" ref={menuRef}>
              <button
                type="button"
                className="dashboard__icon-button"
                title="More actions"
                onClick={(event) => {
                  event.stopPropagation();
                  setMenuOpen((open) => !open);
                  setCopyMenuOpen(false);
                }}
              >
                ⋯
              </button>
              {menuOpen && (
                <div className="dashboard__menu">
                  <button
                    type="button"
                    className="dashboard__menu-item"
                    onClick={(event) => {
                      event.stopPropagation();
                      setMenuOpen(false);
                      onStartEdit();
                    }}
                  >
                    Rename
                  </button>
                  {otherSpaces.length > 0 && (
                    <div className="dashboard__menu-sub">
                      <button
                        type="button"
                        className="dashboard__menu-item"
                        onClick={(event) => {
                          event.stopPropagation();
                          setCopyMenuOpen((open) => !open);
                        }}
                      >
                        Copy to space ▸
                      </button>
                      {copyMenuOpen && (
                        <div className="dashboard__submenu">
                          {otherSpaces.map((space) => (
                            <button
                              type="button"
                              key={space.id}
                              className="dashboard__menu-item"
                              onClick={(event) => {
                                event.stopPropagation();
                                setMenuOpen(false);
                                setCopyMenuOpen(false);
                                onCopyTo(space.id);
                              }}
                            >
                              {space.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    className="dashboard__menu-item dashboard__menu-item--danger"
                    disabled={!canDelete}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (canDelete) {
                        setMenuOpen(false);
                        onDelete();
                      }
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export const Dashboard: React.FC<{
  state: WorkspaceState;
  actions: WorkspaceActions;
}> = ({ state, actions }) => {
  const [editing, setEditing] = useState<EditingTarget>(null);

  const activeSpace = useMemo(
    () =>
      state.spaces.find((space) => space.id === state.activeSpaceId) ??
      state.spaces[0],
    [state.spaces, state.activeSpaceId],
  );

  if (!activeSpace) {
    return null;
  }

  const screensInSpace = activeSpace.screenIds
    .map((id) => state.screens[id])
    .filter((screen): screen is Screen => Boolean(screen));

  const otherSpaces = state.spaces.filter(
    (space) => space.id !== activeSpace.id,
  );

  return (
    <div className="dashboard" role="dialog" aria-label="Workspace dashboard">
      <aside className="dashboard__sidebar">
        <div className="dashboard__sidebar-header">Spaces</div>
        <div className="dashboard__space-list">
          {state.spaces.map((space) => (
            <SpaceRow
              key={space.id}
              space={space}
              isActive={space.id === activeSpace.id}
              isEditing={editing?.type === "space" && editing.id === space.id}
              canDelete={state.spaces.length > 1}
              onSelect={() => actions.switchSpace(space.id)}
              onStartEdit={() => setEditing({ type: "space", id: space.id })}
              onCommit={(name) => {
                actions.renameSpace(space.id, name);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
              onDelete={() => actions.deleteSpace(space.id)}
            />
          ))}
        </div>
        <button
          type="button"
          className="dashboard__new-space"
          onClick={() => actions.createSpace()}
        >
          + New space
        </button>
      </aside>

      <main className="dashboard__main">
        <header className="dashboard__main-header">
          <h2 className="dashboard__title">{activeSpace.name}</h2>
          <span className="dashboard__count">
            {screensInSpace.length} screen
            {screensInSpace.length === 1 ? "" : "s"}
          </span>
        </header>

        <div className="dashboard__grid">
          <button
            type="button"
            className="dashboard__tile dashboard__tile--new"
            onClick={() => {
              const id = actions.createScreen(activeSpace.id);
              actions.openScreen(id);
            }}
          >
            <span className="dashboard__tile-new-icon">+</span>
            <span>New screen</span>
          </button>
          {screensInSpace.map((screen) => (
            <ScreenTile
              key={screen.id}
              screen={screen}
              isEditing={editing?.type === "screen" && editing.id === screen.id}
              canDelete={screensInSpace.length > 1}
              otherSpaces={otherSpaces}
              onOpen={() => actions.openScreen(screen.id)}
              onStartEdit={() => setEditing({ type: "screen", id: screen.id })}
              onCommit={(name) => {
                actions.renameScreen(screen.id, name);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
              onDelete={() => actions.deleteScreen(screen.id)}
              onCopyTo={(targetSpaceId) =>
                actions.copyScreenToSpace(screen.id, targetSpaceId)
              }
            />
          ))}
        </div>
      </main>
    </div>
  );
};
