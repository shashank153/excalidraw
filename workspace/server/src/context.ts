import path from "node:path";

import { decrypt, encrypt, forbidden, id, notFound, sha256 } from "./util.ts";

import type { Config } from "./config.ts";
import type { Db, Row } from "./db.ts";
import type { SceneStore } from "./scenes.ts";

export type Role = "admin" | "member" | "viewer";
export type SceneRole = "edit" | "view";
export type User = {
  id: string;
  email: string;
  name: string;
  color: string;
  preferences: Row;
  totpEnabled: boolean;
};

export type WorkspaceSettings = {
  sharingDisabled?: boolean;
  personalKeysEnabled?: boolean;
  aiEnabled?: boolean;
  aiProvider?: string;
  aiModel?: string;
  aiKey?: string;
  aiDailyLimit?: number;
};

/** what the REST side tells the people who are connected right now */
export type Hub = {
  workspaceChanged: (workspaceId: string) => void;
  notify: (userId: string) => void;
  commentsChanged: (sceneId: string) => void;
  sceneElements: (sceneId: string, elements: unknown[]) => void;
  sceneRenamed: (sceneId: string, name: string) => void;
  /** disconnects whoever no longer has access */
  recheckAccess: () => void;
  /** the scene a phone with this code is the remote for */
  remoteScene: (code: string) => string | null;
  hangouts: () => Map<string, { id: string; name: string; color: string }[]>;
};

export type Actor = {
  user: User | null;
  shareToken?: string | null;
};

export type SceneAccess = {
  scene: Row;
  role: SceneRole;
  via: "member" | "share";
};

export type Context = ReturnType<typeof createContext>;

