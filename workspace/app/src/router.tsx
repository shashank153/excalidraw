import { useSyncExternalStore } from "react";

import type { AnchorHTMLAttributes } from "react";

const NAVIGATED = "app:navigated";

const subscribe = (onChange: () => void) => {
  window.addEventListener("popstate", onChange);
  window.addEventListener(NAVIGATED, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(NAVIGATED, onChange);
  };
};

export const navigate = (to: string, { replace = false } = {}) => {
  window.history[replace ? "replaceState" : "pushState"](null, "", to);
  window.dispatchEvent(new Event(NAVIGATED));
};

export const useLocation = () => {
  const href = useSyncExternalStore(subscribe, () => window.location.href);
  return new URL(href);
};

/** `/w/:workspaceId/c/:id` against a path; null when it doesn't match */
export const match = (
  pattern: string,
  pathname: string,
): Record<string, string> | null => {
  const expected = pattern.split("/").filter(Boolean);
  const actual = pathname.split("/").filter(Boolean);
  if (expected.length !== actual.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (const [i, part] of expected.entries()) {
    if (part.startsWith(":")) {
      params[part.slice(1)] = decodeURIComponent(actual[i]);
    } else if (part !== actual[i]) {
      return null;
    }
  }
  return params;
};

export const Link = ({
  to,
  onClick,
  children,
  ...props
}: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
  <a
    {...props}
    href={to}
    onClick={(event) => {
      onClick?.(event);
      const plain =
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey;
      if (plain && !event.defaultPrevented) {
        event.preventDefault();
        navigate(to);
      }
    }}
  >
    {children}
  </a>
);
