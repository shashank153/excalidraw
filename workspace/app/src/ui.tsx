import clsx from "clsx";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import {
  checkIcon,
  CloseIcon,
  copyIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ButtonHTMLAttributes, ReactNode } from "react";

export const APP_NAME = "Team Canvas";

export const Logo = ({ name = true }: { name?: boolean }) => (
  <span className="logo">
    <img src="/logo.svg" alt="" />
    {name && APP_NAME}
  </span>
);

export const Button = ({
  variant = "outline",
  size,
  icon,
  busy,
  children,
  className,
  ...props
}: {
  variant?: "primary" | "outline" | "ghost" | "danger";
  size?: "small";
  icon?: ReactNode;
  busy?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    {...props}
    disabled={props.disabled || busy}
    className={clsx(
      "btn",
      `btn--${variant}`,
      size && `btn--${size}`,
      className,
    )}
  >
    {icon}
    {children}
  </button>
);

export const IconButton = ({
  label,
  active,
  className,
  children,
  ...props
}: {
  label: string;
  active?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    aria-pressed={active}
    {...props}
    className={clsx("icon-btn", active && "is-active", className)}
  >
    {children}
  </button>
);

export const Avatar = ({
  person,
  size = 28,
}: {
  person: { name: string; color?: string | null };
  size?: number;
}) => (
  <span
    className="avatar"
    title={person.name}
    style={{
      width: size,
      height: size,
      fontSize: size * 0.42,
      background: person.color ?? "#868e96",
    }}
  >
    {(person.name.trim()[0] ?? "?").toUpperCase()}
  </span>
);

export const Toggle = ({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  hint?: ReactNode;
  disabled?: boolean;
}) => (
  <label className={clsx("toggle", disabled && "is-disabled")}>
    <span className="toggle__text">
      {label}
      {hint && <small>{hint}</small>}
    </span>
    <input
      type="checkbox"
      role="switch"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
    <i aria-hidden="true" />
  </label>
);

export const Field = ({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) => (
  <label className="field">
    <span>{label}</span>
    {children}
    {hint && <small>{hint}</small>}
  </label>
);

/** Esc closes the topmost layer only */
const layers: symbol[] = [];
export const useEscape = (onEscape: () => void) => {
  const callback = useRef(onEscape);
  callback.current = onEscape;
  useEffect(() => {
    const layer = Symbol("layer");
    layers.push(layer);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && layers[layers.length - 1] === layer) {
        event.stopPropagation();
        callback.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      layers.splice(layers.indexOf(layer), 1);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
};

export const Modal = ({
  title,
  onClose,
  children,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) => {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = ref.current;
    if (!box?.contains(before)) {
      // the close button only when there's nothing else, or a space would
      // close the dialog
      (
        box?.querySelector<HTMLElement>("input, select, textarea") ??
        box?.querySelector<HTMLElement>(":scope > :not(header) button") ??
        box?.querySelector<HTMLElement>("button")
      )?.focus();
    }
    return () => before?.focus?.();
  }, []);

  return createPortal(
    <div
      className="modal"
      onPointerDown={(event) =>
        event.target === event.currentTarget && onClose()
      }
      // keys typed here aren't shortcuts of the editor behind
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div
        ref={ref}
        className={clsx("modal__box", wide && "modal__box--wide")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header>
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            {CloseIcon}
          </IconButton>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
};

export type MenuEntry =
  | {
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      checked?: boolean;
      onSelect: () => void;
    }
  | "separator"
  | false
  | null
  | undefined;

/** a list of actions next to the element which opened it */
export const Menu = ({
  anchor,
  entries,
  onClose,
}: {
  anchor: { x: number; y: number };
  entries: MenuEntry[];
  onClose: () => void;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(anchor);
  useEscape(onClose);

  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    setPosition({
      x: Math.max(8, Math.min(anchor.x, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(anchor.y, window.innerHeight - height - 8)),
    });
    ref.current!.querySelector("button")?.focus();
  }, [anchor]);

  return createPortal(
    <div className="menu-backdrop" onPointerDown={onClose}>
      <div
        ref={ref}
        className="menu"
        role="menu"
        style={{ left: position.x, top: position.y }}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          event.stopPropagation();
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (step) {
            event.preventDefault();
            const items = [...ref.current!.querySelectorAll("button")];
            const at = items.indexOf(document.activeElement as any);
            items[(at + step + items.length) % items.length]?.focus();
          }
        }}
      >
        {entries.map((entry, i) =>
          entry === "separator" ? (
            <hr key={i} />
          ) : (
            entry && (
              <button
                key={i}
                type="button"
                role="menuitem"
                className={clsx(entry.danger && "is-danger")}
                onClick={() => {
                  onClose();
                  entry.onSelect();
                }}
              >
                <span className="menu__icon">
                  {entry.checked ? checkIcon : entry.icon}
                </span>
                {entry.label}
              </button>
            )
          ),
        )}
      </div>
    </div>,
    document.body,
  );
};

export const useMenu = () => {
  const [menu, setMenu] = useState<{
    anchor: { x: number; y: number };
    entries: MenuEntry[];
  } | null>(null);
  const close = useCallback(() => setMenu(null), []);
  return {
    open: (event: React.MouseEvent, entries: MenuEntry[]) => {
      event.preventDefault();
      event.stopPropagation();
      const fromPointer = event.type === "contextmenu";
      const box = event.currentTarget.getBoundingClientRect();
      setMenu({
        anchor: fromPointer
          ? { x: event.clientX, y: event.clientY }
          : { x: box.left, y: box.bottom + 4 },
        entries,
      });
    },
    menu: menu && <Menu {...menu} onClose={close} />,
  };
};

// --- toasts and questions, callable from anywhere ---------------------------

type Toast = { id: number; message: string; error: boolean };
type Question = {
  title: string;
  text?: ReactNode;
  confirm: string;
  danger?: boolean;
  /** asks for text, starting with this */
  value?: string;
  label?: string;
  answer: (value: string | null) => void;
};

let showToast: (message: string, error: boolean) => void = () => {};
let showQuestion: (question: Question) => void = () => {};

export const toast = (message: string) => showToast(message, false);
export const toastError = (error: unknown) =>
  showToast(error instanceof Error ? error.message : String(error), true);

/** runs an action, and shows what went wrong if it fails */
export const attempt = async <T,>(action: () => Promise<T>) => {
  try {
    return await action();
  } catch (error) {
    toastError(error);
    return undefined;
  }
};

export const confirm = (question: Omit<Question, "answer" | "value">) =>
  new Promise<boolean>((resolve) =>
    showQuestion({ ...question, answer: (value) => resolve(value !== null) }),
  );
export const prompt = (question: Omit<Question, "answer">) =>
  new Promise<string | null>((resolve) =>
    showQuestion({
      ...question,
      value: question.value ?? "",
      answer: (value) => resolve(value?.trim() || null),
    }),
  );

const QuestionModal = ({
  question,
  onDone,
}: {
  question: Question;
  onDone: () => void;
}) => {
  const [value, setValue] = useState(question.value ?? "");
  const asksText = question.value !== undefined;
  const finish = (answer: string | null) => {
    onDone();
    question.answer(answer);
  };
  return (
    <Modal title={question.title} onClose={() => finish(null)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          finish(value);
        }}
      >
        {question.text && <p>{question.text}</p>}
        {asksText && (
          <Field label={question.label ?? "Name"}>
            <input
              autoFocus
              value={value}
              maxLength={200}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setValue(event.target.value)}
            />
          </Field>
        )}
        <footer>
          <Button onClick={() => finish(null)}>Cancel</Button>
          <Button
            type="submit"
            variant={question.danger ? "danger" : "primary"}
            disabled={asksText && !value.trim()}
          >
            {question.confirm}
          </Button>
        </footer>
      </form>
    </Modal>
  );
};

export const Overlays = () => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);

  useEffect(() => {
    let next = 0;
    showToast = (message, error) => {
      const id = next++;
      setToasts((prev) => [...prev.slice(-2), { id, message, error }]);
      setTimeout(
        () => setToasts((prev) => prev.filter((item) => item.id !== id)),
        error ? 7000 : 3500,
      );
    };
    showQuestion = setQuestion;
  }, []);

  return (
    <>
      {question && (
        <QuestionModal question={question} onDone={() => setQuestion(null)} />
      )}
      <div className="toasts" role="status">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={clsx("toast", item.error && "is-error")}
          >
            {item.message}
          </div>
        ))}
      </div>
    </>
  );
};

