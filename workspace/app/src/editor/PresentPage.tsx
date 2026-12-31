import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderSVG } from "uqr";

import {
  fullscreenIcon,
  laserPointerToolIcon,
  MoonIcon,
  pencilIcon,
  usersIcon,
} from "@excalidraw/excalidraw/components/icons";

import type {
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";

import { patch, useData } from "../api";
import { navigate } from "../router";
import { useAppTheme } from "../session";
import {
  attempt,
  Avatar,
  Button,
  CopyField,
  Empty,
  Field,
  IconButton,
  Logo,
  Modal,
  Spinner,
  Toggle,
} from "../ui";

import "./editor.scss";

import { hiddenBefore } from "./slides";
import { SlideThumbnail } from "./SlideThumbnail";
import { useClock, useTalk } from "./talk";

import type { Socket } from "socket.io-client";

import type { Me, Sharing } from "../api";
import type { Slide } from "./slides";
import type { Talk } from "./talk";

const HOST = "host" as SocketId;
const REACTIONS = ["👍", "❤️", "👏", "😂", "🎉", "🤔"];

/** one slide, filling the space it has */
const Stage = ({
  slide,
  step,
  files,
  background,
  dark,
  laser,
  socket,
}: {
  slide: Slide;
  step: number;
  files: BinaryFiles;
  background: string | undefined;
  dark: boolean;
  laser: boolean;
  socket: Socket | null;
}) => {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [ready, setReady] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { frame, key } = slide;
  const latest = useRef(slide);
  latest.current = slide;

  const fit = useCallback(() => {
    if (api && ready) {
      const { x, y, width, height } = latest.current.frame;
      api.setViewport({
        target: { x, y, width, height },
        fit: "contain",
        animation: false,
      });
    }
  }, [api, ready]);

  useEffect(() => {
    if (!api || !ready) {
      return;
    }
    // nothing around the slide is loaded, so it can't show at the edges
    api.updateScene({
      elements: latest.current.elements,
      appState: { viewBackgroundColor: background ?? "#ffffff" },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    api.updateFrameRendering({
      enabled: true,
      clip: true,
      name: false,
      outline: false,
    });
    fit();
  }, [api, ready, frame.id, key, background, fit]);

  useEffect(() => {
    if (api && ready) {
      api.setElementRenderOverrides(hiddenBefore(latest.current, step));
    }
  }, [api, ready, key, step]);

  useEffect(() => {
    if (api && ready) {
      api.addFiles(Object.values(files));
    }
  }, [api, ready, files]);

  useEffect(() => {
    const observer = new ResizeObserver(() => requestAnimationFrame(fit));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [fit]);

  useEffect(() => {
    if (!api || !socket) {
      return;
    }
    const collaborator: Collaborator = { id: HOST, username: "" };
    api.updateScene({ collaborators: new Map([[HOST, collaborator]]) });
    const onPointer = (update: any) => {
      api.updateCollaboratorPointer(HOST, {
        ...update,
        pointer: { ...update.pointer, renderCursor: false },
      });
    };
    socket.on("talk:pointer", onPointer);
    return () => {
      socket.off("talk:pointer", onPointer);
    };
  }, [api, socket]);

  return (
    <div ref={box} className="stage">
      <Excalidraw
        onExcalidrawAPI={setApi}
        onInitialize={() => setReady(true)}
        theme={dark ? "dark" : "light"}
        ui={false}
        interaction={{ enabled: { links: true, tools: { laser: true } } }}
        activeTool={laser ? { type: "laser" } : undefined}
        onPointerUpdate={({ pointer, button }) =>
          laser && socket?.volatile.emit("talk:pointer", { pointer, button })
        }
      />
    </div>
  );
};

const Floating = ({ socket }: { socket: Socket | null }) => {
  const [items, setItems] = useState<
    { id: number; emoji: string; name: string; left: number }[]
  >([]);
  useEffect(() => {
    let next = 0;
    const onReaction = (emoji: string, name: string) => {
      const id = next++;
      setItems((prev) => [
        ...prev.slice(-30),
        { id, emoji, name, left: 8 + Math.random() * 20 },
      ]);
      setTimeout(
        () => setItems((prev) => prev.filter((item) => item.id !== id)),
        3500,
      );
    };
    socket?.on("talk:reaction", onReaction);
    return () => {
      socket?.off("talk:reaction", onReaction);
    };
  }, [socket]);
  return (
    <div className="floating" aria-hidden="true">
      {items.map((item) => (
        <span key={item.id} style={{ left: `${item.left}%` }}>
          {item.emoji}
          <small>{item.name}</small>
        </span>
      ))}
    </div>
  );
};

const Reactions = ({ socket }: { socket: Socket | null }) => (
  <span className="talk__reactions">
    {REACTIONS.map((emoji) => (
      <button
        key={emoji}
        type="button"
        aria-label={`React with ${emoji}`}
        onClick={() => socket?.emit("talk:react", emoji)}
      >
        {emoji}
      </button>
    ))}
  </span>
);

const InviteDialog = ({
  sceneId,
  talk,
  socket,
  onClose,
}: {
  sceneId: string;
  talk: Talk;
  socket: Socket | null;
  onClose: () => void;
}) => {
  const url = `/api/scenes/${sceneId}/sharing`;
  const { data: sharing, error, reload } = useData<Sharing>(url);
  return (
    <Modal title="Invite to your presentation" onClose={onClose}>
      {sharing?.disabled ? (
        <p className="notice">
          An admin turned off sharing outside this workspace.
        </p>
      ) : (
        sharing && (
          <>
            <Toggle
              label="Public"
              hint="Anyone with the link can watch"
              checked={!!sharing.presentation}
              onChange={async (presentation) => {
                await attempt(() => patch(url, { presentation }));
                await reload();
              }}
            />
            {sharing.presentation && <CopyField value={sharing.presentation} />}
          </>
        )
      )}
      {error && <p className="muted">Only people who can edit can invite.</p>}
      <Field label="For your team">
        <CopyField value={`${window.location.origin}/present/${sceneId}`} />
      </Field>
      <b>Audience ({talk.audience.length})</b>
      <ul className="audience">
        {talk.audience.map((person) => (
          <li key={person.socketId}>
            <Avatar person={person} size={24} /> {person.name}
            {person.hand && (
              <Button
                size="small"
                onClick={() => socket?.emit("talk:lower", person.socketId)}
              >
                ✋ Lower hand
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Modal>
  );
};

const PhoneDialog = ({
  code,
  onClose,
}: {
  code: string;
  onClose: () => void;
}) => {
  const { data } = useData<{ publicUrl: string }>("/api/config");
  if (!data) {
    return null;
  }
  const url = `${data.publicUrl}/remote/${code}`;
  return (
    <Modal title="Use your phone as a remote" onClose={onClose}>
      <p>
        Scan this to change slides and read your notes on your phone. The code
        works until the presentation ends.
      </p>
      <div
        className="qr"
        dangerouslySetInnerHTML={{ __html: renderSVG(url) }}
      />
      <CopyField value={url} />
      {/localhost|127\.0\.0\.1/.test(url) && (
        <p className="notice">
          Your phone can't open a localhost address. This works once the app is
          hosted.
        </p>
      )}
    </Modal>
  );
};

const PresentPage = ({
  sceneId,
  presentation,
  me,
}: {
  sceneId?: string;
  presentation?: string;
  me: Me | null;
}) => {
  const [guestName, setGuestName] = useState(
    () => (me ? me.user.name : localStorage.getItem("guest-name")) ?? "",
  );
  return guestName ? (
    <Presentation
      sceneId={sceneId}
      presentation={presentation}
      guestName={guestName}
    />
  ) : (
    <main className="auth">
      <form
        className="auth__box"
        onSubmit={(event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name"));
          localStorage.setItem("guest-name", name.trim());
          setGuestName(name.trim());
        }}
      >
        <Logo />
        <h1>Join the presentation</h1>
        <Field label="Your name" hint="The presenter sees who's watching">
          <input name="name" required maxLength={60} autoFocus />
        </Field>
        <Button type="submit" variant="primary">
          Join
        </Button>
      </form>
    </main>
  );
};

const Presentation = ({
  sceneId,
  presentation,
  guestName,
}: {
  sceneId?: string;
  presentation?: string;
  guestName: string;
}) => {
  const state = useTalk(
    useMemo(
      (): Parameters<typeof useTalk>[0] =>
        presentation
          ? {
              url: `/api/public?presentation=${presentation}`,
              auth: { presentation, guestName },
              access: { presentation },
            }
          : {
              url: `/api/scenes/${sceneId}`,
              auth: { sceneId: sceneId! },
              access: {},
            },
      [sceneId, presentation, guestName],
    ),
  );
  const { scene, talk, socket, slides, slide, index, step, files, ended } =
    state;
  const [dark, setDark] = useState(false);
  const [laser, setLaser] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [dialog, setDialog] = useState<"invite" | "phone" | null>(null);
  const [hand, setHand] = useState(false);
  const clock = useClock(talk?.startedAt);
  const leads = !!talk?.leads;
  useAppTheme(dark ? "dark" : "light");

  // starts by itself, unless someone else is presenting already
  const requested = useRef<string | undefined>(undefined);
  const storageKey = `talk:${sceneId}`;
  useEffect(() => {
    if (!sceneId || !socket || !talk || !scene || ended || talk.leads) {
      return;
    }
    if (requested.current === socket.id) {
      return;
    }
    requested.current = socket.id;
    const hostKey = sessionStorage.getItem(storageKey) ?? undefined;
    if (!talk.active || hostKey) {
      socket.emit("talk:start", { slide: 0, hostKey });
    }
  }, [sceneId, socket, talk, scene, ended, storageKey]);
  useEffect(() => {
    if (talk?.hostKey) {
      // lets this tab carry on after a reload
      sessionStorage.setItem(storageKey, talk.hostKey);
    }
  }, [talk?.hostKey, storageKey]);
  useEffect(() => {
    if (ended) {
      sessionStorage.removeItem(storageKey);
      if (document.fullscreenElement) {
        void document.exitFullscreen();
      }
    }
  }, [ended, storageKey]);

  const controls = useRef(state);
  controls.current = state;
  useEffect(() => {
    if (!leads || dialog) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const { next, previous, go, slides: all } = controls.current;
      const action = {
        ArrowRight: next,
        ArrowDown: next,
        PageDown: next,
        " ": next,
        ArrowLeft: previous,
        ArrowUp: previous,
        PageUp: previous,
        Home: () => go(0),
        End: () => go(all.length - 1),
      }[event.key];
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        action();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [leads, dialog]);

  const leave = () => navigate(sceneId ? `/s/${sceneId}` : "/");

  if (state.error || state.lostAccess) {
    return (
      <Empty title="You can't watch this presentation">
        <p>Its link was turned off, or the scene was deleted.</p>
      </Empty>
    );
  }
  if (ended) {
    return (
      <div className="talk talk--ended">
        <i className="curtain" />
        <i className="curtain" />
        <div>
          <h1>The presentation has now ended</h1>
          {sceneId && (
            <>
              <Button variant="primary" onClick={leave}>
                Return to scene
              </Button>
              <Button onClick={() => navigate("/")}>Return to dashboard</Button>
            </>
          )}
        </div>
      </div>
    );
  }
  if (!scene || !talk) {
    return <Spinner />;
  }
  if (!slides.length) {
    return (
      <Empty title="This scene has no slides">
        <p>Every frame on the canvas is a slide. Add one first.</p>
        {sceneId && <Button onClick={leave}>Return to scene</Button>}
      </Empty>
    );
  }
  if (!talk.active) {
    return (
      <Empty title={`"${scene.name}" hasn't started yet`}>
        <p>Keep this page open. It starts together with the presenter.</p>
      </Empty>
    );
  }

  const hands = talk.audience.filter((person) => person.hand).length;
  const following = slides[index + 1];
  return (
    <div className={clsx("talk", showNotes && leads && "has-notes")}>
      <div className="talk__stage">
        {slide && (
          <Stage
            slide={slide}
            step={step}
            files={files}
            background={scene.appState.viewBackgroundColor}
            dark={dark}
            laser={laser && leads}
            socket={socket}
          />
        )}
        <Floating socket={socket} />
      </div>
      {showNotes && leads && slide && (
        <aside className="talk__notes">
          <time>{clock}</time>
          <h3>Notes</h3>
          <p>{slide.data.notes || "No notes for this slide."}</p>
          {following && (
            <>
              <h3>Next</h3>
              <SlideThumbnail
                slide={following}
                files={files}
                background={scene.appState.viewBackgroundColor}
              />
            </>
          )}
        </aside>
      )}
      <footer className="talk__bar">
        {leads ? (
          <>
            <IconButton
              label="Previous"
              disabled={!index && !step}
              onClick={state.previous}
            >
              <span aria-hidden="true">←</span>
            </IconButton>
            <span className="talk__count">
              Slide {index + 1}/{slides.length}
            </span>
            <IconButton
              label="Next"
              disabled={
                index === slides.length - 1 &&
                step >= (slide?.steps.length ?? 0)
              }
              onClick={state.next}
            >
              <span aria-hidden="true">→</span>
            </IconButton>
            <IconButton label="Invite" onClick={() => setDialog("invite")}>
              {usersIcon}
              {(hands > 0 || talk.audience.length > 0) && (
                <b className="badge">
                  {hands ? `✋${hands}` : talk.audience.length}
                </b>
              )}
            </IconButton>
            <IconButton label="Phone remote" onClick={() => setDialog("phone")}>
              <span aria-hidden="true">📱</span>
            </IconButton>
            <IconButton
              label="Laser pointer"
              active={laser}
              onClick={() => setLaser(!laser)}
            >
              {laserPointerToolIcon}
            </IconButton>
            <IconButton
              label="Notes"
              active={showNotes}
              onClick={() => setShowNotes(!showNotes)}
            >
              {pencilIcon}
            </IconButton>
          </>
        ) : (
          <>
            <span className="talk__count">
              {talk.host} is presenting · {index + 1}/{slides.length}
            </span>
            <IconButton
              label={hand ? "Lower your hand" : "Raise your hand"}
              active={hand}
              onClick={() => {
                socket?.emit("talk:hand", !hand);
                setHand(!hand);
              }}
            >
              <span aria-hidden="true">✋</span>
            </IconButton>
          </>
        )}
        <Reactions socket={socket} />
        <IconButton
          label="Dark mode"
          active={dark}
          onClick={() => setDark(!dark)}
        >
          {MoonIcon}
        </IconButton>
        <IconButton
          label="Full screen"
          onClick={() =>
            document.fullscreenElement
              ? document.exitFullscreen()
              : document.documentElement.requestFullscreen()
          }
        >
          {fullscreenIcon}
        </IconButton>
        {leads ? (
          <button
            type="button"
            className="talk__end"
            onClick={() => socket?.emit("talk:end")}
          >
            End presentation
          </button>
        ) : (
          sceneId && <Button onClick={leave}>Leave</Button>
        )}
      </footer>
      {dialog === "invite" && sceneId && (
        <InviteDialog
          sceneId={sceneId}
          talk={talk}
          socket={socket}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "phone" && talk.remoteCode && (
        <PhoneDialog code={talk.remoteCode} onClose={() => setDialog(null)} />
      )}
    </div>
  );
};

export default PresentPage;
