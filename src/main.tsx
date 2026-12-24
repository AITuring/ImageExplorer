import "./lib/webkitDevPerformanceGuard";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import "./lib/i18n";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeProvider } from "@/components/ThemeProvider";
import { TabsProvider } from "@/contexts/TabsContext";
import { QuickLookWindowHost } from "@/components/QuickLook/QuickLookWindowHost";

const isQuickLookWindow =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("mode") === "quicklook";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ThemeProvider defaultTheme="system" storageKey="app-theme">
        {isQuickLookWindow ? (
          <QuickLookWindowHost />
        ) : (
          <TabsProvider>
            <App />
          </TabsProvider>
        )}
      </ThemeProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
