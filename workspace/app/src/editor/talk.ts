import { useEffect, useMemo, useRef, useState } from "react";

import type { BinaryFiles } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { connect, useData } from "../api";
import { loadImages } from "../sceneFiles";

import { getSlides, slideData } from "./slides";
import { restoreRemote } from "./sync";

import type { Socket } from "socket.io-client";

import type { Person } from "../api";
import type { FileAccess, SceneContent } from "../sceneFiles";
import type { Slide } from "./slides";

export type Talk = {
  active: boolean;
  /** whether this device moves the slides */
  leads: boolean;
  slide: number;
  step: number;
  host: string | null;
  startedAt: number | null;
  audience: (Person & { socketId: string; hand: boolean })[];
  remoteCode?: string;
  hostKey?: string;
};

/** a presentation as everyone in it sees it: what's shown, and which slide */
export const useTalk = ({
  url,
  auth,
  access,
}: {
  /** where the scene is loaded from */
  url: string;
  auth: Record<string, string>;
  access: FileAccess;
}) => {
  const { data: scene, error } = useData<SceneContent>(url);
  const [elements, setElements] = useState<Map<
    string,
    ExcalidrawElement
  > | null>(null);
  const [files, setFiles] = useState<BinaryFiles>({});
  const [talk, setTalk] = useState<Talk | null>(null);
  const [ended, setEnded] = useState(false);
  const [lostAccess, setLostAccess] = useState(false);
  const [socket, setSocket] = useState<Socket | null>(null);
  const options = useRef({ auth, access });
  options.current = { auth, access };

  useEffect(() => {
    if (scene) {
      setElements(
        new Map(restoreRemote(scene.elements).map((item) => [item.id, item])),
      );
    }
  }, [scene]);

  useEffect(() => {
    const next = connect({ kind: "talk", ...options.current.auth });
    next.on("talk", (state: Talk) => {
      setTalk(state);
      if (state.active) {
        setEnded(false);
      }
    });
    next.on("talk:ended", () => setEnded(true));
    next.on("access:lost", () => setLostAccess(true));
    next.on("elements", (changed: ExcalidrawElement[]) =>
      setElements((prev) => {
        if (!prev) {
          return prev;
        }
        const merged = new Map(prev);
        for (const element of restoreRemote(changed, [...prev.values()])) {
          const { notes } = slideData(prev.get(element.id) ?? element);
          merged.set(
            element.id,
            // these come without notes, as the audience gets them too
            notes && !slideData(element).notes
              ? {
                  ...element,
                  customData: {
                    ...element.customData,
                    slide: { ...slideData(element), notes },
                  },
                }
              : element,
          );
        }
        return new Map(
          [...merged].sort(([, a], [, b]) =>
            (a.index ?? "") < (b.index ?? "") ? -1 : 1,
          ),
        );
      }),
    );
    setSocket(next);
    return () => {
      next.disconnect();
    };
  }, []);

  useEffect(() => {
    if (scene && elements) {
      let current = true;
      void loadImages(
        scene.id,
        [...elements.values()],
        files,
        options.current.access,
      ).then((loaded) => {
        if (current && loaded.length) {
          setFiles((prev) => ({
            ...prev,
            ...Object.fromEntries(loaded.map((file) => [file.id, file])),
          }));
        }
      });
      return () => {
        current = false;
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, elements]);

  const slides = useMemo(
    () =>
      elements
        ? getSlides([...elements.values()]).filter(
            (slide) => !slide.data.hidden,
          )
        : [],
    [elements],
  );
  const index = Math.min(talk?.slide ?? 0, Math.max(0, slides.length - 1));
  const slide: Slide | undefined = slides[index];

  const go = (to: number, step = 0) => {
    if (to >= 0 && to < slides.length) {
      socket?.emit("talk:go", { slide: to, step });
    }
  };
  return {
    scene,
    error,
    files,
    socket,
    talk,
    ended,
    lostAccess,
    slides,
    slide,
    index,
    step: talk?.step ?? 0,
    go,
    next: () =>
      slide && (talk?.step ?? 0) < slide.steps.length
        ? go(index, (talk?.step ?? 0) + 1)
        : go(index + 1),
    previous: () =>
      talk?.step
        ? go(index, talk.step - 1)
        : go(index - 1, slides[index - 1]?.steps.length ?? 0),
  };
};

export const useClock = (since: number | null | undefined) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};
