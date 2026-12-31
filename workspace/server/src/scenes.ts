import { generateNKeysBetween } from "fractional-indexing";

import type { Db, Row } from "./db.ts";

export type SceneElement = {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  index?: string | null;
  updated?: number;
  [key: string]: any;
};

type LiveScene = {
  elements: Map<string, SceneElement>;
  appState: Row;
  updatedBy: string | null;
  dirty: boolean;
  timer: NodeJS.Timeout | null;
  lastUsed: number;
};

const SAVE_DELAY = 700;
const TOMBSTONE_TTL = 24 * 3600 * 1000;
const IDLE_TTL = 5 * 60 * 1000;
const MAX_ELEMENTS = 50_000;

/** the scene settings we keep; everything else is each person's own view */
const APP_STATE_KEYS = [
  "viewBackgroundColor",
  "gridModeEnabled",
  "gridSize",
  "gridStep",
];

export const pickAppState = (value: unknown): Row => {
  const picked: Row = {};
  if (value && typeof value === "object") {
    for (const key of APP_STATE_KEYS) {
      const entry = (value as Row)[key];
      if (["string", "number", "boolean"].includes(typeof entry)) {
        picked[key] = entry;
      }
    }
  }
  return picked;
};

const isElement = (value: any): value is SceneElement =>
  !!value &&
  typeof value.id === "string" &&
  value.id.length <= 100 &&
  typeof value.type === "string" &&
  Number.isFinite(value.version) &&
  Number.isFinite(value.versionNonce);

/** same rule as the editor's `shouldDiscardRemoteElement` */
const isNewer = (next: SceneElement, prev: SceneElement | undefined) =>
  !prev ||
  next.version > prev.version ||
  (next.version === prev.version && next.versionNonce < prev.versionNonce);

const byIndex = (a: SceneElement, b: SceneElement) => {
  if (a.index && b.index && a.index !== b.index) {
    return a.index < b.index ? -1 : 1;
  }
  return a.id < b.id ? -1 : 1;
};

/**
 * The single place scenes are read from and written to. Edits from every
 * source (live editors, API, MCP) are merged per element here, so none of
 * them overwrites another, and are saved shortly after.
 */
export class SceneStore {
  private live = new Map<string, LiveScene>();
  private readonly db: Db;
  private readonly sweeper: NodeJS.Timeout;
  onSaved: (sceneId: string) => void = () => {};

  constructor(db: Db) {
    this.db = db;
    this.sweeper = setInterval(() => this.evictIdle(), 60_000);
    this.sweeper.unref();
  }

  private load(sceneId: string): LiveScene {
    let scene = this.live.get(sceneId);
    if (!scene) {
      const row = this.db.get<{ elements: string; app_state: string }>(
        "SELECT elements, app_state FROM scenes WHERE id = ?",
        sceneId,
      );
      if (!row) {
        throw new Error(`scene ${sceneId} doesn't exist`);
      }
      const cutoff = Date.now() - TOMBSTONE_TTL;
      const elements = (JSON.parse(row.elements) as SceneElement[]).filter(
        (element) => !element.isDeleted || (element.updated ?? 0) > cutoff,
      );
      scene = {
        elements: new Map(elements.map((element) => [element.id, element])),
        appState: JSON.parse(row.app_state),
        updatedBy: null,
        dirty: false,
        timer: null,
        lastUsed: 0,
      };
      this.live.set(sceneId, scene);
    }
    scene.lastUsed = Date.now();
    return scene;
  }

  /** in drawing order, including recently deleted elements */
  all(sceneId: string) {
    return [...this.load(sceneId).elements.values()].sort(byIndex);
  }

  visible(sceneId: string) {
    return this.all(sceneId).filter((element) => !element.isDeleted);
  }

  appState(sceneId: string) {
    return this.load(sceneId).appState;
  }

  /**
   * Merges elements in. Returns those which won, and the newer ones we hold
   * for those which lost.
   */
  apply(sceneId: string, incoming: unknown, userId: string | null) {
    const scene = this.load(sceneId);
    const accepted: SceneElement[] = [];
    const newer: SceneElement[] = [];
    if (!Array.isArray(incoming)) {
      return { accepted, newer };
    }
    for (const element of incoming) {
      if (!isElement(element)) {
        continue;
      }
      const existing = scene.elements.get(element.id);
      if (isNewer(element, existing)) {
        if (!existing && scene.elements.size >= MAX_ELEMENTS) {
          continue;
        }
        scene.elements.set(element.id, element);
        accepted.push(element);
      } else if (
        existing!.version !== element.version ||
        existing!.versionNonce !== element.versionNonce
      ) {
        newer.push(existing!);
      }
    }
    if (accepted.length) {
      this.touch(sceneId, scene, userId);
    }
    return { accepted, newer };
  }

  setAppState(sceneId: string, value: unknown, userId: string | null) {
    const scene = this.load(sceneId);
    const next = { ...scene.appState, ...pickAppState(value) };
    if (JSON.stringify(next) === JSON.stringify(scene.appState)) {
      return null;
    }
    scene.appState = next;
    this.touch(sceneId, scene, userId);
    return next;
  }

  /** gives elements without a drawing position one on top of the scene */
  appendIndices(sceneId: string, elements: SceneElement[]) {
    const existing = this.all(sceneId).filter((element) => element.index);
    const last = existing.length ? existing[existing.length - 1].index! : null;
    const keys = generateNKeysBetween(last, null, elements.length);
    return elements.map((element, i) => ({ ...element, index: keys[i] }));
  }

  private touch(sceneId: string, scene: LiveScene, userId: string | null) {
    scene.dirty = true;
    scene.updatedBy = userId ?? scene.updatedBy;
    scene.timer ??= setTimeout(() => this.flush(sceneId), SAVE_DELAY);
  }

  flush(sceneId: string) {
    const scene = this.live.get(sceneId);
    if (!scene) {
      return;
    }
    if (scene.timer) {
      clearTimeout(scene.timer);
      scene.timer = null;
    }
    if (!scene.dirty) {
      return;
    }
    const elements = [...scene.elements.values()].sort(byIndex);
    const searchText = elements
      .filter((element) => !element.isDeleted)
      .map((element) => element.originalText ?? element.text ?? element.name)
      .filter((value) => typeof value === "string")
      .join("\n")
      .slice(0, 100_000);
    this.db.run(
      `UPDATE scenes SET elements = ?, app_state = ?, search_text = ?,
        updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?`,
      JSON.stringify(elements),
      JSON.stringify(scene.appState),
      searchText,
      Date.now(),
      scene.updatedBy,
      sceneId,
    );
    scene.dirty = false;
    this.onSaved(sceneId);
  }

  flushAll() {
    for (const sceneId of this.live.keys()) {
      this.flush(sceneId);
    }
  }

  forget(sceneId: string) {
    const scene = this.live.get(sceneId);
    if (scene?.timer) {
      clearTimeout(scene.timer);
    }
    this.live.delete(sceneId);
  }

  private evictIdle() {
    const cutoff = Date.now() - IDLE_TTL;
    for (const [sceneId, scene] of this.live) {
      if (!scene.dirty && scene.lastUsed < cutoff) {
        this.live.delete(sceneId);
      }
    }
  }

  close() {
    clearInterval(this.sweeper);
    this.flushAll();
  }
}
