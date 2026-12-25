import { useSyncExternalStore } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const listeners = new Set<() => void>();
let activeMql: MediaQueryList | null = null;
let detachActiveListener: (() => void) | null = null;
let eventMatchesOverride: boolean | null = null;

function getMediaQueryList(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

function handleChange(event: MediaQueryListEvent): void {
  eventMatchesOverride =
    typeof event?.matches === "boolean"
      ? event.matches
      : (activeMql?.matches ?? false);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (listeners.size === 1) {
    const mql = getMediaQueryList();
    if (mql) {
      activeMql = mql;
      eventMatchesOverride = null;
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", handleChange);
        detachActiveListener = () => {
          mql.removeEventListener("change", handleChange);
        };
      } else if (typeof mql.addListener === "function") {
        mql.addListener(handleChange);
        detachActiveListener = () => {
          mql.removeListener(handleChange);
        };
      }
    }
  }

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachActiveListener?.();
      detachActiveListener = null;
      activeMql = null;
      eventMatchesOverride = null;
    }
  };
}

function getSnapshot(): boolean {
  if (eventMatchesOverride !== null) {
    return eventMatchesOverride;
  }
  return activeMql?.matches ?? getMediaQueryList()?.matches ?? false;
}

function getServerSnapshot(): boolean {
  return false;
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
