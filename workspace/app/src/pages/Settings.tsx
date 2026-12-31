import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { renderSVG } from "uqr";

import { importScenes, pickFiles } from "../actions";
import { del, get, patch, post, useData } from "../api";
import { Link, navigate } from "../router";
import { useSession } from "../session";
import {
  attempt,
  Avatar,
  Button,
  confirm,
  CopyField,
  Field,
  formatTime,
  Modal,
  prompt,
  Spinner,
  toast,
  Toggle,
} from "../ui";

import { SORT_LABELS } from "./Collection";

import type { FormEvent, ReactNode } from "react";
import type { Role, SceneCard, Workspace } from "../api";

type PanelProps = {
  workspace: Workspace;
  reload: () => Promise<void>;
  revision: number;
};

const Section = ({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) => (
  <section className="settings__section">
    {title && <h2>{title}</h2>}
    {children}
  </section>
);

const save = async (action: () => Promise<unknown>, message = "Saved") => {
  const done = await attempt(action);
  if (done) {
    toast(message);
  }
  return done;
};

const formValues = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<
    string,
    string
  >;
};

const General = ({ workspace, reload }: PanelProps) => {
  const { me } = useSession();
  const url = `/api/workspaces/${workspace.id}`;
  const isAdmin = workspace.role === "admin";
  const set = (settings: Partial<Workspace["settings"]>) =>
    save(() => patch(url, { settings })).then(reload);
  return (
    <>
      <Section title="Workspace">
        <form
          key={workspace.name}
          className="inline-form"
          onSubmit={(event) => {
            const { name } = formValues(event);
            void save(() => patch(url, { name })).then(() =>
              window.location.reload(),
            );
          }}
        >
          <Field label="Name">
            <input
              name="name"
              defaultValue={workspace.name}
              disabled={!isAdmin}
              maxLength={80}
              required
            />
          </Field>
          {isAdmin && (
            <Button type="submit" variant="primary">
              Save
            </Button>
          )}
        </form>
      </Section>
      <Section title="Sharing">
        <Toggle
          label="Allow sharing outside the workspace"
          hint="When off, share links, read-only links and presentation links stop working, including those already sent."
          checked={!workspace.settings.sharingDisabled}
          disabled={!isAdmin}
          onChange={(on) => set({ sharingDisabled: !on })}
        />
      </Section>
      <Section title="Leave or delete">
        <Button
          onClick={async () => {
            const sure = await confirm({
              title: `Leave ${workspace.name}?`,
              text: "You'll need a new invite to come back. Your private scenes are kept, and only you can open them.",
              confirm: "Leave",
              danger: true,
            });
            if (
              sure &&
              (await attempt(() => del(`${url}/members/${me.user.id}`)))
            ) {
              window.location.href = "/";
            }
          }}
        >
          Leave workspace
        </Button>
        {isAdmin && (
          <Button
            variant="danger"
            onClick={async () => {
              const name = await prompt({
                title: "Delete this workspace?",
                text: "All its scenes, comments and images are deleted for everyone, right away. This can't be undone.",
                label: `Type "${workspace.name}" to confirm`,
                confirm: "Delete workspace",
                danger: true,
              });
              if (name && (await attempt(() => del(url, { confirm: name })))) {
                window.location.href = "/";
              }
            }}
          >
            Delete workspace
          </Button>
        )}
      </Section>
    </>
  );
};

const ROLE_HINTS: Record<Role, string> = {
  admin: "Manages people and settings",
  member: "Creates and edits scenes",
  viewer: "Can look and comment",
};

const RoleSelect = ({
  value,
  onChange,
  disabled,
  label,
}: {
  value: Role;
  onChange: (role: Role) => void;
  disabled?: boolean;
  label: string;
}) => (
  <select
    aria-label={label}
    title={ROLE_HINTS[value]}
    value={value}
    disabled={disabled}
    onChange={(event) => onChange(event.target.value as Role)}
  >
    <option value="admin">Admin</option>
    <option value="member">Member</option>
    <option value="viewer">Viewer</option>
  </select>
);

