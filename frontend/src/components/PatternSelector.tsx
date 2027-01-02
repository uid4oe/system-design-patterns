import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { LOCAL_PATTERNS } from "../engine/local-registry.ts";
import { resolveRovingIndex } from "../engine/shortcuts.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";
import { PatternIcon } from "./PatternIcons.tsx";

interface PatternSelectorProps {
  selected: string;
  onSelect: (pattern: string) => void;
  isComputing?: boolean;
  isRunning?: boolean;
}

export const PatternSelector = memo(function PatternSelector({
  selected,
  onSelect,
  isComputing = false,
  isRunning = false,
}: PatternSelectorProps) {
  const reducedMotion = usePrefersReducedMotion();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const hasMountedRef = useRef(false);
  const [overflow, setOverflow] = useState({ left: false, right: false });

  const updateOverflow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    const left = el.scrollLeft > 2;
    const right = maxScroll > 2 && el.scrollLeft < maxScroll - 2;
    setOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    updateOverflow();
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateOverflow]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const activeButton = buttonRefs.current[selected];
    const isInitial = !hasMountedRef.current;
    hasMountedRef.current = true;
    if (!scroller || !activeButton) return;
    const targetLeft = Math.max(
      0,
      activeButton.offsetLeft - (scroller.clientWidth - activeButton.offsetWidth) / 2,
    );
    if (typeof scroller.scrollTo === "function") {
      scroller.scrollTo({
        left: targetLeft,
        behavior: isInitial || reducedMotion ? "auto" : "smooth",
      });
    } else {
      scroller.scrollLeft = targetLeft;
    }
    updateOverflow();
  }, [selected, reducedMotion, updateOverflow]);

  const handleSelect = useCallback(
    (name: string) => {
      if (name !== selected && !isComputing) {
        onSelect(name);
      }
    },
    [selected, onSelect, isComputing],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      if (isComputing) return;
      const nextIndex = resolveRovingIndex(event.key, index, LOCAL_PATTERNS.length);
      if (nextIndex === null) return;
      event.preventDefault();
      const targetPattern = LOCAL_PATTERNS[nextIndex];
      if (!targetPattern) return;
      buttonRefs.current[targetPattern.name]?.focus();
    },
    [isComputing],
  );

  return (
    <nav aria-label="Patterns" className="relative min-w-0 max-w-full">
      <div
        ref={scrollerRef}
        onScroll={updateOverflow}
        data-arrow-nav="true"
        className="relative flex items-center gap-1.5 lg:gap-1 overflow-x-auto no-scrollbar max-w-full px-1.5 py-1"
      >
        {LOCAL_PATTERNS.map((pattern, index) => {
          const isActive = pattern.name === selected;
          return (
            <button
              key={pattern.name}
              ref={(el) => {
                buttonRefs.current[pattern.name] = el;
              }}
              type="button"
              onClick={() => handleSelect(pattern.name)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              aria-pressed={isActive}
              disabled={isComputing && !isActive}
              className={`sdp-dock-pill min-h-11 lg:min-h-0 shrink-0 rounded-xl px-3 lg:px-2.5 py-2 lg:py-1.5 text-[12.5px] lg:text-[12px] font-medium motion-safe:active:scale-[0.98] flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                isActive
                  ? "sdp-dock-pill-active bg-[var(--color-accent-solid)] text-white focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-canvas)]"
                  : isComputing
                    ? "text-[var(--color-text-tertiary)] opacity-40 cursor-not-allowed"
                    : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
              }`}
              title={`${pattern.displayName} (shortcut ${index + 1}) — ${pattern.description}`}
            >
              <PatternIcon name={pattern.name} />
              <span className="whitespace-nowrap">{pattern.displayName}</span>
              {isActive && isRunning && (
                reducedMotion ? (
                  <span
                    aria-hidden="true"
                    className="sdp-status-dot h-2 w-2 rounded-full bg-current opacity-90"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="sdp-spinner h-3 w-3 rounded-full border-[1.5px] border-current/40 border-t-current animate-spin-slow"
                  />
                )
              )}
            </button>
          );
        })}
      </div>

      {overflow.left && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-[var(--color-fade-surface)] to-transparent rounded-l-xl"
        />
      )}
      {overflow.right && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--color-fade-surface)] to-transparent rounded-r-xl"
        />
      )}
    </nav>
  );
});
