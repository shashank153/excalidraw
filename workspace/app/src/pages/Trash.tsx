import { useEffect } from "react";

import { deleteForever } from "../actions";
import { post, useData } from "../api";
import { attempt, Button, Empty, Spinner, timeAgo, toast } from "../ui";

import { Thumbnail } from "./SceneGrid";

import type { SceneCard, Workspace } from "../api";

const DAY = 24 * 3600 * 1000;

export const Trash = ({
  workspace,
  revision,
}: {
  workspace: Workspace;
  revision: number;
}) => {
  const { data: scenes, reload } = useData<SceneCard[]>(
    `/api/workspaces/${workspace.id}/scenes?trash=1`,
  );
  useEffect(() => {
    if (revision) {
      void reload();
    }
  }, [revision, reload]);

  if (!scenes) {
    return <Spinner />;
  }
  return (
    <div className="page__content">
      <header className="page__header">
        <h1>Trash</h1>
      </header>
      <p className="page__intro">
        Scenes stay here for 30 days, then they're deleted permanently.
      </p>
      <div className="grid">
        {scenes.map((scene) => {
          const left = Math.ceil(
            (scene.deleted_at! + 30 * DAY - Date.now()) / DAY,
          );
          return (
            <article key={scene.id} className="card">
              <div className="card__image">
                <Thumbnail scene={scene} />
                <time>{left === 1 ? "1 day left" : `${left} days left`}</time>
              </div>
              <footer>
                <div>
                  <b>{scene.name}</b>
                  <small>
                    {scene.collection_icon} {scene.collection_name} · deleted{" "}
                    {timeAgo(scene.deleted_at!)}
                  </small>
                </div>
              </footer>
              {workspace.role !== "viewer" && (
                <div className="card__actions">
                  <Button
                    size="small"
                    onClick={async () => {
                      if (
                        await attempt(() =>
                          post(`/api/scenes/${scene.id}/restore`),
                        )
                      ) {
                        toast(`"${scene.name}" restored`);
                        void reload();
                      }
                    }}
                  >
                    Restore
                  </Button>
                  <Button
                    size="small"
                    variant="danger"
                    onClick={async () =>
                      (await deleteForever(scene)) && reload()
                    }
                  >
                    Delete
                  </Button>
                </div>
              )}
            </article>
          );
        })}
      </div>
      {!scenes.length && <Empty title="The trash is empty" />}
    </div>
  );
};
