import { memo } from "react";
import { IS_STANDALONE } from "../engine/local-registry.ts";
import type { Theme } from "../engine/theme.ts";
import type { AppView } from "../engine/url-state.ts";
import type { EngineMode } from "../types.ts";
import { MoonIcon, SunIcon } from "./UiIcons.tsx";

export type MobileView = "learn" | "lab";

export interface AppHeaderProps {
  appView: AppView;
  mobileView: MobileView;
  effectiveMode: EngineMode;
  isComputing: boolean;
  theme?: Theme;
  onToggleTheme?: () => void;
  onChangeAppView: (view: AppView) => void;
  onChangeMobileView: (view: MobileView) => void;
  onChangeEngineMode: (mode: EngineMode) => void;
  onOpenShortcuts: () => void;
}

export const AppHeader = memo(function AppHeader({
  appView,
  mobileView,
  effectiveMode,
  isComputing,
  theme = "light",
  onToggleTheme,
  onChangeAppView,
  onChangeMobileView,
  onChangeEngineMode,
  onOpenShortcuts,
}: AppHeaderProps) {
  const isDark = theme === "dark";
  const themeToggleLabel = isDark
    ? "Switch to light mode"
    : "Switch to dark mode";

  return (
    <header className="shrink-0 flex items-center justify-between gap-2 px-2 sm:px-3 py-1 flex-wrap">
      <div className="flex items-center gap-2 min-w-0">
        <h1 className="text-[15px] font-semibold text-[var(--color-text-primary)] tracking-tight truncate m-0">
          System Design Patterns
        </h1>
        <a
          href="https://github.com/uid4oe/system-design-patterns"
          target="_blank"
          rel="noopener noreferrer"
          className="min-h-11 min-w-11 lg:min-h-7 lg:min-w-7 inline-flex items-center justify-center text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition motion-safe:active:scale-[0.96] shrink-0 rounded-lg"
          title="uid4oe/system-design-patterns"
          aria-label="GitHub repository (opens in new tab)"
        >
          <svg
            className="h-4 w-4"
            fill="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
          </svg>
        </a>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
        <nav
          aria-label="Primary view"
          className="flex items-center rounded-xl glass-strong p-0.5 text-[12px] lg:text-[11px]"
        >
          <button
            type="button"
            aria-current={appView === "overview" ? "page" : undefined}
            onClick={() => onChangeAppView("overview")}
            title="Pattern Comparison Matrix (shortcut O)"
            className={`min-h-11 lg:min-h-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 font-semibold transition motion-safe:active:scale-[0.98] ${
              appView === "overview"
                ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
            }`}
          >
            Overview
          </button>
          <button
            type="button"
            aria-current={appView === "lab" ? "page" : undefined}
            onClick={() => onChangeAppView("lab")}
            title="Interactive Simulation Lab (shortcut O)"
            className={`min-h-11 lg:min-h-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 font-semibold transition motion-safe:active:scale-[0.98] ${
              appView === "lab"
                ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
            }`}
          >
            Lab
          </button>
        </nav>

        {appView === "lab" && (
          <div
            role="group"
            aria-label="Mobile lab panel"
            className="flex lg:hidden items-center rounded-xl glass-strong p-0.5 text-[12px]"
          >
            <button
              id="mobile-tab-learn"
              type="button"
              aria-pressed={mobileView === "learn"}
              aria-controls="panel-learn"
              onClick={() => onChangeMobileView("learn")}
              className={`min-h-11 rounded-lg px-3 py-2 font-semibold transition motion-safe:active:scale-[0.98] ${
                mobileView === "learn"
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              }`}
            >
              Guide
            </button>
            <button
              id="mobile-tab-lab"
              type="button"
              aria-pressed={mobileView === "lab"}
              aria-controls="panel-workbench"
              onClick={() => onChangeMobileView("lab")}
              className={`min-h-11 rounded-lg px-3 py-2 font-semibold transition motion-safe:active:scale-[0.98] ${
                mobileView === "lab"
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              }`}
            >
              Sim
            </button>
          </div>
        )}

        {IS_STANDALONE ? null : (
          <div
            role="group"
            aria-label="Simulation engine mode"
            className="flex items-center rounded-xl glass-strong p-0.5 text-[12px] lg:text-[11px]"
          >
            <button
              type="button"
              onClick={() => onChangeEngineMode("browser")}
              disabled={isComputing}
              aria-pressed={effectiveMode === "browser"}
              className={`min-h-11 lg:min-h-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 font-semibold transition motion-safe:active:scale-[0.98] disabled:opacity-40 ${
                effectiveMode === "browser"
                  ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              }`}
            >
              Browser
            </button>
            <button
              type="button"
              onClick={() => onChangeEngineMode("server")}
              disabled={isComputing}
              aria-pressed={effectiveMode === "server"}
              className={`min-h-11 lg:min-h-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 font-semibold transition motion-safe:active:scale-[0.98] disabled:opacity-40 ${
                effectiveMode === "server"
                  ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
              }`}
            >
              Server
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={themeToggleLabel}
          title={themeToggleLabel}
          className="inline-flex h-11 w-11 lg:h-7 lg:w-7 items-center justify-center rounded-xl glass-strong text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] transition motion-safe:active:scale-[0.96]"
        >
          {isDark ? (
            <SunIcon className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
          ) : (
            <MoonIcon className="h-4 w-4 lg:h-3.5 lg:w-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
          className="inline-flex h-11 w-11 lg:h-7 lg:w-7 items-center justify-center rounded-xl glass-strong text-[13px] lg:text-[11.5px] font-bold text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] transition motion-safe:active:scale-[0.96]"
        >
          ?
        </button>
      </div>
    </header>
  );
});
