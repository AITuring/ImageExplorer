import { useEffect, useCallback, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { FileEntry } from "@/types";
import { planLinkedCompanionRenames } from "@/lib/rawJpegPairing";
import { toast } from "@/stores/toast";

interface UseFileRenameOptions {
  entries: FileEntry[];
  editingPath: string | null;
  editValue: string;
  setEditingPath: (path: string | null) => void;
  setEditValue: (value: string) => void;
  setSelectedPath: (path: string) => void;
  onRefresh: () => void;
  getLinkedCompanions?: (path: string) => FileEntry[];
}

interface UseFileRenameResult {
  handleStartRename: (entry: FileEntry) => void;
  handleSubmitRename: () => Promise<void>;
  handleCancelRename: () => void;
}

export function useFileRename({
  entries,
  editingPath,
  editValue,
  setEditingPath,
  setEditValue,
  setSelectedPath,
  onRefresh,
  getLinkedCompanions,
}: UseFileRenameOptions): UseFileRenameResult {
  const { t } = useTranslation();
  // Hold rapidly changing values in refs so handleSubmitRename keeps a stable
  // function reference and never invalidates React.memo on FileGridItem/FileListItem.
  const latestRef = useRef({ entries, editingPath, editValue, onRefresh, getLinkedCompanions });
  useEffect(() => {
    latestRef.current = { entries, editingPath, editValue, onRefresh, getLinkedCompanions };
  });

  // 开始重命名
  const handleStartRename = useCallback(
    (entry: FileEntry) => {
      if (entry.readonly) return;
      setSelectedPath(entry.path);
      setEditingPath(entry.path);
      setEditValue(entry.name);
    },
    [setSelectedPath, setEditingPath, setEditValue]
  );

  // 取消重命名
  const handleCancelRename = useCallback(() => {
    setEditingPath(null);
    setEditValue("");
  }, [setEditingPath, setEditValue]);

  // 提交重命名（折叠成组时同步重命名关联的 JPG/HIF/.xmp 侧车及序列帧）
  const handleSubmitRename = useCallback(async () => {
    const {
      entries: currentEntries,
      editingPath: currentEditingPath,
      editValue: currentEditValue,
      onRefresh: refresh,
      getLinkedCompanions: resolveCompanions,
    } = latestRef.current;

    if (!currentEditingPath || !currentEditValue.trim()) {
      handleCancelRename();
      return;
    }

    const entry = currentEntries.find((e) => e.path === currentEditingPath);
    if (entry && entry.name === currentEditValue) {
      handleCancelRename();
      return;
    }

    const companionPlans =
      entry && resolveCompanions
        ? planLinkedCompanionRenames(entry, currentEditValue, resolveCompanions(entry.path))
        : [];

    try {
      await invoke("rename_with_history", {
        path: currentEditingPath,
        newName: currentEditValue,
      });

      const failedCompanions: string[] = [];
      for (const plan of companionPlans) {
        try {
          await invoke("rename_with_history", {
            path: plan.path,
            newName: plan.newName,
          });
        } catch (companionError) {
          console.error("Failed to rename linked companion:", plan.path, companionError);
          failedCompanions.push(plan.newName);
        }
      }

      if (failedCompanions.length > 0) {
        toast.error(
          t("file_list.error_rename", {
            error: failedCompanions.join(", "),
          })
        );
      }

      refresh();
    } catch (e) {
      console.error("Failed to rename:", e);
      toast.error(t("file_list.error_rename", { error: String(e) }));
    } finally {
      handleCancelRename();
    }
  }, [handleCancelRename, t]);

  // 窗口失焦时取消重命名
  useEffect(() => {
    if (!editingPath) return;

    const handleWindowBlur = () => {
      handleCancelRename();
    };

    window.addEventListener("blur", handleWindowBlur);
    return () => window.removeEventListener("blur", handleWindowBlur);
  }, [editingPath, handleCancelRename]);

  return {
    handleStartRename,
    handleSubmitRename,
    handleCancelRename,
  };
}
