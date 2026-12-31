import { createContext, useContext, useEffect } from "react";

import type { Me } from "./api";

export type Theme = "light" | "dark";

export const SessionContext = createContext<{
  me: Me;
  reload: () => Promise<void>;
} | null>(null);

/** the signed-in user; only for pages which need one */
export const useSession = () => {
  const session = useContext(SessionContext);
  if (!session) {
    throw new Error("Sign in first");
  }
  return session;
};

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

export const resolveTheme = (preference: string | undefined): Theme =>
  preference === "system" || !preference
    ? darkQuery.matches
      ? "dark"
      : "light"
    : preference === "dark"
    ? "dark"
    : "light";

export const useAppTheme = (theme: Theme) => {
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
};