export const copy = async (value: string, what = "Link") => {
  try {
    await navigator.clipboard.writeText(value);
    toast(`${what} copied`);
  } catch {
    await prompt({
      title: "Copy this",
      label: what,
      value,
      confirm: "Done",
    });
  }
};

export const CopyField = ({
  value,
  what,
}: {
  value: string;
  what?: string;
}) => (
  <div className="copy-field">
    <input
      readOnly
      value={value}
      aria-label={what ?? "Link"}
      onFocus={(event) => event.target.select()}
    />
    <Button variant="primary" icon={copyIcon} onClick={() => copy(value, what)}>
      Copy
    </Button>
  </div>
);

export const Empty = ({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) => (
  <div className="empty">
    <svg viewBox="0 0 120 80" aria-hidden="true">
      <path
        d="M12 62C30 20 42 8 50 14s-10 44 4 46 16-34 30-40 12 24 24 12"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
    <h3>{title}</h3>
    {children}
  </div>
);

export const Spinner = () => (
  <div className="spinner" role="progressbar" aria-label="Loading" />
);

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export const timeAgo = (time: number) => {
  const seconds = (time - Date.now()) / 1000;
  for (const [unit, size] of [
    ["year", 31536000],
    ["month", 2592000],
    ["week", 604800],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }
  return "just now";
};
export const formatTime = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const EMOJI: [string, string][] = [
  ["👍", "thumbs up yes like"],
  ["👎", "thumbs down no"],
  ["❤️", "heart love"],
  ["😂", "laugh joy funny"],
  ["🎉", "party tada celebrate"],
  ["🔥", "fire hot"],
  ["👀", "eyes look"],
  ["🚀", "rocket ship launch"],
  ["✅", "check done yes"],
  ["❌", "cross no wrong"],
  ["🙏", "thanks please pray"],
  ["👏", "clap applause"],
  ["🤔", "think hmm"],
  ["😍", "love eyes"],
  ["😅", "sweat phew"],
  ["😮", "wow surprised"],
  ["😢", "sad cry"],
  ["😎", "cool"],
  ["🙌", "hooray hands"],
  ["💡", "idea bulb"],
  ["⭐", "star"],
  ["💯", "hundred perfect"],
  ["⚠️", "warning"],
  ["❓", "question"],
  ["🐛", "bug"],
  ["🎯", "target goal"],
  ["📌", "pin"],
  ["📈", "chart growth"],
  ["🗓️", "calendar date"],
  ["💬", "comment chat"],
  ["🏁", "finish flag"],
  ["🚩", "flag"],
  ["🎨", "art design palette"],
  ["🛠️", "tools build engineering"],
  ["🧪", "test experiment"],
  ["📦", "package box"],
  ["🧠", "brain"],
  ["🌱", "seed grow"],
  ["☕", "coffee break"],
  ["🔒", "lock private"],
  ["📚", "books docs"],
  ["🗂️", "folders archive"],
  ["💼", "work business"],
  ["🤝", "handshake deal partner"],
  ["🌍", "world globe"],
  ["🏠", "home"],
  ["🎓", "education learn"],
  ["🎤", "talk presentation mic"],
];

export const EmojiPicker = ({
  onPick,
}: {
  onPick: (emoji: string) => void;
}) => {
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  return (
    <div
      className="emoji-picker"
      onKeyDown={(event) => event.stopPropagation()}
    >
      <input
        autoFocus
        placeholder="Search emoji"
        aria-label="Search emoji"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div>
        {EMOJI.filter(([, names]) => names.includes(words)).map(
          ([emoji, names]) => (
            <button
              key={emoji}
              type="button"
              title={names.split(" ")[0]}
              onClick={() => onPick(emoji)}
            >
              {emoji}
            </button>
          ),
        )}
      </div>
    </div>
  );
};
