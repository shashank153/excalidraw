import { useState } from "react";

import { post, useData } from "../api";
import { Link, navigate } from "../router";
import { attempt, Button, Empty, Field, Logo, Spinner, toast } from "../ui";

import type { FormEvent, ReactNode } from "react";
import type { ApiError, Me } from "../api";

const Shell = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="auth">
    <div className="auth__box">
      <Logo />
      <h1>{title}</h1>
      {children}
    </div>
  </main>
);

/** a form which sends its fields, and shows what's wrong with them */
const Form = ({
  submit,
  action,
  children,
}: {
  submit: (values: Record<string, string>) => Promise<void>;
  action: string;
  children: ReactNode;
}) => {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await submit(values as Record<string, string>);
    } catch (reason: any) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={onSubmit}>
      {children}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" busy={busy}>
        {action}
      </Button>
    </form>
  );
};

const NewPassword = () => (
  <Field label="Password" hint="At least 10 characters">
    <input
      name="password"
      type="password"
      required
      minLength={10}
      autoComplete="new-password"
    />
  </Field>
);

const SignUpFields = ({ email }: { email?: string | null }) => (
  <>
    <Field label="Your name">
      <input
        name="name"
        required
        maxLength={80}
        autoComplete="name"
        autoFocus
      />
    </Field>
    <Field label="Email">
      <input
        name="email"
        type="email"
        required
        autoComplete="email"
        defaultValue={email ?? ""}
        readOnly={!!email}
      />
    </Field>
    <NewPassword />
  </>
);

const LoginForm = ({ onDone }: { onDone: () => Promise<void> }) => {
  const [needsCode, setNeedsCode] = useState(false);
  return (
    <Form
      action="Sign in"
      submit={async (values) => {
        try {
          await post("/api/auth/login", values);
        } catch (error) {
          if ((error as ApiError).code === "code") {
            setNeedsCode(true);
          }
          throw error;
        }
        await onDone();
      }}
    >
      <Field label="Email">
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          autoFocus
        />
      </Field>
      <Field label="Password">
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
        />
      </Field>
      {needsCode && (
        <Field label="Code from your authenticator app">
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
          />
        </Field>
      )}
    </Form>
  );
};

export const AuthPage = ({
  mode,
  onDone,
}: {
  mode: "login" | "signup";
  onDone: () => Promise<void>;
}) => {
  const { data: config } = useData<{ signup: "open" | "invite" }>(
    "/api/config",
  );
  if (mode === "signup" && config?.signup === "open") {
    return (
      <Shell title="Create your workspace">
        <Form
          action="Create workspace"
          submit={async (values) => {
            await post("/api/auth/signup", values);
            await onDone();
          }}
        >
          <SignUpFields />
          <Field label="Workspace name">
            <input name="workspace" maxLength={80} placeholder="Your team" />
          </Field>
        </Form>
        <p>
          Have an account? <Link to="/login">Sign in</Link>
        </p>
      </Shell>
    );
  }
  return (
    <Shell title="Sign in">
      <LoginForm onDone={onDone} />
      <p>
        {config?.signup === "open" ? (
          <>
            New here? <Link to="/signup">Create a workspace</Link>
          </>
        ) : (
          "New here? Ask an admin of your workspace for an invite."
        )}
      </p>
      <p className="muted">
        Forgot your password? An admin can give you a link to set a new one.
      </p>
    </Shell>
  );
};

export const InvitePage = ({
  token,
  me,
  reload,
}: {
  token: string;
  me: Me | null;
  reload: () => Promise<void>;
}) => {
  const [hasAccount, setHasAccount] = useState(false);
  const { data: invite, error } = useData<{
    workspace: string;
    email: string | null;
  }>(`/api/invites/${token}`);

  if (error) {
    return (
      <Empty title="This invite doesn't work anymore">
        <p>Ask the person who sent it for a new one.</p>
      </Empty>
    );
  }
  if (!invite) {
    return <Spinner />;
  }
  const join = async () => {
    const joined = await attempt(() =>
      post<{ workspaceId: string }>(`/api/invites/${token}/accept`),
    );
    if (joined) {
      await reload();
      navigate(`/w/${joined.workspaceId}`, { replace: true });
    }
  };
  return (
    <Shell title={`Join ${invite.workspace}`}>
      {me ? (
        <>
          <p>
            You're signed in as <b>{me.user.email}</b>.
          </p>
          <Button variant="primary" onClick={join}>
            Join workspace
          </Button>
          <p>
            <button
              type="button"
              className="link"
              onClick={async () => {
                await attempt(() => post("/api/auth/logout"));
                window.location.reload();
              }}
            >
              Use another account
            </button>
          </p>
        </>
      ) : hasAccount ? (
        <LoginForm onDone={reload} />
      ) : (
        <Form
          action="Join workspace"
          submit={async (values) => {
            const { workspaceId } = await post<{ workspaceId: string }>(
              "/api/auth/signup",
              { ...values, invite: token },
            );
            await reload();
            navigate(`/w/${workspaceId}`, { replace: true });
          }}
        >
          <SignUpFields email={invite.email} />
        </Form>
      )}
      {!me && (
        <p>
          <button
            type="button"
            className="link"
            onClick={() => setHasAccount(!hasAccount)}
          >
            {hasAccount ? "I'm new here" : "I already have an account"}
          </button>
        </p>
      )}
    </Shell>
  );
};

export const ResetPage = ({ token }: { token: string }) => (
  <Shell title="Set a new password">
    <Form
      action="Save password"
      submit={async ({ password }) => {
        await post("/api/auth/reset", { token, password });
        toast("Password saved. Sign in with it now.");
        window.location.href = "/login";
      }}
    >
      <NewPassword />
    </Form>
  </Shell>
);
