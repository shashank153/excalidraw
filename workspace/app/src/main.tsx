import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";

// not among the package's exports
import "../../../packages/excalidraw/fonts/fonts.css";

import "./styles.scss";

import { get, useData } from "./api";
import { AuthPage, InvitePage, ResetPage } from "./pages/Auth";
import { WorkspacePage } from "./pages/Workspace";
import { match, navigate, useLocation } from "./router";
import { resolveTheme, SessionContext, useAppTheme } from "./session";
import { Button, Empty, Overlays, Spinner } from "./ui";

import type { Me } from "./api";

// the editor is large, so pages without it don't wait for it
const EditorPage = lazy(() => import("./editor/EditorPage"));
const PresentPage = lazy(() => import("./editor/PresentPage"));
const RemotePage = lazy(() => import("./editor/RemotePage"));
const ReadonlyPage = lazy(() => import("./editor/ReadonlyPage"));

const LAST_WORKSPACE = "last-workspace";

const goHome = (me: Me) => {
  const last = localStorage.getItem(LAST_WORKSPACE);
  const workspace =
    me.workspaces.find(({ id }) => id === last) ?? me.workspaces[0];
  if (workspace) {
    navigate(`/w/${workspace.id}`, { replace: true });
  }
};

const Pages = () => {
  const { pathname, searchParams } = useLocation();
  const session = useData<Me>("/api/me");
  const me = session.data;
  const signedOut = session.error?.status === 401;
  useAppTheme(resolveTheme(me?.user.preferences.theme));

  if (!me && !signedOut) {
    return session.error ? (
      <Empty title={session.error.message}>
        <Button onClick={() => session.reload()}>Try again</Button>
      </Empty>
    ) : (
      <Spinner />
    );
  }

  const page = () => {
    // pages for people without an account come first
    const invite = match("/invite/:token", pathname);
    if (invite) {
      return (
        <InvitePage token={invite.token} me={me} reload={session.reload} />
      );
    }
    const reset = match("/reset/:token", pathname);
    if (reset) {
      return <ResetPage token={reset.token} />;
    }
    const talk = match("/p/:token", pathname);
    if (talk) {
      return <PresentPage key={talk.token} presentation={talk.token} me={me} />;
    }
    const remote = match("/remote/:code", pathname);
    if (remote) {
      return <RemotePage code={remote.code} />;
    }
    const link = match("/l/:token", pathname);
    if (link) {
      return <ReadonlyPage token={link.token} />;
    }
    const scene = match("/s/:sceneId", pathname);
    const share = searchParams.get("share");
    if (scene && (me || share)) {
      return (
        <EditorPage
          key={scene.sceneId}
          sceneId={scene.sceneId}
          share={share}
          me={me}
        />
      );
    }
    if (!me) {
      return (
        <AuthPage
          mode={pathname === "/signup" ? "signup" : "login"}
          onDone={async () => {
            if (["/login", "/signup"].includes(pathname)) {
              navigate("/", { replace: true });
            }
            await session.reload();
          }}
        />
      );
    }
    const present = match("/present/:sceneId", pathname);
    if (present) {
      return (
        <PresentPage key={present.sceneId} sceneId={present.sceneId} me={me} />
      );
    }
    const workspace =
      match("/w/:workspaceId", pathname) ??
      match("/w/:workspaceId/:view", pathname) ??
      match("/w/:workspaceId/:view/:id", pathname);
    if (workspace) {
      localStorage.setItem(LAST_WORKSPACE, workspace.workspaceId);
      return (
        <WorkspacePage
          key={workspace.workspaceId}
          workspaceId={workspace.workspaceId}
          view={workspace.view ?? "dashboard"}
          id={workspace.id}
        />
      );
    }
    if (["/", "/login", "/signup"].includes(pathname)) {
      if (me.workspaces.length) {
        queueMicrotask(() => goHome(me));
        return <Spinner />;
      }
      return <NoWorkspace onDone={session.reload} />;
    }
    return (
      <Empty title="This page doesn't exist">
        <Button onClick={() => navigate("/")}>Go to your workspace</Button>
      </Empty>
    );
  };

  return (
    <SessionContext.Provider
      value={me && { me, reload: () => session.reload() }}
    >
      <Suspense fallback={<Spinner />}>{page()}</Suspense>
    </SessionContext.Provider>
  );
};

const NoWorkspace = ({ onDone }: { onDone: () => Promise<void> }) => (
  <Empty title="You're not in a workspace">
    <p>Open an invite link from your team, or start a workspace of your own.</p>
    <Button
      variant="primary"
      onClick={async () => {
        const { createWorkspace } = await import("./actions");
        if (await createWorkspace()) {
          await onDone();
        }
      }}
    >
      Create a workspace
    </Button>
  </Empty>
);

// a new deploy replaces the files pages load later, so start over with it
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  void get("/api/config").then(() => window.location.reload());
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Pages />
    <Overlays />
  </StrictMode>,
);
