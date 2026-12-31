import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  checkIcon,
  CloseIcon,
  DotsHorizontalIcon,
  LinkIcon,
  pencilIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { del, patch, post, useData } from "../api";
import {
  attempt,
  Avatar,
  copy,
  EmojiPicker,
  formatTime,
  IconButton,
  timeAgo,
  useEscape,
  useMenu,
} from "../ui";

import type { Socket } from "socket.io-client";

import type { Me, Member, Thread, ThreadComment } from "../api";

const MENTION = /@\[([^\]]+)\]\(([\w-]+)\)/g;

export type Draft = {
  elementId: string | null;
  x: number;
  y: number;
};

export const useComments = (
  sceneId: string,
  socket: Socket | undefined,
  me: Me | null,
  guestName: string,
) => {
  const url = `/api/scenes/${sceneId}/threads`;
  const { data, reload } = useData<Thread[]>(url);
  const [openId, setOpenId] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get("thread"),
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const [placing, setPlacing] = useState(false);

  useEffect(() => {
    const refresh = () => void reload();
    socket?.on("comments:changed", refresh);
    socket?.on("connect", refresh);
    return () => {
      socket?.off("comments:changed", refresh);
      socket?.off("connect", refresh);
    };
  }, [socket, reload]);

  const act = async (action: () => Promise<unknown>) => {
    const done = await attempt(action);
    await reload();
    return !!done;
  };

  return {
    me,
    threads: useMemo(() => data ?? [], [data]),
    openId,
    open: useCallback((id: string | null) => {
      setDraft(null);
      setOpenId(id);
    }, []),
    draft,
    placing,
    setPlacing,
    startDraft: (next: Draft | null) => {
      setPlacing(false);
      setOpenId(null);
      setDraft(next);
    },
    create: async (body: string) => {
      const created = await attempt(() =>
        post<{ id: string }>(url, { ...draft, body, guestName }),
      );
      await reload();
      if (created) {
        setDraft(null);
        setOpenId(created.id);
      }
      return !!created;
    },
    reply: (threadId: string, body: string) =>
      act(() => post(`${url}/${threadId}/comments`, { body, guestName })),
    resolve: (threadId: string, resolved: boolean) =>
      act(() => patch(`${url}/${threadId}`, { resolved })),
    edit: (threadId: string, commentId: string, body: string) =>
      act(() => patch(`${url}/${threadId}/comments/${commentId}`, { body })),
    remove: (threadId: string, commentId: string) =>
      act(() => del(`${url}/${threadId}/comments/${commentId}`)),
    react: (threadId: string, commentId: string, emoji: string) =>
      act(() =>
        post(`${url}/${threadId}/comments/${commentId}/reactions`, { emoji }),
      ),
  };
};

export type Comments = ReturnType<typeof useComments>;

const CommentText = ({ body }: { body: string }) => {
  const parts = [];
  let at = 0;
  for (const match of body.matchAll(MENTION)) {
    parts.push(body.slice(at, match.index));
    parts.push(<mark key={match.index}>@{match[1]}</mark>);
    at = match.index + match[0].length;
  }
  return (
    <p>
      {parts}
      {body.slice(at)}
    </p>
  );
};

