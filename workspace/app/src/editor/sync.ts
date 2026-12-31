import {
  CaptureUpdateAction,
  getVisibleSceneBounds,
  isInvisiblySmallElement,
  newElementWith,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import { bumpElementVersions } from "@excalidraw/excalidraw/data/restore";
import { useEffect, useState } from "react";

import { isInitializedImageElement } from "@excalidraw/element";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
  AppState,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { connect } from "../api";
import { loadImages, saveThumbnail, uploadImage } from "../sceneFiles";

import type { Socket } from "socket.io-client";

import type { Person, SceneRole } from "../api";

export type Participant = Person & {
  socketId: string;
  role: SceneRole;
  call: { muted: boolean; sharing: boolean } | null;
};

export type SyncState = {
  status: "connecting" | "saved" | "saving" | "offline";
  role: SceneRole;
  name: string;
  people: Participant[];
  /** the person everyone is asked to follow */
  spotlight: string | null;
  lostAccess: boolean;
};

const SEND_DELAY = 40;
const POINTER_INTERVAL = 33;
const ACK_TIMEOUT = 15_000;
const THUMBNAIL_DELAY = 3_000;
const IMAGE_RETRY = 4_000;

const SHARED_APP_STATE = [
  "viewBackgroundColor",
  "gridModeEnabled",
  "gridSize",
  "gridStep",
] as const;

const revision = (
  element: Pick<ExcalidrawElement, "version" | "versionNonce">,
) => `${element.version}:${element.versionNonce}`;

const pickShared = (appState: Partial<AppState>) =>
  Object.fromEntries(
    SHARED_APP_STATE.filter((key) => appState[key] !== undefined).map((key) => [
      key,
      appState[key],
    ]),
  );

/** orders and repairs elements which didn't come from this editor */
export const restoreRemote = (
  elements: readonly ExcalidrawElement[],
  existing: readonly ExcalidrawElement[] | null = null,
) =>
  restoreElements(
    [...elements].sort((a, b) =>
      (a.index ?? "") < (b.index ?? "") ? -1 : a.index === b.index ? 0 : 1,
    ),
    existing,
    {
      // text drawn through the API was placed without being measured
      refreshDimensions: elements.some(
        (element) => element.customData?.estimated,
      ),
    },
  );

/**
 * Keeps the editor and the server's copy of a scene the same. There's no
 * separate saving: whatever is sent is stored, also when nobody else is here.
 */
export class SceneSync {
  readonly socket: Socket;
  private readonly api: ExcalidrawImperativeAPI;
  private readonly sceneId: string;
  private readonly share: string | null;
  private readonly onState: (state: SyncState) => void;
  private state: SyncState;

  /** the revision of each element the server has */
  private known = new Map<string, string>();
  private knownAppState = "";
  private ready = false;
  private inFlight = false;
  private stopped = false;
  private sendTimer = 0;
  private thumbnailTimer = 0;

  private storedImages = new Set<string>();
  private busyImages = new Set<string>();
  private lastPointer = 0;
  /** socket ids of the people who follow us */
  followers: string[] = [];

  constructor(options: {
    api: ExcalidrawImperativeAPI;
    sceneId: string;
    share: string | null;
    guestName: string;
    state: SyncState;
    onState: (state: SyncState) => void;
  }) {
    this.api = options.api;
    this.sceneId = options.sceneId;
    this.share = options.share;
    this.state = options.state;
    this.onState = options.onState;
    for (const id of Object.keys(options.api.getFiles())) {
      this.storedImages.add(id);
    }

    this.socket = connect({
      kind: "scene",
      sceneId: options.sceneId,
      shareToken: options.share,
      guestName: options.guestName,
    });
    this.listen();
  }

  private setState(next: Partial<SyncState>) {
    if (this.stopped) {
      return;
    }
    this.state = { ...this.state, ...next };
    this.onState(this.state);
  }

  private listen() {
    const { socket } = this;
    socket.on("init", ({ elements, appState, role, name }) => {
      this.known = new Map(
        elements.map((element: ExcalidrawElement) => [
          element.id,
          revision(element),
        ]),
      );
      this.setState({ role, name, status: "saved" });
      this.applyAppState(appState);
      this.applyElements(elements);
      this.ready = true;
      this.inFlight = false;
      // what was drawn while disconnected isn't known to the server
      void this.send();
    });
    socket.on("elements", (elements: ExcalidrawElement[]) => {
      for (const element of elements) {
        this.known.set(element.id, revision(element));
      }
      this.applyElements(elements);
    });
    socket.on("appState", (appState) => this.applyAppState(appState));
    socket.on("presence", ({ people, spotlight }) => {
      this.setState({ people, spotlight });
    });
    socket.on("pointer", (from: SocketId, update) => {
      this.api.updateCollaboratorPointer(from, update);
    });
    socket.on("followers", (followers: string[]) => {
      this.followers = followers;
      this.sendViewport();
    });
    socket.on("scene:renamed", (name: string) => this.setState({ name }));
    socket.on("access:role", (role: SceneRole) => {
      if (role !== this.state.role) {
        // people who can only view get less of the scene, so load it again
        window.location.reload();
      }
    });
    socket.on("access:lost", () => this.setState({ lostAccess: true }));
    const offline = () => {
      this.ready = false;
      this.setState({ status: "offline", people: [], spotlight: null });
    };
    socket.on("disconnect", offline);
    socket.on("connect_error", offline);
  }

  private applyElements(incoming: ExcalidrawElement[]) {
    const local = this.api.getSceneElementsIncludingDeleted();
    const merged = bumpElementVersions(
      reconcileElements(
        local,
        restoreRemote(incoming, local) as RemoteExcalidrawElement[],
        this.api.getAppState(),
      ),
      local,
    );
    this.api.updateScene({
      elements: merged,
      // others' changes aren't ours to undo
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    void this.fetchImages();
  }

  private applyAppState(appState: Partial<AppState>) {
    this.knownAppState = JSON.stringify({
      ...pickShared(this.api.getAppState()),
      ...pickShared(appState),
    });
    if (Object.keys(appState).length) {
      this.api.updateScene({
        appState: pickShared(appState) as unknown as AppState,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  }

  // --- sending --------------------------------------------------------------

  private changedElements() {
    return this.api.getSceneElementsIncludingDeleted().filter(
      (element) =>
        this.known.get(element.id) !== revision(element) &&
        // something just being started or thrown away
        (this.known.has(element.id) ||
          (!element.isDeleted && !isInvisiblySmallElement(element))),
    );
  }

  get hasUnsent() {
    return (
      this.state.role === "edit" &&
      (this.inFlight ||
        this.busyImages.size > 0 ||
        this.changedElements().length > 0)
    );
  }

  onChange(appState: AppState, files: BinaryFiles) {
    if (this.stopped || this.state.role !== "edit") {
      return;
    }
    const shared = JSON.stringify(pickShared(appState));
    if (this.ready && shared !== this.knownAppState) {
      this.knownAppState = shared;
      this.socket.emit("appState", JSON.parse(shared));
    }
    this.sendTimer ||= window.setTimeout(() => {
      this.sendTimer = 0;
      void this.send();
      void this.storeImages(files);
    }, SEND_DELAY);
  }

  private async send() {
    if (this.stopped || this.inFlight || this.state.role !== "edit") {
      return;
    }
    const changed = this.changedElements();
    if (!changed.length || !this.ready) {
      return;
    }
    this.inFlight = true;
    this.setState({ status: "saving" });
    for (const element of changed) {
      this.known.set(element.id, revision(element));
    }
    try {
      const { newer } = await this.socket
        .timeout(ACK_TIMEOUT)
        .emitWithAck("elements", changed);
      if (this.stopped) {
        return;
      }
      this.inFlight = false;
      if (newer.length) {
        for (const element of newer as ExcalidrawElement[]) {
          this.known.set(element.id, revision(element));
        }
        this.applyElements(newer);
      }
      this.scheduleThumbnail();
      if (this.changedElements().length) {
        void this.send();
      } else {
        this.setState({ status: "saved" });
      }
    } catch {
      this.inFlight = false;
      if (this.socket.connected && !this.stopped) {
        // starts over from what the server has
        this.socket.disconnect().connect();
      }
    }
  }

  private scheduleThumbnail() {
    window.clearTimeout(this.thumbnailTimer);
    this.thumbnailTimer = window.setTimeout(
      () => void this.storeThumbnail(),
      THUMBNAIL_DELAY,
    );
  }

  private storeThumbnail() {
    this.thumbnailTimer = 0;
    return saveThumbnail(this.sceneId, {
      elements: this.api.getSceneElements(),
      appState: this.api.getAppState(),
      files: this.api.getFiles(),
    }).catch(() => {});
  }

  // --- images ---------------------------------------------------------------

  private async storeImages(files: BinaryFiles) {
    for (const element of this.api.getSceneElements()) {
      if (!isInitializedImageElement(element)) {
        continue;
      }
      const { fileId } = element;
      const file = files[fileId];
      if (
        !file ||
        this.storedImages.has(fileId) ||
        this.busyImages.has(fileId)
      ) {
        continue;
      }
      this.busyImages.add(fileId);
      uploadImage(this.sceneId, file)
        .then(() => {
          this.storedImages.add(fileId);
          this.busyImages.delete(fileId);
          if (this.stopped) {
            return;
          }
          // lets the others know that they can load it
          this.api.updateScene({
            elements: this.api
              .getSceneElementsIncludingDeleted()
              .map((item) =>
                isInitializedImageElement(item) && item.fileId === fileId
                  ? newElementWith(item, { status: "saved" }, true)
                  : item,
              ),
            captureUpdate: CaptureUpdateAction.NEVER,
          });
        })
        .catch(() => {
          window.setTimeout(() => {
            this.busyImages.delete(fileId);
            if (!this.stopped) {
              void this.storeImages(this.api.getFiles());
            }
          }, IMAGE_RETRY);
        });
    }
  }

  private async fetchImages() {
    const missing = this.api
      .getSceneElements()
      .filter(
        (element) =>
          isInitializedImageElement(element) &&
          element.status === "saved" &&
          !this.busyImages.has(element.fileId),
      );
    const images = await loadImages(
      this.sceneId,
      missing,
      this.api.getFiles(),
      { share: this.share },
    );
    if (images.length && !this.stopped) {
      for (const image of images) {
        this.storedImages.add(image.id);
      }
      this.api.addFiles(images);
    }
  }

  // --- presence -------------------------------------------------------------

  sendPointer(update: unknown, button: "up" | "down") {
    const now = performance.now();
    // letting go is never skipped, or the pointer would keep drawing
    if (now - this.lastPointer > POINTER_INTERVAL || button === "up") {
      this.lastPointer = now;
      this.socket.volatile.emit("pointer", update);
    }
  }

  sendViewport() {
    if (this.followers.length > 0) {
      this.socket.volatile.emit(
        "viewport",
        getVisibleSceneBounds(this.api.getAppState()),
      );
    }
  }

  stop() {
    if (this.thumbnailTimer) {
      window.clearTimeout(this.thumbnailTimer);
      void this.storeThumbnail();
    }
    window.clearTimeout(this.sendTimer);
    if (this.ready && this.state.role === "edit") {
      const changed = this.changedElements();
      if (changed.length) {
        this.socket.emit("elements", changed);
      }
    }
    this.stopped = true;
    // after what was just sent has left
    window.setTimeout(() => this.socket.disconnect(), 0);
  }
}

export const useSceneSync = (
  api: ExcalidrawImperativeAPI | null,
  options: {
    sceneId: string;
    share: string | null;
    guestName: string;
    role: SceneRole;
    name: string;
  },
) => {
  const { sceneId, share, guestName, role, name } = options;
  const [sync, setSync] = useState<SceneSync | null>(null);
  const [state, setState] = useState<SyncState>({
    status: "connecting",
    role,
    name,
    people: [],
    spotlight: null,
    lostAccess: false,
  });

  useEffect(() => {
    if (!api) {
      return;
    }
    const next = new SceneSync({
      api,
      sceneId,
      share,
      guestName,
      state: {
        status: "connecting",
        role,
        name,
        people: [],
        spotlight: null,
        lostAccess: false,
      },
      onState: setState,
    });
    setSync(next);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (next.hasUnsent) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      next.stop();
      setSync(null);
    };
    // the role and name only say what to start with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sceneId, share, guestName]);

  return { sync, state };
};

export const toCollaborators = (
  people: Participant[],
  ownId: string | undefined,
  speaking: Set<string>,
): Map<SocketId, Collaborator> =>
  new Map(
    people.map((person) => [
      person.socketId as SocketId,
      {
        socketId: person.socketId as SocketId,
        id: person.id ?? person.socketId,
        username: person.name,
        color: { background: person.color, stroke: person.color },
        isCurrentUser: person.socketId === ownId,
        isInCall: !!person.call,
        isMuted: !!person.call?.muted,
        isSpeaking: speaking.has(person.socketId),
      },
    ]),
  );