export const createContext = (config: Config, db: Db, scenes: SceneStore) => {
  const membership = (userId: string, workspaceId: string) =>
    db.get<{ role: Role }>(
      "SELECT role FROM members WHERE workspace_id = ? AND user_id = ?",
      workspaceId,
      userId,
    )?.role;

  const settings = (workspaceId: string): WorkspaceSettings => {
    const row = db.get<{ settings: string }>(
      "SELECT settings FROM workspaces WHERE id = ?",
      workspaceId,
    );
    return row ? JSON.parse(row.settings) : {};
  };

  /** the user's role; refuses people who aren't in the workspace */
  const requireMember = (
    user: User,
    workspaceId: string,
    allowed: readonly Role[] = ["admin", "member", "viewer"],
  ): Role => {
    const role = membership(user.id, workspaceId);
    if (!role) {
      throw notFound("Workspace");
    }
    if (!allowed.includes(role)) {
      throw forbidden("Your role in this workspace doesn't allow that");
    }
    return role;
  };

  const findScene = (sceneId: string, { trashed = false } = {}) =>
    db.get(
      `SELECT s.id, s.workspace_id, s.collection_id, s.name, s.created_by,
        s.created_at, s.updated_at, s.updated_by, s.deleted_at, s.thumbnail_at,
        s.share_token, s.share_role, s.share_calls, s.presentation_token,
        c.owner_id
      FROM scenes s JOIN collections c ON c.id = s.collection_id
      WHERE s.id = ? ${trashed ? "" : "AND s.deleted_at IS NULL"}`,
      sceneId,
    );

  const accessTo = (
    scene: Row | undefined,
    { user, shareToken }: Actor,
  ): SceneAccess | null => {
    if (!scene) {
      return null;
    }
    let access: SceneAccess | null = null;
    if (user) {
      const role = membership(user.id, scene.workspace_id);
      if (role && (!scene.owner_id || scene.owner_id === user.id)) {
        access = {
          scene,
          role: role === "viewer" ? "view" : "edit",
          via: "member",
        };
      }
    }
    if (
      access?.role !== "edit" &&
      shareToken &&
      scene.share_token === shareToken &&
      !settings(scene.workspace_id).sharingDisabled
    ) {
      access =
        access && scene.share_role === "view"
          ? access
          : { scene, role: scene.share_role, via: access?.via ?? "share" };
    }
    return access;
  };

  /** answers "not found" rather than "no access", so ids can't be probed */
  const requireScene = (
    sceneId: string,
    actor: Actor,
    {
      edit = false,
      member = false,
      trashed = false,
    }: { edit?: boolean; member?: boolean; trashed?: boolean } = {},
  ): SceneAccess => {
    const access = accessTo(findScene(sceneId, { trashed }), actor);
    if (!access || (member && access.via !== "member")) {
      throw notFound("Scene");
    }
    if (edit && access.role !== "edit") {
      throw forbidden("You can view this scene, but not change it");
    }
    return access;
  };

  /** a collection the user can see, and put scenes into when `edit` is set */
  const requireCollection = (
    collectionId: string,
    user: User,
    { edit = false }: { edit?: boolean } = {},
  ) => {
    const collection = db.get(
      "SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL",
      collectionId,
    );
    const role = collection && membership(user.id, collection.workspace_id);
    if (
      !collection ||
      !role ||
      (collection.owner_id && collection.owner_id !== user.id)
    ) {
      throw notFound("Collection");
    }
    if (edit && role === "viewer") {
      throw forbidden("Your role in this workspace doesn't allow that");
    }
    return collection;
  };

  const privateCollection = (workspaceId: string, userId: string): string => {
    const found = db.get<{ id: string }>(
      "SELECT id FROM collections WHERE workspace_id = ? AND owner_id = ?",
      workspaceId,
      userId,
    );
    if (found) {
      return found.id;
    }
    const collectionId = id();
    db.run(
      `INSERT INTO collections (id, workspace_id, name, owner_id, created_at)
        VALUES (?, ?, 'Private', ?, ?)`,
      collectionId,
      workspaceId,
      userId,
      Date.now(),
    );
    return collectionId;
  };

  const addMember = (workspaceId: string, userId: string, role: Role) =>
    db.tx(() => {
      db.run(
        `INSERT OR IGNORE INTO members (workspace_id, user_id, role, joined_at)
          VALUES (?, ?, ?, ?)`,
        workspaceId,
        userId,
        role,
        Date.now(),
      );
      privateCollection(workspaceId, userId);
    });

  const createWorkspace = (name: string, userId: string) =>
    db.tx(() => {
      const workspaceId = id();
      db.run(
        "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)",
        workspaceId,
        name,
        Date.now(),
      );
      addMember(workspaceId, userId, "admin");
      db.run(
        `INSERT INTO collections (id, workspace_id, name, icon, position, created_at)
          VALUES (?, ?, 'Main', '🚩', 1, ?)`,
        id(),
        workspaceId,
        Date.now(),
      );
      return workspaceId;
    });

  const createScene = (input: {
    workspaceId: string;
    collectionId: string;
    name: string;
    userId: string | null;
    elements?: unknown;
    appState?: unknown;
  }) => {
    const sceneId = id();
    const now = Date.now();
    db.run(
      `INSERT INTO scenes (id, workspace_id, collection_id, name, created_by,
        created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      sceneId,
      input.workspaceId,
      input.collectionId,
      input.name,
      input.userId,
      now,
      input.userId,
      now,
    );
    if (input.elements) {
      scenes.apply(sceneId, input.elements, input.userId);
    }
    if (input.appState) {
      scenes.setAppState(sceneId, input.appState, input.userId);
    }
    scenes.flush(sceneId);
    return sceneId;
  };

  const log = (
    workspaceId: string,
    actor: string,
    action: string,
    target = "",
  ) => {
    db.run(
      `INSERT INTO logs (id, workspace_id, actor, action, target, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      id(),
      workspaceId,
      actor,
      action,
      target,
      Date.now(),
    );
  };

  /** ids come from clients, so they never become part of a path directly */
  const blobPath = (...parts: string[]) =>
    path.join(config.dataDir, "files", sha256(parts.join("\n")));

  return {
    config,
    db,
    scenes,
    hub: {
      workspaceChanged: () => {},
      notify: () => {},
      commentsChanged: () => {},
      sceneElements: () => {},
      sceneRenamed: () => {},
      recheckAccess: () => {},
      remoteScene: () => null,
      hangouts: () => new Map(),
    } as Hub,
    membership,
    settings,
    requireMember,
    findScene,
    accessTo,
    requireScene,
    requireCollection,
    privateCollection,
    addMember,
    createWorkspace,
    createScene,
    log,
    blobPath,
    seal: (value: string) => encrypt(config.secret, value),
    unseal: (value: string) => decrypt(config.secret, value),
  };
};
