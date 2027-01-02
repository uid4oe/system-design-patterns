import { memo, useEffect, useRef } from "react";
import { CloseIcon } from "./UiIcons.tsx";

interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
  shortcutsEnabled?: boolean;
  onToggleShortcutsEnabled?: (enabled: boolean) => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SHORTCUTS: { keys: string[]; action: string }[] = [
  { keys: ["Space"], action: "Play / pause timeline or run current scenario (Simulate)" },
  { keys: ["←", "→"], action: "Step backward / forward across simulation events (Simulate)" },
  { keys: ["←", "→", "Home", "End"], action: "Inspect data points on a focused metrics chart (Simulate)" },
  { keys: ["R"], action: "Replay timeline from step 0 (Simulate)" },
  { keys: ["Shift", "R"], action: "Reset simulation state (Simulate)" },
  { keys: ["1", "–", "7"], action: "Quick-switch between the 7 patterns" },
  { keys: ["O"], action: "Toggle Overview Comparison Matrix & Lab" },
  { keys: ["?"], action: "Toggle this shortcuts help panel" },
  { keys: ["Esc"], action: "Close shortcuts help, share menu, fault panel, tooltip, or node inspector" },
];

export const ShortcutsDialog = memo(function ShortcutsDialog({
  open,
  onClose,
  shortcutsEnabled = true,
  onToggleShortcutsEnabled,
}: ShortcutsDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => {
            if (prev.isConnected) {
              prev.focus();
            }
          });
        } else {
          prev.focus();
        }
      }
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 dark:bg-black/65 backdrop-blur-xs p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-dialog-title"
        aria-describedby="shortcuts-dialog-subtitle"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto custom-scrollbar rounded-2xl sdp-popover-surface border border-[var(--color-border-strong)] p-4 sm:p-5 space-y-3 animate-panel-enter"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2
              id="shortcuts-dialog-title"
              className="text-[14px] font-bold text-[var(--color-text-primary)]"
            >
              Keyboard Shortcuts
            </h2>
            <p
              id="shortcuts-dialog-subtitle"
              className="text-[11px] text-[var(--color-text-tertiary)]"
            >
              Shortcuts pause automatically while typing in inputs.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="min-h-11 min-w-11 lg:min-h-7 lg:min-w-7 shrink-0 inline-flex items-center justify-center rounded-lg text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition motion-safe:active:scale-[0.95]"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--color-border-control)] bg-[var(--color-surface-tertiary)] px-3 py-2">
          <div className="min-w-0">
            <span
              id="single-key-shortcuts-label"
              className="block text-[12px] font-semibold text-[var(--color-text-primary)]"
            >
              Single-key shortcuts
            </span>
            <span className="block text-[11px] text-[var(--color-text-tertiary)]">
              Enable or disable O, 1–7, R, Shift+R, and ?
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={shortcutsEnabled}
            aria-labelledby="single-key-shortcuts-label"
            onClick={() => onToggleShortcutsEnabled?.(!shortcutsEnabled)}
            className="group inline-flex min-h-11 min-w-11 lg:min-h-7 lg:min-w-0 items-center justify-end shrink-0 rounded-full focus-visible:outline-none"
          >
            <span
              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors group-focus-visible:ring-2 group-focus-visible:ring-[var(--color-accent)] group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-[var(--color-canvas)] ${
                shortcutsEnabled ? "bg-[var(--color-accent-solid)]" : "bg-zinc-500 dark:bg-zinc-600"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                  shortcutsEnabled ? "translate-x-[18px]" : "translate-x-1"
                }`}
              />
            </span>
          </button>
        </div>

        <ul className="divide-y divide-[var(--color-border-light)]">
          {SHORTCUTS.map((item) => (
            <li
              key={item.action}
              className="flex items-center justify-between gap-3 py-2 text-[12px]"
            >
              <span className="text-[var(--color-text-secondary)]">
                {item.action}
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {item.keys.map((key, idx) =>
                  key === "–" ? (
                    <span key={`${key}-${idx}`} className="text-[11px] text-[var(--color-text-tertiary)]">
                      –
                    </span>
                  ) : (
                    <kbd
                      key={`${key}-${idx}`}
                      className="rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-tertiary)] px-1.5 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--color-text-primary)]"
                    >
                      {key}
                    </kbd>
                  ),
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
});
