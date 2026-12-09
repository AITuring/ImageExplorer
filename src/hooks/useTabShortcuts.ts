/**
 * useTabShortcuts Hook
 * 单一职责：处理 Tab 相关键盘快捷键及全局原生菜单命令
 */
import { useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useTabs } from "./useTabs";
import { getCurrentKeyboardCommandScope, registerKeyboardCommands } from "@/lib/keyboardShortcuts";
import { useSetting } from "@/hooks/useSetting";
import { registerAppCommands, runRegisteredCommand, type AppCommand } from "@/lib/commands";
import { editCommands } from "@/lib/editCommands";
import { viewModeCommands } from "@/lib/viewModeCommands";
import { useSplitView } from "@/stores/splitView";
import { settingsManager } from "@/lib/store";
import { windowManager } from "@/lib/windowManager";
import { SMART_FOLDER_PREFIX } from "@/constants/config";
import { useTranslation } from "react-i18next";
import { promptAndConnectToServer } from "@/lib/connectServer";

function isModifierPressed(event: KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

function matchesModifiedKey(event: KeyboardEvent, key: string, shift = false): boolean {
  return (
    isModifierPressed(event) &&
    event.key.toLowerCase() === key &&
    event.shiftKey === shift &&
    !event.altKey
  );
}

const FILE_VIEW_ONLY_MENU_COMMANDS = new Set([
  "file.new-file",
  "file.new-folder",
  "file.new-folder-with-selection",
  "file.make-alias",
  "file.delete-immediately",
]);

export function useTabShortcuts() {
  const { t } = useTranslation();
  const { tabs, activeTabId, addTab, closeTab, setActiveTab, activeTab, navigate, homePath } =
    useTabs();
  const [legacyTabNumberShortcuts] = useSetting<boolean>("legacy_cmd_number_tabs", false);
  const [showHiddenFiles] = useSetting<boolean>("show_hidden_files", false);

  const globalMenuCommands = useMemo<AppCommand<void>[]>(() => {
    const activePath = activeTab?.path || homePath || "/";
    const normalizedHome = (homePath || "/").replace(/\/+$/, "");

    const navigateIfExists = async (targetPath: string) => {
      try {
        const exists = await invoke<boolean>("exists", { path: targetPath });
        if (exists) {
          navigate(targetPath);
        }
      } catch (error) {
        console.error("Failed to navigate to folder:", targetPath, error);
      }
    };

    return [
      {
        id: "window.new",
        enabled: () => getCurrentKeyboardCommandScope() === "file-view",
        run: async () => {
          await windowManager.createWindow({ path: activeTab?.path });
        },
      },
      viewModeCommands.icon,
      viewModeCommands.list,
      viewModeCommands.column,
      viewModeCommands.gallery,
      {
        id: "view.toggle-split",
        shortcut: "⌘\\",
        enabled: () => true,
        run: () => {
          useSplitView.getState().toggleSplitView(activePath);
        },
      },
      {
        id: "view.toggle-hidden",
        shortcut: "⇧⌘.",
        enabled: () => true,
        run: () => {
          void settingsManager.set("show_hidden_files", !showHiddenFiles);
        },
      },
      {
        id: "go.enclosing-folder",
        shortcut: "⌘↑",
        enabled: () =>
          Boolean(activePath) && activePath !== "/" && !activePath.startsWith(SMART_FOLDER_PREFIX),
        run: async () => {
          if (activePath === "/" || activePath.startsWith(SMART_FOLDER_PREFIX)) return;
          try {
            const parent = await invoke<string | null>("get_parent_dir", { path: activePath });
            if (parent) navigate(parent);
          } catch (error) {
            console.error("Failed to open enclosing folder:", error);
          }
        },
      },
      {
        id: "go.home",
        shortcut: "⇧⌘H",
        enabled: () => Boolean(normalizedHome),
        run: () => {
          if (normalizedHome) navigate(normalizedHome);
        },
      },
      {
        id: "go.desktop",
        shortcut: "⇧⌘D",
        enabled: () => Boolean(normalizedHome),
        run: () => navigateIfExists(`${normalizedHome}/Desktop`),
      },
      {
        id: "go.documents",
        shortcut: "⇧⌘O",
        enabled: () => Boolean(normalizedHome),
        run: () => navigateIfExists(`${normalizedHome}/Documents`),
      },
      {
        id: "go.downloads",
        shortcut: "⇧⌘L",
        enabled: () => Boolean(normalizedHome),
        run: () => navigateIfExists(`${normalizedHome}/Downloads`),
      },
      {
        id: "go.applications",
        shortcut: "⇧⌘A",
        enabled: () => true,
        run: () => navigateIfExists("/Applications"),
      },
    ];
  }, [activeTab?.path, homePath, navigate, showHiddenFiles]);

  const connectServerCommand = useMemo<AppCommand<void>>(
    () => ({
      id: "go.connect-to-server",
      enabled: () => getCurrentKeyboardCommandScope() === "file-view",
      run: async () => {
        await promptAndConnectToServer(t("sidebar.connect_server_prompt"), (error) =>
          t("sidebar.connect_server_failed", { error })
        );
      },
    }),
    [t]
  );

  useEffect(() => {
    return registerAppCommands([...globalMenuCommands, connectServerCommand, ...editCommands]);
  }, [connectServerCommand, globalMenuCommands]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void listen<string>("app-command", ({ payload }) => {
      if (
        FILE_VIEW_ONLY_MENU_COMMANDS.has(payload) &&
        getCurrentKeyboardCommandScope() !== "file-view"
      ) {
        return;
      }
      runRegisteredCommand(payload);
    })
      .then((dispose) => {
        if (cancelled) {
          dispose();
        } else {
          unlisten = dispose;
        }
      })
      .catch((error) => console.error("Failed to register the app command listener:", error));

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    return registerKeyboardCommands([
      {
        id: "tabs.new",
        scope: "file-view",
        matches: (event) => matchesModifiedKey(event, "t"),
        run: () => addTab(activeTab?.path || "/"),
      },
      {
        id: "tabs.close",
        scope: "file-view",
        matches: (event) => matchesModifiedKey(event, "w"),
        enabled: () => tabs.length > 1,
        run: () => closeTab(activeTabId),
      },
      {
        id: "tabs.previous",
        scope: "file-view",
        matches: (event) =>
          isModifierPressed(event) &&
          event.code === "BracketLeft" &&
          event.shiftKey &&
          !event.altKey,
        enabled: () => tabs.findIndex((tab) => tab.id === activeTabId) > 0,
        run: () => {
          const currentIndex = tabs.findIndex((tab) => tab.id === activeTabId);
          if (currentIndex > 0) setActiveTab(tabs[currentIndex - 1].id);
        },
      },
      {
        id: "tabs.next",
        scope: "file-view",
        matches: (event) =>
          isModifierPressed(event) &&
          event.code === "BracketRight" &&
          event.shiftKey &&
          !event.altKey,
        enabled: () => tabs.findIndex((tab) => tab.id === activeTabId) < tabs.length - 1,
        run: () => {
          const currentIndex = tabs.findIndex((tab) => tab.id === activeTabId);
          if (currentIndex < tabs.length - 1) setActiveTab(tabs[currentIndex + 1].id);
        },
      },
      {
        id: "go.connect-to-server",
        scope: "file-view",
        matches: (event) => matchesModifiedKey(event, "k"),
        run: () => {
          void promptAndConnectToServer(t("sidebar.connect_server_prompt"), (error) =>
            t("sidebar.connect_server_failed", { error })
          );
        },
      },
      {
        id: "tabs.switch-by-number",
        scope: "file-view",
        matches: (event) =>
          isModifierPressed(event) && !event.shiftKey && !event.altKey && /^[1-9]$/.test(event.key),
        enabled: () => legacyTabNumberShortcuts,
        run: (event) => {
          const targetIndex = Number.parseInt(event.key, 10) - 1;
          const targetTab = tabs[targetIndex];
          if (targetTab) setActiveTab(targetTab.id);
        },
      },
    ]);
  }, [tabs, activeTabId, activeTab, addTab, closeTab, setActiveTab, legacyTabNumberShortcuts, t]);
}
