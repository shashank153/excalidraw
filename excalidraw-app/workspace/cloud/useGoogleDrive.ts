import { useCallback, useEffect, useRef, useState } from "react";

import { loadWorkspaceFromDrive, saveWorkspaceToDrive } from "./cloudSync";
import {
  hasPreviouslyAuthed,
  isDriveConfigured,
  peekAccessToken,
  signIn,
  signOut,
  trySilentSignIn,
} from "./googleAuth";

import type { CloudLoadResult, CloudSaveResult } from "./cloudSync";
import type { WorkspaceState } from "../types";

export type DriveStatus = "idle" | "saving" | "loading";

export type UseGoogleDriveResult = {
  configured: boolean;
  signedIn: boolean;
  status: DriveStatus;
  error: string | null;
  lastSavedAt: number | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  save: (workspaceState: WorkspaceState) => Promise<CloudSaveResult | null>;
  load: () => Promise<CloudLoadResult | null>;
  clearError: () => void;
};

export const useGoogleDrive = (): UseGoogleDriveResult => {
  const configured = isDriveConfigured();
  const [signedIn, setSignedIn] = useState<boolean>(
    () => configured && peekAccessToken() !== null,
  );
  const [status, setStatus] = useState<DriveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  // Attempt silent sign-in once on mount if the user authed before, so the
  // controls render in their signed-in state without forcing a popup.
  const attemptedSilentRef = useRef(false);
  useEffect(() => {
    if (!configured || attemptedSilentRef.current) {
      return;
    }
    attemptedSilentRef.current = true;
    if (!hasPreviouslyAuthed()) {
      return;
    }
    let cancelled = false;
    trySilentSignIn().then((token) => {
      if (!cancelled && token) {
        setSignedIn(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [configured]);

  const handleSignIn = useCallback(async () => {
    setError(null);
    try {
      await signIn();
      setSignedIn(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setError(null);
    try {
      await signOut();
    } finally {
      setSignedIn(false);
    }
  }, []);

  const save = useCallback(
    async (workspaceState: WorkspaceState) => {
      if (!configured) {
        return null;
      }
      setError(null);
      setStatus("saving");
      try {
        const result = await saveWorkspaceToDrive(workspaceState);
        setSignedIn(true);
        setLastSavedAt(Date.now());
        return result;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        return null;
      } finally {
        setStatus("idle");
      }
    },
    [configured],
  );

  const load = useCallback(async () => {
    if (!configured) {
      return null;
    }
    setError(null);
    setStatus("loading");
    try {
      const result = await loadWorkspaceFromDrive();
      setSignedIn(true);
      if (result) {
        setLastSavedAt(Date.now());
      }
      return result;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      return null;
    } finally {
      setStatus("idle");
    }
  }, [configured]);

  const clearError = useCallback(() => setError(null), []);

  return {
    configured,
    signedIn,
    status,
    error,
    lastSavedAt,
    signIn: handleSignIn,
    signOut: handleSignOut,
    save,
    load,
    clearError,
  };
};
