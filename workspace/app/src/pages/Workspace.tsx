import { useEffect, useRef, useState } from "react";

import { connect, get, post, useData } from "../api";
import { Link, navigate } from "../router";
import { useSession } from "../session";
import { Button, Empty, Modal, Spinner, useEscape } from "../ui";

import { Collection } from "./Collection";
import { Dashboard } from "./Dashboard";
import { SettingsPage } from "./Settings";
import { Sidebar } from "./Sidebar";
import { Trash } from "./Trash";

import type { SceneCard, Workspace } from "../api";

/** reloads whenever someone changes something in the workspace */
export const useWorkspace = (workspaceId: string) => {
  const { reload: reloadMe } = useSession();
  const workspace = useData<Workspace>(`/api/workspaces/${workspaceId}`);
  const [revision, setRevision] = useState(0);
  const { reload } = workspace;

  useEffect(() => {
    const socket = connect({ kind: "dashboard", workspaceId });
    let connected = false;
    const refresh = () => {
      setRevision((prev) => prev + 1);
      void reload();
    };
    socket.on("connect", () => {
      // things may have changed while we were away
      if (connected) {
        refresh();
      }
      connected = true;
    });
    socket.on("workspace:changed", refresh);
    socket.on("notification", () => void reloadMe());
    socket.on("access:lost", () => {
      window.location.href = "/";
    });
    return () => {
      socket.disconnect();
    };
  }, [workspaceId, reload, reloadMe]);

  return { ...workspace, revision };
};

export const QuickSearch = ({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) => {
  const [query, setQuery] = useState("");
  const [scenes, setScenes] = useState<SceneCard[]>([]);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const found = await get<SceneCard[]>(
        `/api/workspaces/${workspaceId}/scenes?q=${encodeURIComponent(query)}`,
      ).catch(() => []);
      if (current) {
        setScenes(found.slice(0, 30));
        setSelected(0);
      }
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [workspaceId, query]);

  const open = (scene: SceneCard) => {
    onClose();
    navigate(`/s/${scene.id}`);
  };

  return (
    <Modal title="Search scenes" onClose={onClose}>
      <div className="search">
        <input
          autoFocus
          type="search"
          placeholder="Name, or text inside a scene"
          aria-label="Search scenes"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            if (step && scenes.length) {
              event.preventDefault();
              setSelected((selected + step + scenes.length) % scenes.length);
            } else if (event.key === "Enter" && scenes[selected]) {
              open(scenes[selected]);
            }
          }}
        />
        <ul>
          {scenes.map((scene, i) => (
            <li key={scene.id}>
              <button
                type="button"
                className={i === selected ? "is-active" : ""}
                onMouseEnter={() => setSelected(i)}
                onClick={() => open(scene)}
              >
                <b>{scene.name}</b>
                <small>
                  {scene.collection_icon} {scene.collection_name}
                </small>
              </button>
            </li>
          ))}
        </ul>
        {!scenes.length && <p className="muted">Nothing found</p>}
      </div>
    </Modal>
  );
};

const SettingsLayer = ({
  children,
  onClose,
}: {
  children: React.ReactNode;
  onClose: () => void;
}) => {
  useEscape(onClose);
  return <>{children}</>;
};

export const WorkspacePage = ({
  workspaceId,
  view,
  id,
}: {
  workspaceId: string;
  view: string;
  id?: string;
}) => {
  const { me } = useSession();
  const {
    data: workspace,
    error,
    reload,
    revision,
  } = useWorkspace(workspaceId);
  const [searching, setSearching] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const startsPrivate = useRef(me.user.preferences.home === "private");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
        event.preventDefault();
        setSearching(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const own = workspace?.collections.find((item) => item.private)?.id;
  useEffect(() => {
    if (startsPrivate.current && view === "dashboard" && own) {
      startsPrivate.current = false;
      navigate(`/w/${workspaceId}/c/${own}`, { replace: true });
    }
  }, [view, own, workspaceId]);

  if (!workspace) {
    return error ? (
      <Empty title="You can't open this workspace">
        <p>It may have been deleted, or you're no longer a member.</p>
        {me.workspaces
          .filter((item) => item.id !== workspaceId)
          .map((item) => (
            <Link key={item.id} to={`/w/${item.id}`}>
              Go to {item.name}
            </Link>
          ))}
        <Button
          onClick={async () => {
            await post("/api/auth/logout");
            window.location.href = "/login";
          }}
        >
          Sign out
        </Button>
      </Empty>
    ) : (
      <Spinner />
    );
  }

  if (view === "settings") {
    return (
      <SettingsLayer onClose={() => navigate(`/w/${workspaceId}`)}>
        <SettingsPage
          workspace={workspace}
          tab={id ?? "general"}
          reload={reload}
          revision={revision}
        />
      </SettingsLayer>
    );
  }

  const collection = workspace.collections.find((item) => item.id === id);
  return (
    <div className={`layout ${menuOpen ? "is-menu-open" : ""}`}>
      <Sidebar
        workspace={workspace}
        active={view === "c" ? id! : view}
        onSearch={() => setSearching(true)}
        onNavigate={() => setMenuOpen(false)}
      />
      <main className="page">
        <button
          type="button"
          className="page__menu"
          aria-label="Menu"
          onClick={() => setMenuOpen(!menuOpen)}
        >
          ☰
        </button>
        {view === "dashboard" ? (
          <Dashboard workspace={workspace} revision={revision} />
        ) : view === "trash" ? (
          <Trash workspace={workspace} revision={revision} />
        ) : collection ? (
          <Collection
            key={collection.id}
            workspace={workspace}
            collection={collection}
            revision={revision}
          />
        ) : (
          <Empty title="This collection doesn't exist">
            <p>Someone may have deleted it.</p>
          </Empty>
        )}
      </main>
      {searching && (
        <QuickSearch
          workspaceId={workspaceId}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  );
};
