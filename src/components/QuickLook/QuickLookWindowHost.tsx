import { useCallback, useEffect, useState } from "react";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { QuickLook } from "./index";
import {
  QUICK_LOOK_EVENT_ACTION,
  QUICK_LOOK_EVENT_ENTRIES,
  QUICK_LOOK_EVENT_READY,
  QUICK_LOOK_EVENT_STATE,
  resetQuickLookWindowGeometryTracking,
  type QuickLookWindowAction,
  type QuickLookWindowEntriesPayload,
  type QuickLookWindowStatePayload,
} from "@/lib/quickLookWindow";
import type { FileEntry } from "@/types";
import type { PhotoFlag } from "@/lib/photoCulling";

interface QuickLookHostState extends QuickLookWindowStatePayload {
  entries: FileEntry[];
}

export function QuickLookWindowHost() {
  const [state, setState] = useState<QuickLookHostState | null>(null);

  const sendAction = useCallback(async (action: QuickLookWindowAction) => {
    try {
      await emitTo(action.targetWindowId, QUICK_LOOK_EVENT_ACTION, action);
    } catch {
      await emit(QUICK_LOOK_EVENT_ACTION, action).catch(() => {});
    }
  }, []);

  const hideAndNotifyClose = useCallback(
    async (openerWindowId: string) => {
      resetQuickLookWindowGeometryTracking();
      setState(null);
      if (openerWindowId) {
        await sendAction({ type: "close", targetWindowId: openerWindowId });
      }
      const current = getCurrentWebviewWindow();
      await current.hide().catch(() => {});
      if (openerWindowId) {
        const opener = await WebviewWindow.getByLabel(openerWindowId).catch(() => null);
        await opener?.setFocus().catch(() => {});
      }
    },
    [sendAction]
  );

  useEffect(() => {
    let cancelled = false;
    let unlistenState: (() => void) | null = null;
    let unlistenEntries: (() => void) | null = null;
    let unlistenClose: (() => void) | null = null;

    const current = getCurrentWebviewWindow();

    void listen<QuickLookWindowEntriesPayload>(QUICK_LOOK_EVENT_ENTRIES, (event) => {
      if (cancelled) return;
      const payload = event.payload;
      if (!payload || !Array.isArray(payload.entries)) return;
      setState((prev) => {
        if (!prev || prev.openerWindowId !== payload.openerWindowId) return prev;
        return { ...prev, entries: payload.entries };
      });
    }).then((unlisten) => {
      if (cancelled) {
        unlisten();
      } else {
        unlistenEntries = unlisten;
      }
    });

    void listen<QuickLookWindowStatePayload>(QUICK_LOOK_EVENT_STATE, (event) => {
      if (cancelled) return;
      const payload = event.payload;
      if (!payload?.entry) {
        resetQuickLookWindowGeometryTracking();
        setState(null);
        return;
      }
      setState((prev) => ({
        ...payload,
        entries:
          payload.entries ?? (prev?.openerWindowId === payload.openerWindowId ? prev.entries : []),
      }));
    }).then((unlisten) => {
      if (cancelled) {
        unlisten();
      } else {
        unlistenState = unlisten;
        void emit(QUICK_LOOK_EVENT_READY);
      }
    });

    void current
      .onCloseRequested((event) => {
        event.preventDefault();
        setState((prev) => {
          const openerId = prev?.openerWindowId ?? "";
          void hideAndNotifyClose(openerId);
          return null;
        });
      })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          unlistenClose = unlisten;
        }
      });

    return () => {
      cancelled = true;
      unlistenState?.();
      unlistenEntries?.();
      unlistenClose?.();
    };
  }, [hideAndNotifyClose]);

  const openerWindowId = state?.openerWindowId ?? "";

  const handleClose = useCallback(() => {
    void hideAndNotifyClose(openerWindowId);
  }, [hideAndNotifyClose, openerWindowId]);

  const handleNavigate = useCallback(
    (entry: FileEntry) => {
      if (!openerWindowId) return;
      setState((prev) => (prev ? { ...prev, entry } : prev));
      void sendAction({ type: "navigate", targetWindowId: openerWindowId, path: entry.path });
    },
    [openerWindowId, sendAction]
  );

  const handleToggleTag = useCallback(
    (entry: FileEntry, tag: string) => {
      if (!openerWindowId) return;
      void sendAction({
        type: "toggleTag",
        targetWindowId: openerWindowId,
        path: entry.path,
        tag,
      });
    },
    [openerWindowId, sendAction]
  );

  const handleSetRating = useCallback(
    (entry: FileEntry, rating: number) => {
      if (!openerWindowId) return;
      void sendAction({
        type: "setRating",
        targetWindowId: openerWindowId,
        path: entry.path,
        rating,
      });
    },
    [openerWindowId, sendAction]
  );

  const handleSetFlag = useCallback(
    (entry: FileEntry, flag: PhotoFlag) => {
      if (!openerWindowId) return;
      void sendAction({
        type: "setFlag",
        targetWindowId: openerWindowId,
        path: entry.path,
        flag,
      });
    },
    [openerWindowId, sendAction]
  );

  const handleDelete = useCallback(
    async (entry: FileEntry) => {
      if (!openerWindowId) return;
      await sendAction({ type: "delete", targetWindowId: openerWindowId, path: entry.path });
    },
    [openerWindowId, sendAction]
  );

  const handleExtract = useCallback(
    (entry: FileEntry) => {
      if (!openerWindowId) return;
      void sendAction({ type: "extract", targetWindowId: openerWindowId, path: entry.path });
    },
    [openerWindowId, sendAction]
  );

  if (!state?.entry) {
    return <div className="bg-background h-screen w-screen" />;
  }

  return (
    <QuickLook
      standalone
      entry={state.entry}
      entries={state.entries}
      entryAnalysis={state.entryAnalysis}
      cullingState={state.cullingState}
      autoAdvance={state.autoAdvance}
      onClose={handleClose}
      onNavigate={handleNavigate}
      onToggleTag={handleToggleTag}
      onSetRating={handleSetRating}
      onSetFlag={handleSetFlag}
      onDelete={handleDelete}
      onExtract={handleExtract}
    />
  );
}
