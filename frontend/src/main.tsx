import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

const searchParams = new URLSearchParams(window.location.search);
const initialView = searchParams.get("view");
const initialTab = searchParams.get("tab");
if (initialView !== "overview" && (!initialTab || initialTab === "simulate")) {
  void import("./components/TopologyView.tsx").catch(() => undefined);
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary sectionName="Application">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
