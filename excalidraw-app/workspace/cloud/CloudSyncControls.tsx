import React from "react";

import type { UseGoogleDriveResult } from "./useGoogleDrive";

const formatRelative = (ts: number | null): string | null => {
  if (!ts) {
    return null;
  }
  const seconds = Math.floor((Date.now() - ts) / 1000);
  if (seconds < 60) {
    return "just now";
  }
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    return `${m}m ago`;
  }
  const h = Math.floor(seconds / 3600);
  if (h < 24) {
    return `${h}h ago`;
  }
  return new Date(ts).toLocaleDateString();
};

export const CloudSyncControls: React.FC<{
  drive: UseGoogleDriveResult;
  onSave: () => void;
  onLoad: () => void;
}> = ({ drive, onSave, onLoad }) => {
  if (!drive.configured) {
    return null;
  }

  const busy = drive.status !== "idle";
  const lastSavedLabel = formatRelative(drive.lastSavedAt);

  return (
    <div className="dashboard__cloud">
      {drive.signedIn ? (
        <>
          <button
            type="button"
            className="dashboard__cloud-button dashboard__cloud-button--primary"
            onClick={onSave}
            disabled={busy}
          >
            {drive.status === "saving" ? "Saving…" : "Save to Drive"}
          </button>
          <button
            type="button"
            className="dashboard__cloud-button"
            onClick={onLoad}
            disabled={busy}
            title="Replace local workspace with the version saved in Drive"
          >
            {drive.status === "loading" ? "Loading…" : "Load from Drive"}
          </button>
          <button
            type="button"
            className="dashboard__cloud-link"
            onClick={() => void drive.signOut()}
            disabled={busy}
          >
            Disconnect
          </button>
          {lastSavedLabel && (
            <span className="dashboard__cloud-status">
              Last sync {lastSavedLabel}
            </span>
          )}
        </>
      ) : (
        <button
          type="button"
          className="dashboard__cloud-button dashboard__cloud-button--primary"
          onClick={() => void drive.signIn()}
          disabled={busy}
        >
          Connect Google Drive
        </button>
      )}
      {drive.error && (
        <span
          className="dashboard__cloud-error"
          role="alert"
          onClick={drive.clearError}
          title="Click to dismiss"
        >
          {drive.error}
        </span>
      )}
    </div>
  );
};
