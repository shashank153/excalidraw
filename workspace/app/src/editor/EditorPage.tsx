import {
  CaptureUpdateAction,
  DefaultSidebar,
  Excalidraw,
  Footer,
  MainMenu,
  Region,
  Sidebar,
  useHandleLibrary,
  zoomToFitBounds,
} from "@excalidraw/excalidraw";
import {
  messageCircleIcon,
  presentationIcon,
  share as shareIcon,
  sidebarRightIcon,
} from "@excalidraw/excalidraw/components/icons";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { SceneBounds } from "@excalidraw/element";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  SocketId,
  UserToFollow,
} from "@excalidraw/excalidraw/types";

import {
  createScene,
  duplicateScene,
  renameScene,
  trashScene,
} from "../actions";
import { get, patch, put, setShareToken, useData } from "../api";
import { QuickSearch, useWorkspace } from "../pages/Workspace";
import { Link, navigate } from "../router";
import { loadImages } from "../sceneFiles";
import { resolveTheme, useAppTheme } from "../session";
import {
  attempt,
  Button,
  Empty,
  Field,
  IconButton,
  Logo,
  Spinner,
} from "../ui";

import "./editor.scss";

import { AiFeatures } from "./Ai";
import { CallControls, CallMedia, useCall } from "./Call";
import { CommentLayer, CommentList, useComments } from "./Comments";
import { ScenesPanel } from "./ScenesPanel";
import ShareDialog from "./ShareDialog";
import { getSlides } from "./slides";
import { createSlide, SlidesPanel } from "./SlidesPanel";
import { restoreRemote, toCollaborators, useSceneSync } from "./sync";

import type { Me, SceneRole, Workspace } from "../api";
import type { SceneContent } from "../sceneFiles";

type SceneDetails = SceneContent & {
  workspaceId: string | null;
  collectionId: string | null;
  private: boolean;
  calls: boolean;
  role: SceneRole;
  via: "member" | "share";
};

const GUEST_NAME = "guest-name";
const PANEL_OPEN = "scenes-panel";
const SIDEBAR_DOCKED = "sidebar-docked";

const STATUS = {
  connecting: "Connecting…",
  saved: "Saved",
  saving: "Saving…",
  offline: "Offline. Your changes are kept in this tab until you're back.",
};

const libraryAdapter = {
  load: () => get<any>("/api/me/library"),
  save: async (library: { libraryItems: any }) => {
    await put("/api/me/library", library);
  },
};

const Library = ({ api }: { api: ExcalidrawImperativeAPI }) => {
  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter });
  return null;
};

type Team = { workspace: Workspace; revision: number };

/** keeps an eye on the workspace, for people who are in it */
const WithTeam = ({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: (team: Team | null) => React.ReactNode;
}) => {
  const { data, revision } = useWorkspace(workspaceId);
  return children(data && { workspace: data, revision });
};

