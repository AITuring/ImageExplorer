import { create } from "zustand";
import { nanoid } from "nanoid";
import { settingsManager } from "@/lib/store";
import {
  createSmartFolderItem,
  MAX_SMART_FOLDERS,
  normalizeSmartFolders,
  type SmartFolderItem,
  type SmartFolderKind,
} from "@/lib/smartFolders";

const SMART_FOLDERS_KEY = "saved_smart_folders";

interface SmartFoldersState {
  folders: SmartFolderItem[];
  hydrated: boolean;
  hydrate: () => Promise<void>;
  addFolder: (input: {
    name: string;
    query: string;
    kind?: SmartFolderKind;
    scope?: string;
    content?: boolean;
  }) => Promise<SmartFolderItem | null>;
  removeFolder: (id: string) => Promise<void>;
}

export const useSmartFolders = create<SmartFoldersState>((set, get) => ({
  folders: [],
  hydrated: false,

  hydrate: async () => {
    if (get().hydrated) return;
    const stored = await settingsManager.get<unknown>(SMART_FOLDERS_KEY);
    set({
      folders: normalizeSmartFolders(stored),
      hydrated: true,
    });
  },

  addFolder: async (input) => {
    const item = createSmartFolderItem({
      id: nanoid(10),
      ...input,
    });
    if (!item) return null;
    const next = [item, ...get().folders].slice(0, MAX_SMART_FOLDERS);
    set({ folders: next });
    await settingsManager.set(SMART_FOLDERS_KEY, next);
    return item;
  },

  removeFolder: async (id) => {
    const next = get().folders.filter((folder) => folder.id !== id);
    set({ folders: next });
    await settingsManager.set(SMART_FOLDERS_KEY, next);
  },
}));
