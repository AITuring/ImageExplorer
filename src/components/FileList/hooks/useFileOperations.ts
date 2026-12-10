import { toast } from "@/stores/toast";
import { confirmDialog } from "@/stores/confirmDialog";
import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { FileEntry, FileOperationSnapshot } from "@/types";
import { useClipboard } from "@/stores/clipboard";
import { useFileInfoDialog } from "@/stores/fileInfoDialog";
import { useLocations } from "@/stores/locations";
import { openWithService } from "@/lib/openWith";
import { isTerminalOperationStatus } from "@/hooks/useOperationCenter";
import { invalidateCache } from "@/lib/entriesCache";
import {
  enqueueCompressOperation,
  enqueueDuplicateOperation,
  enqueueExtractOperation,
  enqueueFileOperation,
} from "@/lib/fileOperations";

interface UseFileOperationsOptions {
  currentPath: string;
  onRefresh: (forceRefresh?: boolean) => void;
  onNavigate: (path: string, selectFile?: string) => void;
  onStartRename: (path: string, name: string) => void;
}

export function useFileOperations({
  currentPath,
  onRefresh,
  onNavigate,
  onStartRename,
}: UseFileOperationsOptions) {
  const { t } = useTranslation();
  const openFileInfo = useFileInfoDialog((state) => state.open);
  const favorites = useLocations((state) => state.favorites);
  const toggleFavorite = useLocations((state) => state.toggleFavorite);
  const onRefreshRef = useRef(onRefresh);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  // 刷新当前目录只在后台任务结束时触发，避免队列中的每个进度事件都
  // 重新加载目录数据。
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const setup = async () => {
      unlisten = await listen<FileOperationSnapshot>("file-operation-updated", (event) => {
        if (!cancelled && isTerminalOperationStatus(event.payload.status)) {
          // 多窗口共享同一个文件系统操作，但每个 WebView 都有自己的目录缓存。
          // 完成事件到达时先清掉当前窗口缓存，再重新读取真实目录。
          invalidateCache(currentPath);
          void onRefreshRef.current();
        }
      });
    };

    setup().catch((error) => console.error("Failed to listen for file operations:", error));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [currentPath]);

  const handleOpen = useCallback(
    (entry: FileEntry) => {
      // macOS application packages should launch on double-click; other
      // packages and directories remain browsable until "Show Package
      // Contents" is added to the context menu.
      const shouldOpenAsFile = entry.is_package && entry.package_type === "app";
      if (entry.is_dir && !shouldOpenAsFile) {
        onNavigate(entry.path);
      } else {
        invoke("open_file", { path: entry.path }).catch((e) => {
          console.error("Failed to open file:", e);
        });
      }
    },
    [onNavigate]
  );

  const handleCopy = useCallback((entries: FileEntry[]) => {
    useClipboard.getState().copy(entries.map((e) => e.path));
  }, []);

  const handleCut = useCallback((entries: FileEntry[]) => {
    useClipboard.getState().cut(entries.map((e) => e.path));
  }, []);

  const handlePaste = useCallback(async () => {
    const clipboard = useClipboard.getState();
    const pending = await clipboard.getForPaste();
    if (!pending) return;

    try {
      if (pending.operation === "copy") {
        await enqueueFileOperation({ kind: "copy", paths: pending.paths, destDir: currentPath });
      } else {
        const operationId = await enqueueFileOperation({
          kind: "move",
          paths: pending.paths,
          destDir: currentPath,
        });
        // 剪切语义只应消费一次；实际结果会在进度中心中显示。
        if (operationId) await clipboard.consumeCut(pending.changeCount);
      }
    } catch (error) {
      console.error("Failed to enqueue paste operation:", error);
      toast.error(t("file_list.error_paste", { error: String(error) }));
    }
  }, [currentPath, t]);

  const handlePasteAsMove = useCallback(async () => {
    const clipboard = useClipboard.getState();
    const pending = await clipboard.getForPaste();
    if (!pending) return;

    try {
      const operationId = await enqueueFileOperation({
        kind: "move",
        paths: pending.paths,
        destDir: currentPath,
      });
      if (operationId) await clipboard.consumeCut(pending.changeCount);
    } catch (error) {
      console.error("Failed to enqueue move operation:", error);
      toast.error(t("file_list.error_paste", { error: String(error) }));
    }
  }, [currentPath, t]);

  const handleDuplicate = useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      try {
        await enqueueDuplicateOperation(
          entries.map((entry) => entry.path),
          currentPath
        );
      } catch (error) {
        console.error("Failed to enqueue duplicate operation:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [currentPath, t]
  );

  const handleDelete = useCallback(
    async (entries: FileEntry[]) => {
      try {
        await invoke<string>("start_delete_operation", {
          paths: entries.map((entry) => entry.path),
        });
      } catch (error) {
        console.error("Failed to enqueue delete operation:", error);
        toast.error(t("file_list.error_delete", { error: String(error) }));
      }
    },
    [t]
  );

  const handleDeleteImmediately = useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      const promptMessage =
        entries.length === 1
          ? t("file_list.confirm_delete_immediately_single", { name: entries[0].name })
          : t("file_list.confirm_delete_immediately_multi", { count: entries.length });
      if (
        !(await confirmDialog({
          title: t("context_menu.delete_immediately"),
          description: promptMessage,
          destructive: true,
        }))
      ) {
        return;
      }
      try {
        await invoke<string[]>("delete_permanently", {
          paths: entries.map((entry) => entry.path),
        });
        invalidateCache(currentPath);
        await onRefresh(true);
      } catch (error) {
        console.error("Failed to permanently delete items:", error);
        toast.error(t("file_list.error_delete", { error: String(error) }));
      }
    },
    [currentPath, onRefresh, t]
  );

  const handleNewFolderWithSelection = useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      try {
        const defaultName = t("file_list.new_folder_with_items");
        const newFolderPath = await invoke<string>("create_directory_with_history", {
          path: `${currentPath}/${defaultName}`,
        });
        await enqueueFileOperation({
          kind: "move",
          paths: entries.map((entry) => entry.path),
          destDir: newFolderPath,
        });
        invalidateCache(currentPath);
        await onRefresh(true);
        const createdName = newFolderPath.split("/").pop() || defaultName;
        onStartRename(newFolderPath, createdName);
      } catch (error) {
        console.error("Failed to create folder with selection:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [currentPath, onRefresh, onStartRename, t]
  );

  const handleMakeAlias = useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      try {
        for (const entry of entries) {
          await invoke<string>("create_alias", { path: entry.path });
        }
        invalidateCache(currentPath);
        await onRefresh(true);
      } catch (error) {
        console.error("Failed to create alias:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [currentPath, onRefresh, t]
  );

  const handleCompress = useCallback(
    async (entries: FileEntry[]) => {
      try {
        await enqueueCompressOperation(entries.map((entry) => entry.path));
      } catch (error) {
        console.error("Failed to enqueue compression:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [t]
  );

  const handleExtract = useCallback(
    async (entry: FileEntry) => {
      try {
        await enqueueExtractOperation(entry.path);
      } catch (error) {
        console.error("Failed to enqueue extraction:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [t]
  );

  const handleGetInfo = useCallback(
    (entry: FileEntry | FileEntry[]) => {
      openFileInfo(entry);
    },
    [openFileInfo]
  );

  const handleRotateImage = useCallback(
    async (entries: FileEntry[], clockwise: boolean) => {
      if (entries.length === 0) return;
      try {
        for (const item of entries) {
          await invoke("rotate_image_file", { path: item.path, clockwise });
        }
        invalidateCache(currentPath);
        onRefresh(true);
      } catch (error) {
        console.error("Failed to rotate image:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [currentPath, onRefresh, t]
  );

  const handleShare = useCallback(
    async (entries: FileEntry[]) => {
      if (entries.length === 0) return;
      try {
        await invoke("share_files_native", { paths: entries.map((e) => e.path) });
      } catch (error) {
        console.error("Failed to share files:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [t]
  );

  const handleToggleFavorite = useCallback(
    (entry: FileEntry) => {
      if (!entry.is_dir) return;
      void toggleFavorite(entry.path);
    },
    [toggleFavorite]
  );

  const isFavorite = useCallback((entry: FileEntry) => favorites.includes(entry.path), [favorites]);

  const handleCopyPath = useCallback(async (entry: FileEntry) => {
    try {
      await navigator.clipboard.writeText(entry.path);
    } catch (e) {
      console.error("Failed to copy path:", e);
    }
  }, []);

  const handleNewFile = useCallback(async () => {
    try {
      const defaultName = t("file_list.untitled_file");
      const newPath = await invoke<string>("create_file_with_history", {
        path: `${currentPath}/${defaultName}`,
      });
      await onRefresh();
      onStartRename(newPath, defaultName);
    } catch (e) {
      console.error("Failed to create file:", e);
    }
  }, [currentPath, onRefresh, onStartRename, t]);

  const handleNewFolder = useCallback(async () => {
    try {
      const defaultName = t("file_list.untitled_folder");
      const newPath = await invoke<string>("create_directory_with_history", {
        path: `${currentPath}/${defaultName}`,
      });
      await onRefresh();
      onStartRename(newPath, defaultName);
    } catch (e) {
      console.error("Failed to create folder:", e);
    }
  }, [currentPath, onRefresh, onStartRename, t]);

  const handleOpenInTerminal = useCallback(async () => {
    try {
      await openWithService.openInDefaultTerminal(currentPath);
    } catch (e) {
      console.error("Failed to open terminal:", e);
    }
  }, [currentPath]);

  const handleShowPackageContents = useCallback(
    (entry: FileEntry) => {
      if (entry.is_dir) {
        onNavigate(entry.path);
      }
    },
    [onNavigate]
  );

  const handleShowOriginal = useCallback(
    async (entry: FileEntry) => {
      try {
        const target = await invoke<string>("resolve_original_path", { path: entry.path });
        const normalized = target.replace(/\/+$/, "");
        const slashIndex = normalized.lastIndexOf("/");
        const parentDir = slashIndex <= 0 ? "/" : normalized.slice(0, slashIndex);
        onNavigate(parentDir, normalized);
      } catch (error) {
        console.error("Failed to resolve original path:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [onNavigate, t]
  );

  const handleToggleTag = useCallback(
    async (entries: FileEntry[], tag: string) => {
      if (entries.length === 0) return;
      try {
        await invoke<string[]>("toggle_file_tag", {
          paths: entries.map((entry) => entry.path),
          tag,
        });
        invalidateCache(currentPath);
        onRefreshRef.current(true);
      } catch (error) {
        console.error("Failed to update Finder tag:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [currentPath, t]
  );

  const handleCopyTo = useCallback(
    async (sourcePaths: string | string[], targetPath: string) => {
      try {
        await enqueueFileOperation({
          kind: "copy",
          paths: Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths],
          destDir: targetPath,
        });
        void onRefresh();
      } catch (error) {
        console.error("Failed to enqueue copy operation:", error);
        toast.error(t("file_list.error_operation", { error: String(error) }));
      }
    },
    [onRefresh, t]
  );

  return {
    handleOpen,
    handleCopy,
    handleCut,
    handlePaste,
    handlePasteAsMove,
    handleDuplicate,
    handleDelete,
    handleDeleteImmediately,
    handleNewFolderWithSelection,
    handleMakeAlias,
    handleCompress,
    handleExtract,
    handleGetInfo,
    handleRotateImage,
    handleShare,
    handleToggleFavorite,
    isFavorite,
    handleCopyPath,
    handleNewFile,
    handleNewFolder,
    handleOpenInTerminal,
    handleShowPackageContents,
    handleShowOriginal,
    handleToggleTag,
    handleCopyTo,
    handleMove: useCallback(
      async (sourcePaths: string | string[], targetPath: string) => {
        try {
          await enqueueFileOperation({
            kind: "move",
            paths: Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths],
            destDir: targetPath,
          });
          // 目标窗口先立即获取一次最新状态；操作完成事件会再次刷新，
          // 源窗口则通过全局目录变化事件同步移除已移动项目。
          void onRefresh();
        } catch (error) {
          console.error("Failed to enqueue move operation:", error);
          toast.error(t("file_list.error_rename", { error: String(error) }));
        }
      },
      [onRefresh, t]
    ),
  };
}