const Editor = ({
  scene,
  share,
  me,
  guestName,
  team,
}: {
  scene: SceneDetails;
  share: string | null;
  me: Me | null;
  guestName: string;
  team: Team | null;
}) => {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [theme, setTheme] = useState(() =>
    resolveTheme(me?.user.preferences.theme),
  );
  useAppTheme(theme);
  const [showScenes, setShowScenes] = useState(
    () => localStorage.getItem(PANEL_OPEN) === "1",
  );
  const [sharing, setSharing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [following, setFollowing] = useState<UserToFollow | null>(null);

  const { sync, state } = useSceneSync(api, {
    sceneId: scene.id,
    share,
    guestName,
    role: scene.role,
    name: scene.name,
  });
  const socket = sync?.socket;
  const { call, state: callState } = useCall(socket);
  const comments = useComments(scene.id, socket, me, guestName);
  const canEdit = state.role === "edit";
  const isMember = scene.via === "member";
  const ownSocketId = state.people.length ? socket?.id : undefined;
  const members = team?.workspace.members ?? [];

  const initialData = useMemo(async (): Promise<ExcalidrawInitialDataState> => {
    const elements = restoreRemote(scene.elements);
    const files = await loadImages(scene.id, elements, {}, { share });
    return {
      elements,
      appState: {
        ...scene.appState,
        // slides and comments are worked on next to the canvas
        defaultSidebarDockedPreference:
          localStorage.getItem(SIDEBAR_DOCKED) !== "0",
      },
      files: Object.fromEntries(files.map((file) => [file.id, file])),
      scrollToContent: true,
    };
  }, [scene, share]);

  useEffect(() => {
    api?.updateScene({
      collaborators: toCollaborators(
        state.people,
        ownSocketId,
        callState.speaking,
      ),
    });
  }, [api, state.people, ownSocketId, callState.speaking]);

  useEffect(() => {
    document.title = state.name;
    return () => {
      document.title = "Team Canvas";
    };
  }, [state.name]);

  // --- following ---
  const follow = useCallback(
    (target: UserToFollow | null) => {
      setFollowing(target);
      socket?.emit("follow", target?.socketId ?? null);
    },
    [socket],
  );
  useEffect(() => {
    if (!socket || !sync || !api || !following) {
      return;
    }
    const onViewport = (from: string, bounds: SceneBounds) => {
      // two people following each other would push one another around
      if (from === following.socketId && !sync.followers.includes(from)) {
        // unlike `setViewport`, this doesn't end the following
        api.updateScene({
          appState: zoomToFitBounds({
            appState: api.getAppState(),
            bounds,
            fit: "contain",
          }).appState,
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
    };
    socket.on("viewport", onViewport);
    return () => {
      socket.off("viewport", onViewport);
    };
  }, [socket, sync, api, following]);
  useEffect(() => {
    if (
      following &&
      !state.people.some((person) => person.socketId === following.socketId)
    ) {
      follow(null);
    }
  }, [following, state.people, follow]);
  useEffect(() => {
    const target = state.people.find(
      (person) => person.socketId === state.spotlight,
    );
    if (target && target.socketId !== ownSocketId) {
      follow({ socketId: target.socketId as SocketId, username: target.name });
    }
    // only when the spotlight moves, so that one can stop following
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.spotlight]);

  // --- shortcuts ---
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && !event.shiftKey && event.code === "KeyP" && team) {
        event.preventDefault();
        event.stopPropagation();
        setSearching(true);
      } else if (event.altKey && !command && event.code === "KeyA") {
        if (api && canEdit) {
          event.preventDefault();
          event.stopPropagation();
          createSlide(api);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [api, canEdit, team]);

  if (state.lostAccess) {
    return (
      <Empty title="You can't open this scene anymore">
        <p>It was deleted, or its owner stopped sharing it with you.</p>
        {me && (
          <Button onClick={() => navigate("/")}>Go to your workspace</Button>
        )}
      </Empty>
    );
  }

  const openTab = (tab: string) => api?.toggleSidebar({ name: "default", tab });
  const isSpotlight = !!ownSocketId && state.spotlight === ownSocketId;

  return (
    <div className="editor">
      {showScenes && team && scene.collectionId && (
        <ScenesPanel
          workspace={team.workspace}
          revision={team.revision}
          collectionId={scene.collectionId}
          sceneId={scene.id}
        />
      )}
      <div className="editor__canvas">
        <Excalidraw
          onExcalidrawAPI={setApi}
          onMount={({ container: element }) => setContainer(element)}
          initialData={initialData}
          name={state.name}
          theme={theme}
          onThemeChange={(next) => {
            setTheme(resolveTheme(next));
            if (me) {
              void attempt(() =>
                patch("/api/me", { preferences: { theme: next } }),
              );
            }
          }}
          isCollaborating={state.people.length > 1}
          viewModeEnabled={!canEdit}
          aiEnabled={
            !!team && canEdit && team.workspace.settings.aiEnabled !== false
          }
          autoFocus
          handleKeyboardGlobally
          libraryReturnUrl={`${window.location.origin}/s/${scene.id}`}
          onChange={(_, appState, files) => sync?.onChange(appState, files)}
          onPointerUpdate={({ pointer, button, pointersMap }) => {
            if (pointersMap.size < 2) {
              sync?.sendPointer({ pointer, button }, button);
            }
          }}
          onScrollChange={() => sync?.sendViewport()}
          userToFollow={following}
          onUserFollow={({ userToFollow, action }) =>
            follow(action === "FOLLOW" ? userToFollow : null)
          }
          onLinkOpen={(element, event) => {
            const url = new URL(element.link!, window.location.href);
            if (url.origin !== window.location.origin) {
              return;
            }
            event.preventDefault();
            if (url.pathname === window.location.pathname) {
              api?.setViewport({
                target: url.href,
                fit: "scale-down",
                animation: true,
              });
            } else {
              navigate(url.pathname + url.search);
            }
          }}
          viewportStatusFrame={
            following
              ? {
                  border: "var(--color-primary)",
                  label: {
                    label: `Following ${following.username}`,
                    onClose: () => follow(null),
                  },
                }
              : isSpotlight
              ? {
                  border: "var(--color-primary)",
                  label: {
                    label: "Everyone is following you",
                    onClose: () => socket?.emit("spotlight", false),
                  },
                }
              : null
          }
        >
          <Region area="top-left">
            <Region.Item order={-10} collapse="shrink" minWidth={60}>
              <div className="panel scene-title">
                {team && (
                  <IconButton
                    label={showScenes ? "Hide scenes" : "Show scenes"}
                    onClick={() => {
                      localStorage.setItem(PANEL_OPEN, showScenes ? "0" : "1");
                      setShowScenes(!showScenes);
                    }}
                  >
                    {sidebarRightIcon}
                  </IconButton>
                )}
                {team && !showScenes && (
                  <Link
                    to={`/w/${team.workspace.id}/c/${scene.collectionId}`}
                    aria-label="Back to the collection"
                  >
                    ←
                  </Link>
                )}
                <button
                  type="button"
                  className="scene-title__name"
                  disabled={!canEdit || !isMember}
                  title={state.name}
                  onClick={() =>
                    renameScene({ id: scene.id, name: state.name })
                  }
                >
                  {state.name}
                </button>
                <span
                  className={clsx("save-state", `is-${state.status}`)}
                  title={canEdit ? STATUS[state.status] : "View only"}
                  role="status"
                >
                  {canEdit
                    ? state.status === "offline"
                      ? "Offline"
                      : STATUS[state.status]
                    : "View only"}
                </span>
              </div>
            </Region.Item>
          </Region>
          <Region area="top-right">
            <Region.Item order={20} priority={10}>
              <div className="panel top-actions">
                {(isMember || scene.calls) && (
                  <CallControls
                    call={call}
                    state={callState}
                    people={state.people}
                  />
                )}
                {isMember && canEdit && (
                  <Button
                    variant="primary"
                    icon={shareIcon}
                    onClick={() => setSharing(true)}
                  >
                    Share
                  </Button>
                )}
              </div>
            </Region.Item>
          </Region>
          <MainMenu>
            {team && canEdit && (
              <>
                <MainMenu.Item
                  onSelect={() =>
                    createScene(team.workspace.id, scene.collectionId)
                  }
                >
                  New scene
                </MainMenu.Item>
                <MainMenu.Item
                  onSelect={async () => {
                    const copy = await duplicateScene(scene.id);
                    if (copy) {
                      navigate(`/s/${(copy as any).id}`);
                    }
                  }}
                >
                  Duplicate scene
                </MainMenu.Item>
                <MainMenu.Item
                  onSelect={async () => {
                    if (await trashScene({ id: scene.id, name: state.name })) {
                      navigate(
                        `/w/${team.workspace.id}/c/${scene.collectionId}`,
                      );
                    }
                  }}
                >
                  Move to trash
                </MainMenu.Item>
                <MainMenu.Separator />
              </>
            )}
            {canEdit && state.people.length > 1 && (
              <MainMenu.Item
                onSelect={() => socket?.emit("spotlight", !isSpotlight)}
              >
                {isSpotlight ? "Stop spotlight" : "Ask everyone to follow me"}
              </MainMenu.Item>
            )}
            {canEdit && <MainMenu.DefaultItems.LoadScene />}
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            {canEdit && <MainMenu.DefaultItems.ClearCanvas />}
            <MainMenu.Separator />
            <MainMenu.DefaultItems.Preferences />
            <MainMenu.DefaultItems.ToggleTheme
              allowSystemTheme
              theme={me?.user.preferences.theme ?? theme}
            />
            {canEdit && <MainMenu.DefaultItems.ChangeCanvasBackground />}
          </MainMenu>
          <Footer>
            <div className="panel footer-actions">
              <IconButton
                label="Add a comment"
                active={comments.placing}
                onClick={() => comments.setPlacing(!comments.placing)}
              >
                {messageCircleIcon}
              </IconButton>
              <IconButton
                label="Presentation"
                onClick={() => openTab("presentation")}
              >
                {presentationIcon}
              </IconButton>
            </div>
          </Footer>
          <DefaultSidebar
            onDock={(docked) =>
              localStorage.setItem(SIDEBAR_DOCKED, docked ? "1" : "0")
            }
          >
            <DefaultSidebar.TabTriggers>
              <Sidebar.TabTrigger tab="comments" title="Comments">
                {messageCircleIcon}
              </Sidebar.TabTrigger>
              <Sidebar.TabTrigger tab="presentation" title="Presentation">
                {presentationIcon}
              </Sidebar.TabTrigger>
            </DefaultSidebar.TabTriggers>
            <Sidebar.Tab tab="comments">
              {api && <CommentList api={api} comments={comments} />}
            </Sidebar.Tab>
            <Sidebar.Tab tab="presentation">
              {api && (
                <SlidesPanel
                  api={api}
                  sceneId={scene.id}
                  sceneName={state.name}
                  canEdit={canEdit}
                  canPresent={isMember}
                />
              )}
            </Sidebar.Tab>
          </DefaultSidebar>
          {api && team && canEdit && (
            <AiFeatures api={api} workspaceId={team.workspace.id} />
          )}
        </Excalidraw>
        {api && container && (
          <CommentLayer
            api={api}
            container={container}
            comments={comments}
            sceneId={scene.id}
            members={members}
            isAdmin={team?.workspace.role === "admin"}
          />
        )}
        <CallMedia state={callState} people={state.people} />
        {api && me && <Library api={api} />}
      </div>
      {sharing && api && (
        <ShareDialog
          sceneId={scene.id}
          frames={getSlides(api.getSceneElements()).map((slide) => ({
            id: slide.frame.id,
            name: slide.name,
          }))}
          onClose={() => setSharing(false)}
        />
      )}
      {searching && team && (
        <QuickSearch
          workspaceId={team.workspace.id}
          onClose={() => setSearching(false)}
        />
      )}
    </div>
  );
};

const GuestName = ({ onDone }: { onDone: (name: string) => void }) => {
  const [name, setName] = useState("");
  return (
    <main className="auth">
      <form
        className="auth__box"
        onSubmit={(event) => {
          event.preventDefault();
          localStorage.setItem(GUEST_NAME, name.trim());
          onDone(name.trim());
        }}
      >
        <Logo />
        <h1>What's your name?</h1>
        <Field label="Name" hint="Others see it next to your pointer">
          <input
            autoFocus
            required
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={!name.trim()}>
          Open scene
        </Button>
      </form>
    </main>
  );
};

const EditorPage = ({
  sceneId,
  share,
  me,
}: {
  sceneId: string;
  share: string | null;
  me: Me | null;
}) => {
  // before the first request below
  setShareToken(share);
  useEffect(() => {
    setShareToken(share);
    return () => setShareToken(null);
  }, [share]);
  const [guestName, setGuestName] = useState(
    () => (me ? "" : localStorage.getItem(GUEST_NAME)) ?? "",
  );
  const { data: scene, error } = useData<SceneDetails>(
    `/api/scenes/${sceneId}`,
  );

  if (error && !scene) {
    return (
      <Empty title="You can't open this scene">
        <p>The link may be off, or the scene was deleted.</p>
        <Button onClick={() => navigate(me ? "/" : "/login")}>
          {me ? "Go to your workspace" : "Sign in"}
        </Button>
      </Empty>
    );
  }
  if (!scene) {
    return <Spinner />;
  }
  if (!me && !guestName) {
    return <GuestName onDone={setGuestName} />;
  }
  const props = { scene, share, me, guestName };
  return me && scene.workspaceId ? (
    <WithTeam workspaceId={scene.workspaceId}>
      {(team) => <Editor {...props} team={team} />}
    </WithTeam>
  ) : (
    <Editor {...props} team={null} />
  );
};

export default EditorPage;