const CommentBox = ({
  members,
  placeholder,
  initial = "",
  onSend,
}: {
  members: Member[];
  placeholder: string;
  initial?: string;
  onSend: (body: string) => Promise<boolean>;
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  /** picked people, whose names stand for them in the text */
  const [picked, setPicked] = useState<Map<string, string>>(
    () => new Map([...initial.matchAll(MENTION)].map((m) => [m[1], m[2]])),
  );
  const [value, setValue] = useState(initial.replace(MENTION, "@$1"));
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [showEmoji, setShowEmoji] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const matches =
    query === null
      ? []
      : members
          .filter((member) =>
            member.name.toLowerCase().includes(query.toLowerCase()),
          )
          .slice(0, 6);

  const update = (text: string, cursor: number) => {
    setValue(text);
    setQuery(/(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, cursor))?.[1] ?? null);
    setSelected(0);
  };
  const insert = (text: string) => {
    const at = ref.current?.selectionStart ?? value.length;
    update(value.slice(0, at) + text + value.slice(at), at + text.length);
    ref.current?.focus();
  };
  const pick = (member: Member) => {
    const at = ref.current!.selectionStart;
    const before = value.slice(0, at).replace(/@[^\s@]*$/, `@${member.name} `);
    setPicked(new Map(picked).set(member.name, member.id));
    setValue(before + value.slice(at));
    setQuery(null);
    ref.current!.focus();
  };
  const send = async () => {
    let body = value.trim();
    // longer names first, as one can be the start of another
    for (const [name, id] of [...picked].sort(
      ([a], [b]) => b.length - a.length,
    )) {
      body = body.replaceAll(`@${name}`, `@[${name}](${id})`);
    }
    if (!body || busy) {
      return;
    }
    setBusy(true);
    const sent = await onSend(body);
    setBusy(false);
    if (sent) {
      setValue("");
      setPicked(new Map());
    }
  };

  return (
    <div className="comment-box">
      {matches.length > 0 && (
        <ul className="mentions">
          {matches.map((member, i) => (
            <li key={member.id}>
              <button
                type="button"
                className={clsx(i === selected && "is-active")}
                onPointerDown={(event) => {
                  event.preventDefault();
                  pick(member);
                }}
              >
                <Avatar person={member} size={22} /> {member.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={ref}
        rows={2}
        maxLength={4000}
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(event) =>
          update(event.target.value, event.target.selectionStart)
        }
        onKeyDown={(event) => {
          event.stopPropagation();
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (matches.length && step) {
            event.preventDefault();
            setSelected((selected + step + matches.length) % matches.length);
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (matches.length) {
              pick(matches[selected]);
            } else {
              void send();
            }
          }
        }}
      />
      <div className="comment-box__bar">
        <button
          type="button"
          aria-label="Add emoji"
          onClick={() => setShowEmoji(!showEmoji)}
        >
          ☺
        </button>
        {members.length > 0 && (
          <button
            type="button"
            aria-label="Mention someone"
            onClick={() => insert(value && !/\s$/.test(value) ? " @" : "@")}
          >
            @
          </button>
        )}
        <button
          type="button"
          className="comment-box__send"
          aria-label="Send"
          disabled={!value.trim() || busy}
          onClick={send}
        >
          ➤
        </button>
      </div>
      {showEmoji && (
        <EmojiPicker
          onPick={(emoji) => {
            insert(emoji);
            setShowEmoji(false);
          }}
        />
      )}
    </div>
  );
};

const Comment = ({
  thread,
  comment,
  comments,
  members,
  isAdmin,
}: {
  thread: Thread;
  comment: ThreadComment;
  comments: Comments;
  members: Member[];
  isAdmin: boolean;
}) => {
  const ownId = comments.me?.user.id;
  const own = !!ownId && comment.user_id === ownId;
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const { open, menu } = useMenu();
  const nameOf = (id: string) =>
    members.find((member) => member.id === id)?.name ?? "Someone";
  const reactions = new Map<string, string[]>();
  for (const { emoji, user_id } of comment.reactions) {
    reactions.set(emoji, [...(reactions.get(emoji) ?? []), user_id]);
  }
  const react = (emoji: string) =>
    void comments.react(thread.id, comment.id, emoji);

  return (
    <article className="comment">
      <Avatar
        person={{ name: comment.author_name, color: comment.color }}
        size={26}
      />
      <div>
        <header>
          <b>{comment.author_name}</b>
          <small title={formatTime(comment.created_at)}>
            {timeAgo(comment.created_at)}
            {comment.edited_at && " · edited"}
          </small>
          {(own || isAdmin) && (
            <IconButton
              label="Comment options"
              onClick={(event) =>
                open(event, [
                  own && {
                    label: "Edit",
                    icon: pencilIcon,
                    onSelect: () => setEditing(true),
                  },
                  {
                    label: "Delete",
                    icon: TrashIcon,
                    danger: true,
                    onSelect: () => comments.remove(thread.id, comment.id),
                  },
                ])
              }
            >
              {DotsHorizontalIcon}
            </IconButton>
          )}
        </header>
        {editing ? (
          <CommentBox
            members={members}
            placeholder="Edit comment"
            initial={comment.body}
            onSend={async (body) => {
              const done = await comments.edit(thread.id, comment.id, body);
              setEditing(!done);
              return done;
            }}
          />
        ) : (
          <CommentText body={comment.body} />
        )}
        {(reactions.size > 0 || ownId) && (
          <div className="reactions">
            {[...reactions].map(([emoji, users]) => (
              <button
                key={emoji}
                type="button"
                disabled={!ownId}
                title={users.map(nameOf).join(", ")}
                className={clsx(ownId && users.includes(ownId) && "is-active")}
                onClick={() => react(emoji)}
              >
                {emoji} {users.length}
              </button>
            ))}
            {ownId && (
              <button
                type="button"
                className="reactions__add"
                aria-label="Add reaction"
                onClick={() => setPicking(!picking)}
              >
                ☺+
              </button>
            )}
          </div>
        )}
        {picking && (
          <EmojiPicker
            onPick={(emoji) => {
              setPicking(false);
              react(emoji);
            }}
          />
        )}
      </div>
      {menu}
    </article>
  );
};

const ThreadView = ({
  thread,
  sceneId,
  ...props
}: {
  thread: Thread;
  sceneId: string;
  comments: Comments;
  members: Member[];
  isAdmin: boolean;
}) => {
  const { comments, members } = props;
  useEscape(() => comments.open(null));
  return (
    <>
      <header className="thread__bar">
        {comments.me && (
          <IconButton
            label={thread.resolved_at ? "Reopen" : "Resolve"}
            active={!!thread.resolved_at}
            onClick={() => comments.resolve(thread.id, !thread.resolved_at)}
          >
            {checkIcon}
          </IconButton>
        )}
        <IconButton
          label="Copy link to comment"
          onClick={() => {
            const url = new URL(`/s/${sceneId}`, window.location.origin);
            url.searchParams.set("thread", thread.id);
            void copy(url.toString());
          }}
        >
          {LinkIcon}
        </IconButton>
        <IconButton label="Close" onClick={() => comments.open(null)}>
          {CloseIcon}
        </IconButton>
      </header>
      <div className="thread__comments">
        {thread.comments.map((comment) => (
          <Comment
            key={comment.id}
            thread={thread}
            comment={comment}
            {...props}
          />
        ))}
      </div>
      <CommentBox
        key={thread.id}
        members={members}
        placeholder="Reply, @mention someone…"
        onSend={(body) => comments.reply(thread.id, body)}
      />
    </>
  );
};

const NewThread = ({
  comments,
  members,
}: {
  comments: Comments;
  members: Member[];
}) => {
  useEscape(() => comments.startDraft(null));
  return (
    <CommentBox
      members={members}
      placeholder="Comment, @mention someone…"
      onSend={comments.create}
    />
  );
};

const positionOf = (
  spot: { element_id: string | null; x: number; y: number },
  elements: Map<string, ExcalidrawElement>,
) => {
  if (!spot.element_id) {
    return { x: spot.x, y: spot.y };
  }
  const element = elements.get(spot.element_id);
  return element && !element.isDeleted
    ? { x: element.x + spot.x, y: element.y + spot.y }
    : null;
};

/** the topmost element below a point, ignoring what's only a line */
const elementAt = (
  elements: readonly ExcalidrawElement[],
  x: number,
  y: number,
) =>
  elements.findLast(
    (element) =>
      !["arrow", "line", "frame", "magicframe"].includes(element.type) &&
      x >= element.x &&
      x <= element.x + element.width &&
      y >= element.y &&
      y <= element.y + element.height,
  );

/** pins on the canvas, which stay with what they're about */
export const CommentLayer = ({
  api,
  container,
  comments,
  ...props
}: {
  api: ExcalidrawImperativeAPI;
  container: HTMLElement;
  comments: Comments;
  sceneId: string;
  members: Member[];
  isAdmin: boolean;
}) => {
  const { threads, draft, placing, setPlacing, openId } = comments;
  const [, redraw] = useState(0);
  const frame = useRef(0);

  useEffect(() => {
    const schedule = () => {
      frame.current ||= requestAnimationFrame(() => {
        frame.current = 0;
        redraw((count) => count + 1);
      });
    };
    const offScroll = api.onScrollChange(schedule);
    const offChange = api.onChange(schedule);
    return () => {
      offScroll();
      offChange();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [api]);

  useEffect(() => {
    if (!placing) {
      return;
    }
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPlacing(false);
      }
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [placing, setPlacing]);

  const { scrollX, scrollY, zoom, width, height } = api.getAppState();
  const elements = new Map(
    api.getSceneElements().map((element) => [element.id as string, element]),
  );
  const toScreen = (point: { x: number; y: number }) => ({
    left: (point.x + scrollX) * zoom.value,
    top: (point.y + scrollY) * zoom.value,
  });

  const openThread = threads.find((thread) => thread.id === openId);
  const openSpot = openThread
    ? positionOf(openThread, elements)
    : draft && positionOf({ ...draft, element_id: draft.elementId }, elements);
  const popover = openSpot && toScreen(openSpot);

  return createPortal(
    <div className="comment-layer">
      {placing && (
        <div
          className="comment-layer__target"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const box = event.currentTarget.getBoundingClientRect();
            const x = (event.clientX - box.left) / zoom.value - scrollX;
            const y = (event.clientY - box.top) / zoom.value - scrollY;
            const element = elementAt(api.getSceneElements(), x, y);
            comments.startDraft({
              elementId: element?.id ?? null,
              x: x - (element?.x ?? 0),
              y: y - (element?.y ?? 0),
            });
          }}
        />
      )}
      {threads
        .filter((thread) => !thread.resolved_at || thread.id === openId)
        .map((thread) => {
          const spot = positionOf(thread, elements);
          const [first] = thread.comments;
          return (
            spot &&
            first && (
              <button
                key={thread.id}
                type="button"
                className={clsx("pin", thread.id === openId && "is-open")}
                style={toScreen(spot)}
                aria-label={`Comment by ${first.author_name}`}
                onClick={() =>
                  comments.open(thread.id === openId ? null : thread.id)
                }
              >
                <Avatar
                  person={{ name: first.author_name, color: first.color }}
                  size={26}
                />
              </button>
            )
          );
        })}
      {popover && (
        <div
          className="panel thread"
          style={{
            left: Math.max(8, Math.min(popover.left + 20, width - 332)),
            top: Math.max(64, Math.min(popover.top, height - 330)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
        >
          {openThread ? (
            <ThreadView thread={openThread} comments={comments} {...props} />
          ) : (
            <NewThread comments={comments} members={props.members} />
          )}
        </div>
      )}
    </div>,
    container,
  );
};

/** all threads, in the editor's sidebar */
export const CommentList = ({
  api,
  comments,
}: {
  api: ExcalidrawImperativeAPI;
  comments: Comments;
}) => {
  const [showResolved, setShowResolved] = useState(false);
  const shown = comments.threads
    .filter((thread) => showResolved === !!thread.resolved_at)
    .toReversed();

  const focus = (thread: Thread) => {
    const elements = new Map(
      api.getSceneElements().map((element) => [element.id as string, element]),
    );
    const spot = positionOf(thread, elements);
    if (spot) {
      api.setViewport({
        target: { ...spot, width: 1, height: 1 },
        fit: "none",
      });
    }
    comments.open(thread.id);
  };

  return (
    <div className="panel comment-list">
      <div className="comment-list__bar">
        <button
          type="button"
          className="btn btn--primary btn--small"
          onClick={() => comments.setPlacing(true)}
        >
          Add comment
        </button>
        <label>
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => setShowResolved(event.target.checked)}
          />{" "}
          Resolved
        </label>
      </div>
      {shown.map((thread) => {
        const [first, ...replies] = thread.comments;
        return (
          first && (
            <button
              key={thread.id}
              type="button"
              className={clsx(
                "comment-list__item",
                thread.id === comments.openId && "is-active",
              )}
              onClick={() => focus(thread)}
            >
              <Avatar
                person={{ name: first.author_name, color: first.color }}
                size={26}
              />
              <span>
                <b>{first.author_name}</b>{" "}
                <small>{timeAgo(first.created_at)}</small>
                <CommentText body={first.body} />
                {replies.length > 0 && (
                  <small>
                    {replies.length === 1
                      ? "1 reply"
                      : `${replies.length} replies`}
                  </small>
                )}
              </span>
            </button>
          )
        );
      })}
      {!shown.length && (
        <p className="muted">
          {showResolved
            ? "No resolved comments."
            : "No comments yet. Add one, then click where it belongs."}
        </p>
      )}
    </div>
  );
};
