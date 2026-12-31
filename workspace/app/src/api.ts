import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

import type { Socket } from "socket.io-client";

export type Role = "admin" | "member" | "viewer";
export type SceneRole = "edit" | "view";

export type Me = {
  user: {
    id: string;
    name: string;
    email: string;
    color: string;
    totpEnabled: boolean;
    preferences: {
      theme?: "light" | "dark" | "system";
      home?: "dashboard" | "private";
      sort?: SortOrder;
    };
  };
  workspaces: { id: string; name: string; role: Role }[];
  unread: number;
};

export type SortOrder = "modified" | "created" | "name";

export type Collection = {
  id: string;
  name: string;
  icon: string;
  private: 0 | 1;
  scenes: number;
};

export type Member = {
  id: string;
  name: string;
  email: string;
  color: string;
  role: Role;
  joined_at: number;
};

export type Workspace = {
  id: string;
  name: string;
  role: Role;
  settings: {
    sharingDisabled?: boolean;
    personalKeysEnabled?: boolean;
    aiEnabled?: boolean;
    aiProvider?: string;
    aiModel?: string;
    aiDailyLimit?: number;
    hasAiKey: boolean;
    serverHasGeminiKey: boolean;
    aiReady: boolean;
  };
  collections: Collection[];
  members: Member[];
};

export type SceneCard = {
  id: string;
  name: string;
  collection_id: string;
  collection_name: string;
  collection_icon: string;
  created_at: number;
  updated_at: number;
  thumbnail_at: number | null;
  deleted_at: number | null;
  author: string;
  pinned: 0 | 1;
  private: 0 | 1;
  shared: 0 | 1;
};

export type Person = { id: string | null; name: string; color: string };

export type Home = {
  hangouts: { id: string; name: string; people: Person[] }[];
  modified: SceneCard[];
  visited: SceneCard[];
  team: SceneCard[];
};

export type Sharing = {
  disabled: boolean;
  enabled: boolean;
  url: string | null;
  role: SceneRole;
  calls: boolean;
  presentation: string | null;
  links: {
    id: string;
    name: string;
    url: string;
    active: 0 | 1;
    start_element: string | null;
    theme: "light" | "dark";
  }[];
};

export type ThreadComment = {
  id: string;
  user_id: string | null;
  author_name: string;
  color: string | null;
  body: string;
  created_at: number;
  edited_at: number | null;
  reactions: { user_id: string; emoji: string }[];
};

export type Thread = {
  id: string;
  /** with an element, x and y are relative to its top left corner */
  element_id: string | null;
  x: number;
  y: number;
  created_at: number;
  resolved_at: number | null;
  comments: ThreadComment[];
};

export type Notification = {
  id: string;
  kind: "mention" | "reply";
  actor_name: string;
  excerpt: string;
  scene_id: string;
  scene_name: string;
  thread_id: string;
  created_at: number;
  read_at: number | null;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** lets people without an account use a scene they have the share link of */
let shareToken: string | null = null;
export const setShareToken = (token: string | null) => {
  shareToken = token;
};

export const request = async <T = { ok: true }>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  { keepalive = false } = {},
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      keepalive,
      headers: {
        ...(method !== "GET" && { "Content-Type": "application/json" }),
        ...(shareToken && { "X-Share-Token": shareToken }),
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error ?? "Something went wrong. Try again.",
      data?.code,
    );
  }
  return data;
};

export const get = <T>(url: string) => request<T>("GET", url);
export const post = <T = { ok: true }>(url: string, body?: unknown) =>
  request<T>("POST", url, body);
export const put = <T = { ok: true }>(url: string, body?: unknown) =>
  request<T>("PUT", url, body);
export const patch = <T = { ok: true }>(url: string, body?: unknown) =>
  request<T>("PATCH", url, body);
export const del = <T = { ok: true }>(url: string, body?: unknown) =>
  request<T>("DELETE", url, body);

export const connect = (auth: Record<string, unknown>): Socket =>
  io({ path: "/socket", transports: ["websocket"], auth, forceNew: true });

/** loads data, and loads it again on `reload` while showing what it has */
export const useData = <T>(url: string | null) => {
  const [state, setState] = useState<{
    url: string | null;
    data: T | null;
    error: ApiError | null;
  }>({ url, data: null, error: null });
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!url) {
      return;
    }
    const call = ++latest.current;
    try {
      const data = await get<T>(url);
      if (call === latest.current) {
        setState({ url, data, error: null });
      }
    } catch (error: any) {
      if (call === latest.current) {
        setState((prev) => ({
          url,
          data: prev.url === url ? prev.data : null,
          error,
        }));
      }
    }
  }, [url]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const current = state.url === url;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    reload,
  };
};