type Invite = {
  id: string;
  email: string | null;
  role: Role;
  url: string;
  expires_at: number;
};

const Team = ({ workspace, reload }: PanelProps) => {
  const { me } = useSession();
  const url = `/api/workspaces/${workspace.id}`;
  const isAdmin = workspace.role === "admin";
  const invites = useData<Invite[]>(isAdmin ? `${url}/invites` : null);
  const [role, setRole] = useState<Role>("member");
  const [link, setLink] = useState<{ title: string; url: string } | null>(null);

  return (
    <>
      {isAdmin && (
        <Section title="Invite people">
          <form
            className="inline-form"
            onSubmit={async (event) => {
              const form = event.currentTarget;
              const { email } = formValues(event);
              const created = await attempt(() =>
                post<{ url: string }>(`${url}/invites`, { email, role }),
              );
              if (created) {
                form.reset();
                setLink({ title: "Invite link", url: created.url });
                await invites.reload();
              }
            }}
          >
            <Field label="Email" hint="Leave empty for a link anyone can use">
              <input name="email" type="email" placeholder="name@company.com" />
            </Field>
            <Field label="Role" hint={ROLE_HINTS[role]}>
              <RoleSelect label="Role" value={role} onChange={setRole} />
            </Field>
            <Button type="submit" variant="primary">
              Create invite
            </Button>
          </form>
          {!!invites.data?.length && (
            <table>
              <tbody>
                {invites.data.map((invite) => (
                  <tr key={invite.id}>
                    <td>{invite.email ?? "Anyone with the link"}</td>
                    <td>{invite.role}</td>
                    <td>until {formatTime(invite.expires_at)}</td>
                    <td className="table__actions">
                      <Button
                        size="small"
                        onClick={() =>
                          setLink({ title: "Invite link", url: invite.url })
                        }
                      >
                        Show link
                      </Button>
                      <Button
                        size="small"
                        variant="danger"
                        onClick={async () => {
                          await save(
                            () => del(`${url}/invites/${invite.id}`),
                            "Invite revoked",
                          );
                          await invites.reload();
                        }}
                      >
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}
      <Section title={`Members (${workspace.members.length})`}>
        <table>
          <tbody>
            {workspace.members.map((member) => (
              <tr key={member.id}>
                <td>
                  <span className="person">
                    <Avatar person={member} />
                    <span>
                      <b>
                        {member.name}
                        {member.id === me.user.id && " (you)"}
                      </b>
                      <small>{member.email}</small>
                    </span>
                  </span>
                </td>
                <td>
                  <RoleSelect
                    label={`Role of ${member.name}`}
                    value={member.role}
                    disabled={!isAdmin}
                    onChange={async (next) => {
                      await save(() =>
                        patch(`${url}/members/${member.id}`, { role: next }),
                      );
                      await reload();
                    }}
                  />
                </td>
                <td className="table__actions">
                  {isAdmin && member.id !== me.user.id && (
                    <>
                      <Button
                        size="small"
                        onClick={async () => {
                          const created = await attempt(() =>
                            post<{ url: string }>(
                              `${url}/members/${member.id}/reset-link`,
                            ),
                          );
                          if (created) {
                            setLink({
                              title: `Password reset link for ${member.name}`,
                              url: created.url,
                            });
                          }
                        }}
                      >
                        Reset password
                      </Button>
                      <Button
                        size="small"
                        variant="danger"
                        onClick={async () => {
                          const sure = await confirm({
                            title: `Remove ${member.name}?`,
                            text: "They lose access right away. Scenes they made in shared collections stay.",
                            confirm: "Remove",
                            danger: true,
                          });
                          if (sure) {
                            await save(
                              () => del(`${url}/members/${member.id}`),
                              `${member.name} removed`,
                            );
                            await reload();
                          }
                        }}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      {link && (
        <Modal title={link.title} onClose={() => setLink(null)}>
          <p>
            Send this link yourself, as this server doesn't send email. Treat it
            like a password.
          </p>
          <CopyField value={link.url} />
        </Modal>
      )}
    </>
  );
};

type ApiKey = {
  id: string;
  name: string;
  hint: string;
  permission: "read" | "full";
  user_id: string | null;
  user_name: string | null;
  created_at: number;
  expires_at: number | null;
  last_used_at: number | null;
};

const Keys = ({
  workspace,
  reload,
  personal,
}: PanelProps & { personal: boolean }) => {
  const { me } = useSession();
  const url = `/api/workspaces/${workspace.id}/keys`;
  const keys = useData<ApiKey[]>(url);
  const [created, setCreated] = useState<string | null>(null);
  const isAdmin = workspace.role === "admin";
  const allowed = personal ? !!workspace.settings.personalKeysEnabled : isAdmin;
  const shown = keys.data?.filter((key) =>
    personal ? key.user_id === me.user.id : isAdmin,
  );
  const origin = window.location.origin;

  return (
    <>
      <Section title={personal ? "Personal MCP / API keys" : "MCP / API keys"}>
        <p className="muted">
          {personal
            ? "Personal keys act as you, private scenes included."
            : "Workspace keys can use every shared collection, but no private ones."}
        </p>
        {!personal && isAdmin && (
          <Toggle
            label="Members can create personal keys"
            hint="Turning this off stops existing personal keys too."
            checked={!!workspace.settings.personalKeysEnabled}
            onChange={async (personalKeysEnabled) => {
              await save(() =>
                patch(`/api/workspaces/${workspace.id}`, {
                  settings: { personalKeysEnabled },
                }),
              );
              await reload();
            }}
          />
        )}
        {allowed ? (
          <form
            className="inline-form"
            onSubmit={async (event) => {
              const form = event.currentTarget;
              const values = formValues(event);
              const result = await attempt(() =>
                post<{ key: string }>(url, {
                  ...values,
                  kind: personal ? "personal" : "workspace",
                }),
              );
              if (result) {
                form.reset();
                setCreated(result.key);
                await keys.reload();
              }
            }}
          >
            <Field label="Name">
              <input name="name" required maxLength={80} placeholder="CI bot" />
            </Field>
            <Field label="Permission">
              <select name="permission" defaultValue="read">
                <option value="read">Read only</option>
                <option value="full">Read and write</option>
              </select>
            </Field>
            <Field label="Expires">
              <select name="expiresInDays" defaultValue="90">
                <option value="30">In 30 days</option>
                <option value="90">In 90 days</option>
                <option value="365">In a year</option>
                <option value="0">Never</option>
              </select>
            </Field>
            <Button type="submit" variant="primary">
              Create key
            </Button>
          </form>
        ) : (
          <p>
            {personal
              ? "An admin has to turn on personal keys first."
              : "Only admins can manage workspace keys."}
          </p>
        )}
        {!!shown?.length && (
          <table>
            <tbody>
              {shown.map((key) => (
                <tr key={key.id}>
                  <td>
                    <b>{key.name}</b>
                    <small>
                      <code>{key.hint}</code>{" "}
                      {!personal && key.user_name && `· ${key.user_name}'s key`}
                    </small>
                  </td>
                  <td>
                    {key.permission === "full" ? "Read and write" : "Read only"}
                  </td>
                  <td>
                    <small>
                      {key.expires_at
                        ? `expires ${formatTime(key.expires_at)}`
                        : "never expires"}
                      <br />
                      {key.last_used_at
                        ? `last used ${formatTime(key.last_used_at)}`
                        : "never used"}
                    </small>
                  </td>
                  <td className="table__actions">
                    <Button
                      size="small"
                      variant="danger"
                      onClick={async () => {
                        const sure = await confirm({
                          title: `Delete "${key.name}"?`,
                          text: "Whatever uses this key stops working right away.",
                          confirm: "Delete key",
                          danger: true,
                        });
                        if (sure) {
                          await save(
                            () => del(`${url}/${key.id}`),
                            "Key deleted",
                          );
                          await keys.reload();
                        }
                      }}
                    >
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
      <Section title="How to use a key">
        <p>
          Let an AI assistant that supports MCP read and draw scenes, for
          example Claude Code:
        </p>
        <pre>
          {`claude mcp add --transport http team-canvas ${origin}/mcp \\\n  --header "Authorization: Bearer YOUR_KEY"`}
        </pre>
        <p>Or call the REST API:</p>
        <pre>
          {`curl ${origin}/api/v1/scenes \\\n  -H "Authorization: Bearer YOUR_KEY"`}
        </pre>
      </Section>
      {created && (
        <Modal title="Your new key" onClose={() => setCreated(null)}>
          <div className="notice">
            <b>Important:</b> copy the key now. It isn't stored, so it can't be
            shown again.
          </div>
          <CopyField value={created} what="Key" />
        </Modal>
      )}
    </>
  );
};

const Ai = ({ workspace, reload }: PanelProps) => {
  const { data: providers } =
    useData<{ id: string; label: string; model: string }[]>(
      "/api/ai/providers",
    );
  const { settings } = workspace;
  const current = settings.aiProvider ?? "gemini";
  const [provider, setProvider] = useState(current);
  const isAdmin = workspace.role === "admin";
  const url = `/api/workspaces/${workspace.id}`;
  const chosen = providers?.find((item) => item.id === provider);
  // a key only fits the provider it was made for
  const keySet = !!settings.hasAiKey && provider === current;
  const serverKey =
    !keySet && settings.serverHasGeminiKey && provider === "gemini";
  return (
    <Section title="AI">
      <p className="muted">
        Text to diagram and wireframe to code send what people type, and the
        wireframe they select, to the provider below.
      </p>
      <Toggle
        label="AI features"
        checked={settings.aiEnabled !== false}
        disabled={!isAdmin}
        onChange={(aiEnabled) =>
          save(() => patch(url, { settings: { aiEnabled } })).then(reload)
        }
      />
      {isAdmin && providers && (
        <form
          onSubmit={(event) => {
            const { aiKey, aiModel, aiDailyLimit } = formValues(event);
            const keyBox = event.currentTarget.elements.namedItem("aiKey");
            void attempt(async () => {
              await patch(url, {
                settings: {
                  aiProvider: provider,
                  aiModel,
                  aiDailyLimit: Number(aiDailyLimit),
                  // an empty box keeps the key which is there
                  ...(aiKey && { aiKey }),
                },
              });
              (keyBox as HTMLInputElement).value = "";
              reload();
              if (keySet || serverKey || aiKey) {
                const { model } = await post<{ model: string }>(
                  `${url}/ai-test`,
                  {},
                );
                toast(`Saved. ${model} answers.`);
              } else {
                toast("Saved. AI needs a key to work.");
              }
            });
          }}
        >
          <Field label="Provider">
            <select
              value={provider}
              onChange={(event) => setProvider(event.target.value)}
            >
              {providers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Model"
            hint={
              chosen?.model
                ? `Leave empty to use ${chosen.model}`
                : "The model's name as the provider spells it"
            }
          >
            <input
              key={provider}
              name="aiModel"
              required={!chosen?.model}
              placeholder={chosen?.model}
              defaultValue={provider === current ? settings.aiModel : ""}
            />
          </Field>
          <Field
            label="API key"
            hint={
              keySet
                ? "A key is set. Enter another one to replace it."
                : serverKey
                ? "The server has a Gemini key, so you don't need one here. Enter a key to use that instead."
                : "Encrypted on the server, and never shown again."
            }
          >
            <input name="aiKey" type="password" autoComplete="new-password" />
          </Field>
          <Field label="Requests per person and day">
            <input
              name="aiDailyLimit"
              type="number"
              min={1}
              max={100000}
              defaultValue={settings.aiDailyLimit ?? 100}
            />
          </Field>
          <Button type="submit" variant="primary">
            Save and test
          </Button>
        </form>
      )}
    </Section>
  );
};

const ExportPanel = ({ workspace }: PanelProps) => {
  const [progress, setProgress] = useState("");
  const run = () =>
    attempt(async () => {
      const scenes = await get<SceneCard[]>(
        `/api/workspaces/${workspace.id}/scenes`,
      );
      const { loadScene, toExcalidrawFile, safeFileName, download } =
        await import("../sceneFiles");
      const { strToU8, zip } = await import("fflate");
      const files: Record<string, Uint8Array> = {};
      for (const [i, scene] of scenes.entries()) {
        setProgress(`Exporting ${i + 1} of ${scenes.length}…`);
        const folder = safeFileName(scene.collection_name);
        const name = safeFileName(scene.name);
        let path = `${folder}/${name}.excalidraw`;
        for (let n = 2; files[path]; n++) {
          path = `${folder}/${name} (${n}).excalidraw`;
        }
        files[path] = strToU8(toExcalidrawFile(await loadScene(scene.id)));
      }
      const content = await new Promise<Uint8Array>((resolve, reject) =>
        zip(files, (error, data) => (error ? reject(error) : resolve(data))),
      );
      download(
        new Blob([content as BlobPart], { type: "application/zip" }),
        `${safeFileName(workspace.name)}.zip`,
      );
      toast(`Exported ${scenes.length} scenes`);
    }).finally(() => setProgress(""));
  return (
    <Section title="Workspace export">
      <p>
        Downloads every scene you can see as a zip of .excalidraw files, with a
        folder per collection. Your private scenes are included, other people's
        aren't.
      </p>
      <Button variant="primary" busy={!!progress} onClick={run}>
        {progress || "Export workspace"}
      </Button>
    </Section>
  );
};

const ImportPanel = ({ workspace, reload }: PanelProps) => {
  const [progress, setProgress] = useState("");
  return (
    <Section title="Workspace import">
      <p>
        Takes a zip made by the export, here or in Excalidraw+, or any number of
        .excalidraw files. Folders in the zip become collections. Files outside
        a folder go to your private collection.
      </p>
      <Button
        variant="primary"
        disabled={workspace.role === "viewer"}
        busy={!!progress}
        onClick={async () => {
          const files = await pickFiles(".zip,.excalidraw,.json");
          if (files.length) {
            await attempt(() =>
              importScenes(
                workspace.id,
                workspace.collections,
                null,
                files,
                (done, total) =>
                  setProgress(`Importing ${done + 1} of ${total}…`),
              ),
            );
            setProgress("");
            await reload();
          }
        }}
      >
        {progress || "Choose files"}
      </Button>
    </Section>
  );
};

const Logs = ({ workspace, revision }: PanelProps) => {
  const {
    data: logs,
    error,
    reload,
  } = useData<
    {
      id: string;
      actor: string;
      action: string;
      target: string;
      created_at: number;
    }[]
  >(`/api/workspaces/${workspace.id}/logs`);
  useEffect(() => {
    if (revision) {
      void reload();
    }
  }, [revision, reload]);
  return (
    <Section title="Logs">
      {error && <p>Only admins can see the logs.</p>}
      {!logs && !error && <Spinner />}
      <table>
        <tbody>
          {logs?.map((log) => (
            <tr key={log.id}>
              <td>
                <b>{log.actor}</b> {log.action}{" "}
                {log.target && <i>{log.target}</i>}
              </td>
              <td className="table__actions">
                <small>{formatTime(log.created_at)}</small>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
};

const COLORS = [
  "#e03131",
  "#c2255c",
  "#9c36b5",
  "#6741d9",
  "#3b5bdb",
  "#1971c2",
  "#0c8599",
  "#099268",
  "#2f9e44",
  "#e8590c",
];

const TwoFactor = () => {
  const { me, reload } = useSession();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(
    null,
  );
  // made here, so the secret doesn't go to a QR code service
  const qr = useMemo(() => (setup ? renderSVG(setup.uri) : ""), [setup]);

  const askPassword = async (action: string) => {
    const password = window.document.querySelector<HTMLInputElement>(
      "#two-factor-password",
    )!.value;
    return attempt(() =>
      post<any>(`/api/me/two-factor/${action}`, { password }),
    );
  };

  return (
    <Section title="Two-factor authentication">
      {setup ? (
        <form
          onSubmit={async (event) => {
            const { code } = formValues(event);
            if (
              await save(
                () => post("/api/me/two-factor/enable", { code }),
                "Two-factor authentication is on",
              )
            ) {
              setSetup(null);
              await reload();
            }
          }}
        >
          <p>Scan this with your authenticator app, then enter its code.</p>
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <p className="muted">
            Can't scan it? Enter <code>{setup.secret}</code>
          </p>
          <Field label="Code">
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              autoFocus
            />
          </Field>
          <Button type="submit" variant="primary">
            Turn on
          </Button>
        </form>
      ) : (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (me.user.totpEnabled) {
              if (await askPassword("disable")) {
                toast("Two-factor authentication is off");
                await reload();
              }
              return;
            }
            const started = await askPassword("setup");
            if (started) {
              setSetup(started);
            }
          }}
        >
          <p>
            {me.user.totpEnabled
              ? "On. You're asked for a code when you sign in."
              : "Off. Turn it on to be asked for a code from your phone when you sign in."}
          </p>
          <Field label="Your password">
            <input
              id="two-factor-password"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
          <Button type="submit">
            {me.user.totpEnabled ? "Turn off" : "Set up"}
          </Button>
        </form>
      )}
    </Section>
  );
};

const Profile = () => {
  const { me, reload } = useSession();
  return (
    <>
      <Section title="Profile">
        <form
          onSubmit={(event) => {
            const { name } = formValues(event);
            void save(() => patch("/api/me", { name })).then(reload);
          }}
        >
          <Field label="Name">
            <input
              name="name"
              defaultValue={me.user.name}
              required
              maxLength={80}
            />
          </Field>
          <Field label="Email">
            <input value={me.user.email} readOnly />
          </Field>
          <div className="colors" role="group" aria-label="Your color">
            {COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={color}
                aria-pressed={color === me.user.color}
                style={{ background: color }}
                onClick={() =>
                  save(() => patch("/api/me", { color })).then(reload)
                }
              />
            ))}
          </div>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </form>
      </Section>
      <Section title="Password">
        <form
          onSubmit={async (event) => {
            const form = event.currentTarget;
            const values = formValues(event);
            if (
              await save(
                () => post("/api/me/password", values),
                "Password changed. Other devices have to sign in again.",
              )
            ) {
              form.reset();
            }
          }}
        >
          <Field label="Current password">
            <input
              name="current"
              type="password"
              autoComplete="current-password"
              required
            />
          </Field>
          <Field label="New password" hint="At least 10 characters">
            <input
              name="next"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
            />
          </Field>
          <Button type="submit">Change password</Button>
        </form>
      </Section>
      <TwoFactor />
      <Section title="Devices">
        <Button
          onClick={async () => {
            if (await attempt(() => post("/api/auth/logout-everywhere"))) {
              window.location.href = "/login";
            }
          }}
        >
          Sign out everywhere
        </Button>
      </Section>
    </>
  );
};

const Preferences = () => {
  const { me, reload } = useSession();
  const { theme, home, sort } = me.user.preferences;
  const set = (preferences: object) =>
    save(() => patch("/api/me", { preferences })).then(reload);
  return (
    <Section title="Preferences">
      <Field label="Theme">
        <select
          value={theme ?? "system"}
          onChange={(event) => set({ theme: event.target.value })}
        >
          <option value="system">Like the system</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </Field>
      <Field label="Start with">
        <select
          value={home ?? "dashboard"}
          onChange={(event) => set({ home: event.target.value })}
        >
          <option value="dashboard">Dashboard</option>
          <option value="private">My private collection</option>
        </select>
      </Field>
      <Field label="Sort scenes by">
        <select
          value={sort ?? "modified"}
          onChange={(event) => set({ sort: event.target.value })}
        >
          {Object.entries(SORT_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </Field>
    </Section>
  );
};

const MyWorkspaces = () => {
  const { me } = useSession();
  return (
    <Section title="My workspaces">
      <table>
        <tbody>
          {me.workspaces.map((workspace) => (
            <tr key={workspace.id}>
              <td>
                <Link to={`/w/${workspace.id}`}>{workspace.name}</Link>
              </td>
              <td>{workspace.role}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  );
};

const TABS: {
  group: "Workspace" | "Your account";
  id: string;
  label: string;
  render: (props: PanelProps) => ReactNode;
}[] = [
  {
    group: "Workspace",
    id: "general",
    label: "General",
    render: (p) => <General {...p} />,
  },
  {
    group: "Workspace",
    id: "team",
    label: "Team members",
    render: (p) => <Team {...p} />,
  },
  {
    group: "Workspace",
    id: "keys",
    label: "MCP / API keys",
    render: (p) => <Keys key="w" {...p} personal={false} />,
  },
  { group: "Workspace", id: "ai", label: "AI", render: (p) => <Ai {...p} /> },
  {
    group: "Workspace",
    id: "export",
    label: "Workspace export",
    render: (p) => <ExportPanel {...p} />,
  },
  {
    group: "Workspace",
    id: "import",
    label: "Workspace import",
    render: (p) => <ImportPanel {...p} />,
  },
  {
    group: "Workspace",
    id: "logs",
    label: "Logs",
    render: (p) => <Logs {...p} />,
  },
  {
    group: "Your account",
    id: "profile",
    label: "Profile",
    render: () => <Profile />,
  },
  {
    group: "Your account",
    id: "preferences",
    label: "Preferences",
    render: () => <Preferences />,
  },
  {
    group: "Your account",
    id: "personal-keys",
    label: "Personal MCP / API keys",
    render: (p) => <Keys key="p" {...p} personal />,
  },
  {
    group: "Your account",
    id: "workspaces",
    label: "My workspaces",
    render: () => <MyWorkspaces />,
  },
];

export const SettingsPage = ({
  tab,
  ...props
}: PanelProps & { tab: string }) => {
  const [query, setQuery] = useState("");
  const base = `/w/${props.workspace.id}`;
  const current = TABS.find((item) => item.id === tab) ?? TABS[0];
  const shown = TABS.filter((item) =>
    item.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="layout">
      <nav className="sidebar settings__nav">
        <Button variant="ghost" onClick={() => navigate(base)}>
          ← Back <kbd>ESC</kbd>
        </Button>
        <input
          type="search"
          placeholder="Search settings"
          aria-label="Search settings"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {(["Workspace", "Your account"] as const).map((group) => (
          <div key={group}>
            <div className="sidebar__heading">{group}</div>
            {shown
              .filter((item) => item.group === group)
              .map((item) => (
                <Link
                  key={item.id}
                  to={`${base}/settings/${item.id}`}
                  className={clsx(
                    "side-item",
                    item.id === current.id && "is-active",
                  )}
                >
                  {item.label}
                </Link>
              ))}
          </div>
        ))}
      </nav>
      <main className="page">
        <div className="page__content settings">
          <header className="page__header">
            <h1>{current.label}</h1>
          </header>
          {current.render(props)}
        </div>
      </main>
    </div>
  );
};
