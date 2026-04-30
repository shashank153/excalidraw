// Thin wrapper around Google Identity Services (GIS) for OAuth2 access
// tokens with the `drive.file` scope. We don't use gapi.client — direct
// fetch calls against the Drive REST API are smaller and more predictable.

const GIS_SCRIPT_SRC = "https://accounts.google.com/gsi/client";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

const PREVIOUSLY_AUTHED_KEY = "excalidraw-workspace-drive-authed";

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: TokenClientConfig) => TokenClient;
          revoke: (token: string, callback?: () => void) => void;
        };
      };
    };
  }
}

type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

type TokenClientConfig = {
  client_id: string;
  scope: string;
  prompt?: string;
  callback: (response: TokenResponse) => void;
  error_callback?: (error: { type?: string; message?: string }) => void;
};

type TokenClient = {
  requestAccessToken: (overrides?: { prompt?: string }) => void;
};

let scriptPromise: Promise<void> | null = null;

const loadGoogleScript = (): Promise<void> => {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("window is undefined"));
  }
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (scriptPromise) {
    return scriptPromise;
  }
  scriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_SRC}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () =>
        reject(new Error("Failed to load Google Identity Services")),
      );
      return;
    }
    const script = document.createElement("script");
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", () => resolve());
    script.addEventListener("error", () =>
      reject(new Error("Failed to load Google Identity Services")),
    );
    document.head.appendChild(script);
  });
  return scriptPromise;
};

export const isDriveConfigured = (): boolean =>
  Boolean(import.meta.env.VITE_APP_GOOGLE_DRIVE_CLIENT_ID);

export const hasPreviouslyAuthed = (): boolean => {
  try {
    return localStorage.getItem(PREVIOUSLY_AUTHED_KEY) === "1";
  } catch {
    return false;
  }
};

const setPreviouslyAuthed = (value: boolean) => {
  try {
    if (value) {
      localStorage.setItem(PREVIOUSLY_AUTHED_KEY, "1");
    } else {
      localStorage.removeItem(PREVIOUSLY_AUTHED_KEY);
    }
  } catch {
    // ignore
  }
};

type TokenState = {
  accessToken: string;
  expiresAt: number;
};

let currentToken: TokenState | null = null;
let tokenClient: TokenClient | null = null;

const getClientId = (): string => {
  const id = import.meta.env.VITE_APP_GOOGLE_DRIVE_CLIENT_ID;
  if (!id) {
    throw new Error(
      "VITE_APP_GOOGLE_DRIVE_CLIENT_ID is not set; cannot use Google Drive sync",
    );
  }
  return id;
};

const ensureTokenClient = async (): Promise<TokenClient> => {
  if (tokenClient) {
    return tokenClient;
  }
  await loadGoogleScript();
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error("Google Identity Services failed to initialize");
  }
  tokenClient = oauth2.initTokenClient({
    client_id: getClientId(),
    scope: DRIVE_SCOPE,
    callback: () => {
      // Replaced per-call below.
    },
  });
  return tokenClient;
};

const requestToken = (
  client: TokenClient,
  prompt: "" | "consent",
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    // Each requestAccessToken can override callback / error_callback by
    // mutating the underlying client. GIS docs recommend reassigning the
    // callback before each request.
    (
      client as TokenClient & {
        callback?: (response: TokenResponse) => void;
        error_callback?: (error: { type?: string; message?: string }) => void;
      }
    ).callback = (response) => {
      if (response.error) {
        reject(
          new Error(
            response.error_description || response.error || "OAuth failed",
          ),
        );
        return;
      }
      if (!response.access_token) {
        reject(new Error("No access token returned"));
        return;
      }
      const expiresInSec = response.expires_in ?? 3600;
      currentToken = {
        accessToken: response.access_token,
        // 60s safety margin so we re-auth a touch early.
        expiresAt: Date.now() + (expiresInSec - 60) * 1000,
      };
      setPreviouslyAuthed(true);
      resolve(response.access_token);
    };
    (
      client as TokenClient & {
        callback?: (response: TokenResponse) => void;
        error_callback?: (error: { type?: string; message?: string }) => void;
      }
    ).error_callback = (error) => {
      reject(new Error(error?.message || "OAuth error"));
    };
    client.requestAccessToken({ prompt });
  });

export const signIn = async (): Promise<string> => {
  const client = await ensureTokenClient();
  return requestToken(client, "consent");
};

export const trySilentSignIn = async (): Promise<string | null> => {
  if (!hasPreviouslyAuthed()) {
    return null;
  }
  try {
    const client = await ensureTokenClient();
    return await requestToken(client, "");
  } catch {
    return null;
  }
};

export const getValidAccessToken = async (): Promise<string> => {
  if (currentToken && currentToken.expiresAt > Date.now()) {
    return currentToken.accessToken;
  }
  // No live token — try silent first, fall back to consent prompt.
  const silent = await trySilentSignIn();
  if (silent) {
    return silent;
  }
  return signIn();
};

export const peekAccessToken = (): string | null =>
  currentToken && currentToken.expiresAt > Date.now()
    ? currentToken.accessToken
    : null;

export const signOut = async (): Promise<void> => {
  const token = currentToken?.accessToken;
  currentToken = null;
  setPreviouslyAuthed(false);
  if (!token) {
    return;
  }
  await loadGoogleScript().catch(() => {});
  window.google?.accounts?.oauth2?.revoke?.(token);
};
