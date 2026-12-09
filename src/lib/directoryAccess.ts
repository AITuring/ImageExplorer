import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

const grantedDirectories = new Set<string>();

function isVolumePath(path: string) {
  return path === "/Volumes" || path.startsWith("/Volumes/");
}

function isWithinDirectory(path: string, directory: string) {
  return path === directory || path.startsWith(`${directory}/`);
}

export function isPermissionDeniedError(error: unknown) {
  return /operation not permitted|permission denied|os error 1/i.test(String(error));
}

export async function restoreDirectoryBookmarks(): Promise<string[]> {
  try {
    const restored = await invoke<string[]>("restore_directory_bookmarks");
    for (const dir of restored) {
      if (dir) {
        grantedDirectories.add(dir);
      }
    }
    return restored;
  } catch (error) {
    console.warn("Failed to restore security-scoped directory bookmarks:", error);
    return [];
  }
}

export async function requestDirectoryAccess(path: string, title: string) {
  const selected = await open({
    directory: true,
    multiple: false,
    title,
    defaultPath: path,
  });

  if (typeof selected !== "string" || !selected) {
    return null;
  }

  // Confirm access before changing the current tab. The dialog grants the
  // selected folder a security-scoped sandbox extension for this process.
  await invoke("get_entries", { path: selected, forceRefresh: false });
  grantedDirectories.add(selected);
  void invoke("save_directory_bookmark", { path: selected }).catch((error) => {
    console.warn("Failed to persist directory bookmark:", error);
  });
  return selected;
}

export async function ensureDirectoryAccess(path: string, title: string) {
  if (!isVolumePath(path)) {
    return path;
  }

  for (const directory of grantedDirectories) {
    if (isWithinDirectory(path, directory)) {
      return path;
    }
  }

  try {
    await invoke("get_entries", { path, forceRefresh: false });
    grantedDirectories.add(path);
    return path;
  } catch (error) {
    if (!isPermissionDeniedError(error)) {
      throw error;
    }
  }

  return requestDirectoryAccess(path, title);
}
