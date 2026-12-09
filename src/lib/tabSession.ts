import type { Tab } from "@/types/tab";
import type { ViewMode } from "@/stores/viewMode";

export const TAB_SESSION_STORAGE_KEY = "imageexplorer-tab-session-v1";
export const MAX_PERSISTED_TABS = 20;
export const MAX_FOLDER_VIEW_PREFS = 500;

export interface PersistedTabSession {
  paths: string[];
  activeIndex: number;
}

export function serializeTabSession(tabs: Tab[], activeTabId: string): PersistedTabSession | null {
  const validTabs = tabs.filter((tab) => typeof tab.path === "string" && tab.path.length > 0);
  if (validTabs.length === 0) return null;

  const sliced = validTabs.slice(0, MAX_PERSISTED_TABS);
  const rawActiveIndex = sliced.findIndex((tab) => tab.id === activeTabId);
  return {
    paths: sliced.map((tab) => tab.path),
    activeIndex: rawActiveIndex >= 0 ? rawActiveIndex : 0,
  };
}

export function parseTabSession(raw: string | null): PersistedTabSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedTabSession> | null;
    if (!parsed || !Array.isArray(parsed.paths)) return null;
    const paths = parsed.paths
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, MAX_PERSISTED_TABS);
    if (paths.length === 0) return null;
    const activeIndex =
      typeof parsed.activeIndex === "number" &&
      Number.isInteger(parsed.activeIndex) &&
      parsed.activeIndex >= 0 &&
      parsed.activeIndex < paths.length
        ? parsed.activeIndex
        : 0;
    return { paths, activeIndex };
  } catch {
    return null;
  }
}

export function normalizeFolderPrefPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith("smart://")) return null;
  if (trimmed === "/") return "/";
  return trimmed.replace(/\/+$/, "");
}

export function updateFolderViewPrefs(
  current: Record<string, ViewMode>,
  path: string | null | undefined,
  mode: ViewMode
): Record<string, ViewMode> {
  const key = normalizeFolderPrefPath(path);
  if (!key) return current;

  const next: Record<string, ViewMode> = {};
  const entries = Object.entries(current).filter(([existingKey]) => existingKey !== key);
  const keepStart = Math.max(0, entries.length - (MAX_FOLDER_VIEW_PREFS - 1));
  for (let i = keepStart; i < entries.length; i += 1) {
    const [existingKey, existingMode] = entries[i];
    next[existingKey] = existingMode;
  }
  next[key] = mode;
  return next;
}
