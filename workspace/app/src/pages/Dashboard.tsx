import { useEffect } from "react";

import {
  microphoneIcon,
  PlusIcon,
} from "@excalidraw/excalidraw/components/icons";

import { createScene } from "../actions";
import { useData } from "../api";
import { Link } from "../router";
import { Avatar, Button, Empty, Spinner } from "../ui";

import { SceneGrid } from "./SceneGrid";

import type { Home, SceneCard, Workspace } from "../api";

export const Dashboard = ({
  workspace,
  revision,
}: {
  workspace: Workspace;
  revision: number;
}) => {
  const { data: home, reload } = useData<Home>(
    `/api/workspaces/${workspace.id}/home`,
  );
  useEffect(() => {
    if (revision) {
      void reload();
    }
  }, [revision, reload]);

  if (!home) {
    return <Spinner />;
  }
  const section = (title: string, scenes: SceneCard[]) =>
    scenes.length > 0 && (
      <section>
        <h2>{title}</h2>
        <SceneGrid
          workspace={workspace}
          scenes={scenes}
          onChanged={reload}
          showCollection
        />
      </section>
    );
  const isEmpty =
    !home.modified.length && !home.visited.length && !home.team.length;

  return (
    <div className="page__content">
      <header className="page__header">
        <h1>Dashboard</h1>
        {workspace.role !== "viewer" && (
          <Button
            variant="primary"
            icon={PlusIcon}
            onClick={() => createScene(workspace.id, null)}
          >
            Create scene
          </Button>
        )}
      </header>
      {home.hangouts.length > 0 && (
        <section>
          <h2>Active voice hangouts</h2>
          <div className="hangouts">
            {home.hangouts.map((hangout) => (
              <Link
                key={hangout.id}
                to={`/s/${hangout.id}`}
                className="hangout"
              >
                <span className="hangout__chip">{microphoneIcon} Hangout</span>
                <b>{hangout.name}</b>
                <span className="avatars">
                  {hangout.people.map((person, i) => (
                    <Avatar key={i} person={person} size={26} />
                  ))}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {section("Recently modified by you", home.modified)}
      {section("Recently visited by you", home.visited)}
      {section("Recently modified by the team", home.team)}
      {isEmpty && (
        <Empty title="Nothing here yet">
          <p>
            Scenes you create start out private. Move them to a collection to
            work on them with your team.
          </p>
        </Empty>
      )}
    </div>
  );
};
