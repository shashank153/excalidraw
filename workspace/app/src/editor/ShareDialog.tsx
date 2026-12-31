import clsx from "clsx";
import { useState } from "react";

import { TrashIcon } from "@excalidraw/excalidraw/components/icons";

import { del, patch, post, useData } from "../api";
import { navigate } from "../router";
import {
  attempt,
  Button,
  copy,
  CopyField,
  Field,
  IconButton,
  Modal,
  Spinner,
  Toggle,
} from "../ui";

import type { Sharing } from "../api";

const TABS = {
  share: "Share scene",
  embed: "Embed link",
  present: "Share presentation",
};

const ShareDialog = ({
  sceneId,
  frames = [],
  onClose,
}: {
  sceneId: string;
  /** places in the scene a read-only link can open at */
  frames?: { id: string; name: string }[];
  onClose: () => void;
}) => {
  const [tab, setTab] = useState<keyof typeof TABS>("share");
  const url = `/api/scenes/${sceneId}`;
  const { data, error, reload } = useData<Sharing>(`${url}/sharing`);
  const change = async (action: () => Promise<unknown>) => {
    await attempt(action);
    await reload();
  };
  const set = (body: object) => change(() => patch(`${url}/sharing`, body));

  return (
    <Modal title="Share" wide onClose={onClose}>
      <div className="tabs" role="tablist">
        {(Object.keys(TABS) as (keyof typeof TABS)[]).map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={key === tab}
            className={clsx(key === tab && "is-active")}
            onClick={() => setTab(key)}
          >
            {TABS[key]}
          </button>
        ))}
      </div>
      {error && <p className="form-error">{error.message}</p>}
      {!data && !error && <Spinner />}
      {data?.disabled && (
        <p className="notice">
          An admin turned off sharing outside this workspace.
        </p>
      )}
      {data && !data.disabled && tab === "share" && (
        <div className="stack">
          <Toggle
            label="Shareable link collaboration"
            hint="Anyone with the link can open this scene, also without an account."
            checked={data.enabled}
            onChange={(enabled) => set({ enabled })}
          />
          {data.enabled && (
            <>
              <Field label="People with the link">
                <select
                  value={data.role}
                  onChange={(event) => set({ role: event.target.value })}
                >
                  <option value="view">Can view and comment</option>
                  <option value="edit">Can edit</option>
                </select>
              </Field>
              <Toggle
                label="Let them join voice hangouts"
                checked={data.calls}
                onChange={(calls) => set({ calls })}
              />
              <CopyField value={data.url!} />
              <small>
                Turning the link off and on again makes a new one. The old one
                stays off.
              </small>
            </>
          )}
        </div>
      )}
      {data && !data.disabled && tab === "embed" && (
        <div className="stack">
          <p>
            Read-only links show the scene as it is now, without comments or
            people. Use them on websites and in docs.
          </p>
          <form
            className="inline-form"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const values = Object.fromEntries(new FormData(form));
              void change(() =>
                post(`${url}/links`, {
                  ...values,
                  startElement: values.startElement || null,
                }),
              ).then(() => form.reset());
            }}
          >
            <Field label="Name">
              <input name="name" placeholder="Company wiki" maxLength={80} />
            </Field>
            <Field label="Theme">
              <select name="theme">
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </Field>
            {frames.length > 0 && (
              <Field label="Opens at">
                <select name="startElement">
                  <option value="">Whole scene</option>
                  {frames.map((frame) => (
                    <option key={frame.id} value={frame.id}>
                      {frame.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Button type="submit" variant="primary">
              Create link
            </Button>
          </form>
          {data.links.map((link) => (
            <div key={link.id} className="share-link">
              <Toggle
                label={link.name}
                hint={link.active ? "On" : "Off"}
                checked={!!link.active}
                onChange={(active) =>
                  change(() => patch(`${url}/links/${link.id}`, { active }))
                }
              />
              <div>
                <Button size="small" onClick={() => copy(link.url)}>
                  Copy link
                </Button>
                <Button
                  size="small"
                  onClick={() =>
                    copy(
                      `<iframe src="${link.url}?embed=1" width="800" height="600" style="border:0" allowfullscreen></iframe>`,
                      "Embed code",
                    )
                  }
                >
                  Copy embed code
                </Button>
                <IconButton
                  label={`Delete ${link.name}`}
                  onClick={() => change(() => del(`${url}/links/${link.id}`))}
                >
                  {TrashIcon}
                </IconButton>
              </div>
            </div>
          ))}
        </div>
      )}
      {data && !data.disabled && tab === "present" && (
        <div className="stack">
          <Toggle
            label="Public presentation link"
            hint="Anyone with the link can watch while someone presents this scene."
            checked={!!data.presentation}
            onChange={(presentation) => set({ presentation })}
          />
          {data.presentation && <CopyField value={data.presentation} />}
          <footer>
            <Button
              variant="primary"
              onClick={() => navigate(`/present/${sceneId}`)}
            >
              Start presentation
            </Button>
          </footer>
        </div>
      )}
    </Modal>
  );
};

export default ShareDialog;
