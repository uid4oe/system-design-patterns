import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

interface EffectRecord {
  deps: readonly unknown[] | undefined;
  effect: () => void | (() => void);
  cleanup?: () => void;
  pending: boolean;
}

interface HookRuntime {
  slots: unknown[];
  effects: EffectRecord[];
  slotIdx: number;
  mounted: boolean;
  dirty: boolean;
  inBatch: boolean;
  microtaskScheduled: boolean;
  renderFn: (() => unknown) | null;
  latestValue: unknown;
  flushRender: () => void;
  scheduleFlush: () => void;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

const hookEnv = vi.hoisted(() => {
  let activeRuntime: HookRuntime | null = null;
  return {
    getRuntime: () => activeRuntime,
    setRuntime: (rt: HookRuntime | null) => {
      activeRuntime = rt;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useState(initial);
      const idx = rt.slotIdx++;
      if (!(idx in rt.slots)) {
        rt.slots[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        if (!rt.mounted) return;
        const prev = rt.slots[idx] as T;
        const resolved =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (Object.is(prev, resolved)) return;
        rt.slots[idx] = resolved;
        rt.dirty = true;
        if (!rt.inBatch) {
          rt.scheduleFlush();
        }
      };
      return [rt.slots[idx] as T, setState] as const;
    },
    useRef<T>(initial: T) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useRef(initial);
      const idx = rt.slotIdx++;
      if (!(idx in rt.slots)) {
        rt.slots[idx] = { current: initial };
      }
      return rt.slots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useCallback(fn, deps);
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as
        | { fn: T; deps: readonly unknown[] }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        rt.slots[idx] = { fn, deps };
      }
      return (rt.slots[idx] as { fn: T }).fn;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useEffect(effect, deps);
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as EffectRecord | undefined;
      if (!existing) {
        const rec: EffectRecord = { deps, effect, pending: true };
        rt.slots[idx] = rec;
        rt.effects.push(rec);
      } else if (deps === undefined || depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
  };
});

function mountHook<T>(renderTarget: () => T) {
  const rt: HookRuntime = {
    slots: [],
    effects: [],
    slotIdx: 0,
    mounted: true,
    dirty: false,
    inBatch: false,
    microtaskScheduled: false,
    renderFn: renderTarget,
    latestValue: undefined,
    flushRender() {
      if (!rt.mounted || !rt.renderFn) return;
      let iterations = 0;
      do {
        rt.dirty = false;
        rt.slotIdx = 0;
        const prev = hookEnv.getRuntime();
        hookEnv.setRuntime(rt);
        try {
          rt.latestValue = rt.renderFn();
        } finally {
          hookEnv.setRuntime(prev);
        }
        const pendingEffects = rt.effects.filter((e) => e.pending);
        for (const rec of pendingEffects) {
          rec.pending = false;
          rec.cleanup?.();
          rec.cleanup = undefined;
          const result = rec.effect();
          if (typeof result === "function") {
            rec.cleanup = result;
          }
        }
        iterations++;
        if (iterations > 50) {
          throw new Error("Exceeded maximum hook render iterations");
        }
      } while (rt.dirty && rt.mounted);
    },
    scheduleFlush() {
      if (rt.microtaskScheduled || !rt.mounted) return;
      rt.microtaskScheduled = true;
      queueMicrotask(() => {
        rt.microtaskScheduled = false;
        rt.flushRender();
      });
    },
  };

  rt.flushRender();

  return {
    get current() {
      return rt.latestValue as T;
    },
    act<R>(fn: () => R): R {
      rt.inBatch = true;
      try {
        return fn();
      } finally {
        rt.inBatch = false;
        if (rt.dirty) {
          rt.flushRender();
        }
      }
    },
    unmount() {
      if (!rt.mounted) return;
      rt.mounted = false;
      for (const rec of rt.effects) {
        rec.cleanup?.();
        rec.cleanup = undefined;
      }
    },
  };
}

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  THEME_META_COLORS,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemTheme,
  isTheme,
  readStoredTheme,
  resolveInitialTheme,
  writeStoredTheme,
} from "../engine/theme.ts";
import { useTheme } from "../hooks/useTheme.ts";
import { AppHeader } from "../components/AppHeader.tsx";

const FRONTEND_ROOT = resolve(import.meta.dirname, "../..");
const THEME_INIT_SCRIPT = readFileSync(
  resolve(FRONTEND_ROOT, "public/theme-init.js"),
  "utf-8",
);
const INDEX_HTML = readFileSync(
  resolve(FRONTEND_ROOT, "index.html"),
  "utf-8",
);
const INDEX_CSS = readFileSync(
  resolve(FRONTEND_ROOT, "src/index.css"),
  "utf-8",
);
const TOPOLOGY_CSS = readFileSync(
  resolve(FRONTEND_ROOT, "src/components/TopologyView.css"),
  "utf-8",
);

interface MockDomEnv {
  attributes: Record<string, string>;
  classes: Set<string>;
  style: { colorScheme: string };
  metaContent: string;
  storageMap: Map<string, string>;
  getItemCalls: number;
  sessionStorage: Storage;
  storageListeners: Set<(event: StorageEvent) => void>;
  mediaListeners: Set<(event: MediaQueryListEvent) => void>;
  setPrefersDark: (next: boolean) => void;
  dispatchStorage: (
    key: string | null,
    newValue: string | null,
    storageArea?: Storage | null,
  ) => void;
  document: Document;
  window: Window;
}

function createMockThemeEnv(options?: {
  initialStorage?: Record<string, string>;
  prefersDark?: boolean;
  blockStorage?: boolean;
  throwOnStorageGetter?: boolean;
  throwOnMatchMedia?: boolean;
  omitMediaListeners?: boolean;
}): MockDomEnv {
  const attributes: Record<string, string> = {};
  const classes = new Set<string>();
  const style = { colorScheme: "" };
  let metaContent = THEME_META_COLORS.light;
  let prefersDark = options?.prefersDark ?? false;
  let getItemCalls = 0;

  const storageMap = new Map<string, string>(
    Object.entries(options?.initialStorage ?? {}),
  );
  const storageListeners = new Set<(event: StorageEvent) => void>();
  const mediaListeners = new Set<(event: MediaQueryListEvent) => void>();

  const securityError = () => {
    const err = new Error("SecurityError: storage access blocked");
    err.name = "SecurityError";
    return err;
  };

  const storageImpl = {
    getItem(key: string) {
      getItemCalls += 1;
      if (options?.blockStorage) throw securityError();
      return storageMap.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options?.blockStorage) throw securityError();
      storageMap.set(key, value);
    },
    removeItem(key: string) {
      if (options?.blockStorage) throw securityError();
      storageMap.delete(key);
    },
  };

  const sessionStorageImpl = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  } as unknown as Storage;

  const metaEl = {
    setAttribute(name: string, value: string) {
      if (name === "content") metaContent = value;
    },
    getAttribute(name: string) {
      return name === "content" ? metaContent : null;
    },
  };

  const mockDocument = {
    documentElement: {
      setAttribute(name: string, value: string) {
        attributes[name] = value;
      },
      getAttribute(name: string) {
        return attributes[name] ?? null;
      },
      classList: {
        toggle(token: string, force?: boolean) {
          const shouldAdd = force === undefined ? !classes.has(token) : force;
          if (shouldAdd) {
            classes.add(token);
            return true;
          }
          classes.delete(token);
          return false;
        },
        contains(token: string) {
          return classes.has(token);
        },
      },
      style,
    },
    querySelector(selector: string) {
      return selector === 'meta[name="theme-color"]' ? metaEl : null;
    },
  } as unknown as Document;

  const mockWindow: Record<string, unknown> = {
    matchMedia(_query: string) {
      if (options?.throwOnMatchMedia) {
        throw new Error("matchMedia unavailable");
      }
      if (options?.omitMediaListeners) {
        return {
          get matches() {
            return prefersDark;
          },
        };
      }
      return {
        get matches() {
          return prefersDark;
        },
        addEventListener(_type: string, listener: (e: MediaQueryListEvent) => void) {
          mediaListeners.add(listener);
        },
        removeEventListener(_type: string, listener: (e: MediaQueryListEvent) => void) {
          mediaListeners.delete(listener);
        },
      };
    },
    addEventListener(type: string, listener: (e: StorageEvent) => void) {
      if (type === "storage") storageListeners.add(listener);
    },
    removeEventListener(type: string, listener: (e: StorageEvent) => void) {
      if (type === "storage") storageListeners.delete(listener);
    },
  };

  if (options?.throwOnStorageGetter) {
    Object.defineProperty(mockWindow, "localStorage", {
      configurable: true,
      get() {
        throw securityError();
      },
    });
  } else {
    mockWindow["localStorage"] = storageImpl;
  }

  return {
    attributes,
    classes,
    style,
    get metaContent() {
      return metaContent;
    },
    storageMap,
    get getItemCalls() {
      return getItemCalls;
    },
    sessionStorage: sessionStorageImpl,
    storageListeners,
    mediaListeners,
    setPrefersDark(next: boolean) {
      prefersDark = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of mediaListeners) {
        listener(event);
      }
    },
    dispatchStorage(
      key: string | null,
      newValue: string | null,
      storageArea: Storage | null = options?.throwOnStorageGetter
        ? null
        : (storageImpl as unknown as Storage),
    ) {
      const event = { key, newValue, storageArea } as StorageEvent;
      for (const listener of storageListeners) {
        listener(event);
      }
    },
    document: mockDocument,
    window: mockWindow as unknown as Window,
  };
}

function runPrePaintInitScript(env: MockDomEnv): void {
  const sandbox = {
    window: env.window,
    document: env.document,
  };
  vm.runInNewContext(THEME_INIT_SCRIPT, sandbox);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pre-paint theme-init.js script & CSP contracts", () => {
  it("applies stored dark and light preferences before first paint and updates theme-color", () => {
    const darkEnv = createMockThemeEnv({
      initialStorage: { [THEME_STORAGE_KEY]: "dark" },
      prefersDark: false,
    });
    runPrePaintInitScript(darkEnv);
    expect(darkEnv.attributes["data-theme"]).toBe("dark");
    expect(darkEnv.classes.has("dark")).toBe(true);
    expect(darkEnv.style.colorScheme).toBe("dark");
    expect(darkEnv.metaContent).toBe("#070709");

    const lightEnv = createMockThemeEnv({
      initialStorage: { [THEME_STORAGE_KEY]: "light" },
      prefersDark: true,
    });
    runPrePaintInitScript(lightEnv);
    expect(lightEnv.attributes["data-theme"]).toBe("light");
    expect(lightEnv.classes.has("dark")).toBe(false);
    expect(lightEnv.style.colorScheme).toBe("light");
    expect(lightEnv.metaContent).toBe("#faf9f7");
  });

  it("falls back to prefers-color-scheme when storage is empty, invalid, or blocked by SecurityError", () => {
    const sysDarkEnv = createMockThemeEnv({ prefersDark: true });
    runPrePaintInitScript(sysDarkEnv);
    expect(sysDarkEnv.attributes["data-theme"]).toBe("dark");
    expect(sysDarkEnv.classes.has("dark")).toBe(true);
    expect(sysDarkEnv.style.colorScheme).toBe("dark");

    const invalidStoredEnv = createMockThemeEnv({
      initialStorage: { [THEME_STORAGE_KEY]: "sepia" },
      prefersDark: true,
    });
    runPrePaintInitScript(invalidStoredEnv);
    expect(invalidStoredEnv.attributes["data-theme"]).toBe("dark");

    const blockedDarkEnv = createMockThemeEnv({
      throwOnStorageGetter: true,
      prefersDark: true,
    });
    expect(() => runPrePaintInitScript(blockedDarkEnv)).not.toThrow();
    expect(blockedDarkEnv.attributes["data-theme"]).toBe("dark");
    expect(blockedDarkEnv.classes.has("dark")).toBe(true);
    expect(blockedDarkEnv.metaContent).toBe("#070709");

    const blockedLightEnv = createMockThemeEnv({
      blockStorage: true,
      prefersDark: false,
    });
    expect(() => runPrePaintInitScript(blockedLightEnv)).not.toThrow();
    expect(blockedLightEnv.attributes["data-theme"]).toBe("light");
    expect(blockedLightEnv.classes.has("dark")).toBe(false);
    expect(blockedLightEnv.metaContent).toBe("#faf9f7");
  });

  it("preserves strict CSP in index.html and CSS (external /theme-init.js, zero inline scripts/styles, zero data: URLs)", () => {
    expect(INDEX_HTML).toContain('<script src="/theme-init.js"></script>');
    expect(INDEX_HTML).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(INDEX_HTML).not.toMatch(/<style[\s>]/i);
    expect(INDEX_HTML).not.toContain("data:image/");
    expect(INDEX_CSS).not.toMatch(/url\(\s*['"]?data:/i);
    expect(TOPOLOGY_CSS).not.toMatch(/url\(\s*['"]?data:/i);

    expect(INDEX_CSS).toContain("@custom-variant dark");
    expect(INDEX_CSS).toContain("#faf9f7");
    expect(INDEX_CSS).toContain("#070709");
    expect(INDEX_CSS).toContain("rgb(17 17 21 / 0.86)");
    expect(INDEX_CSS).toContain("#18181e");
    expect(INDEX_CSS).toContain("--node-degraded-badge-text");
    expect(INDEX_CSS).toContain("--arch-edge-compensation-stroke");
    expect(INDEX_CSS).toContain("--chart-emerald");
  });

  it("defines pure-CSS topology flow, breathing fault ring, reduced-motion, and forced-colors rules", () => {
    expect(INDEX_CSS).toContain("@keyframes sdp-fault-breathe");
    expect(INDEX_CSS).toContain("@keyframes sdp-edge-flow-8");
    expect(INDEX_CSS).toContain("@keyframes sdp-edge-flow-10");
    expect(INDEX_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(INDEX_CSS).toContain("@media (forced-colors: active)");
    expect(INDEX_CSS).toContain(".sdp-dock");
    expect(INDEX_CSS).toContain(".sdp-topology-canvas");
    expect(TOPOLOGY_CSS).toContain(".sdp-edge-flow-comp");
    expect(TOPOLOGY_CSS).toContain(".sdp-edge-flow-error");
    expect(TOPOLOGY_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(TOPOLOGY_CSS).toContain("@media (forced-colors: active)");
  });
});

describe("theme.ts utilities & SecurityError resilience", () => {
  it("validates themes, reads/writes storage, and falls back safely when storage or matchMedia throws", () => {
    expect(isTheme("light")).toBe(true);
    expect(isTheme("dark")).toBe(true);
    expect(isTheme("system")).toBe(false);
    expect(isTheme(null)).toBe(false);

    const env = createMockThemeEnv({ prefersDark: true });
    vi.stubGlobal("window", env.window);
    vi.stubGlobal("document", env.document);

    expect(readStoredTheme()).toBeNull();
    expect(getSystemTheme()).toBe("dark");
    expect(resolveInitialTheme()).toBe("dark");

    expect(writeStoredTheme("light")).toBe(true);
    expect(env.storageMap.get(THEME_STORAGE_KEY)).toBe("light");
    expect(readStoredTheme()).toBe("light");
    expect(resolveInitialTheme()).toBe("light");

    applyThemeToDocument("dark");
    expect(env.attributes["data-theme"]).toBe("dark");
    expect(env.classes.has("dark")).toBe(true);
    expect(env.style.colorScheme).toBe("dark");
    expect(env.metaContent).toBe("#070709");

    const blockedEnv = createMockThemeEnv({
      throwOnStorageGetter: true,
      throwOnMatchMedia: true,
    });
    vi.stubGlobal("window", blockedEnv.window);
    expect(readStoredTheme()).toBeNull();
    expect(writeStoredTheme("dark")).toBe(false);
    expect(getSystemTheme()).toBe("light");
    expect(resolveInitialTheme()).toBe("light");
  });
});

describe("useTheme hook", () => {
  it("initializes from system preference, toggles theme with DOM + storage updates, and syncs across tabs", () => {
    const env = createMockThemeEnv({ prefersDark: true });
    vi.stubGlobal("window", env.window);
    vi.stubGlobal("document", env.document);

    const hook = mountHook(() => useTheme());
    expect(hook.current.theme).toBe("dark");
    expect(env.attributes["data-theme"]).toBe("dark");
    expect(env.classes.has("dark")).toBe(true);

    // Toggle dark -> light persists to localStorage and updates document
    hook.act(() => hook.current.toggleTheme());
    expect(hook.current.theme).toBe("light");
    expect(env.storageMap.get(THEME_STORAGE_KEY)).toBe("light");
    expect(env.attributes["data-theme"]).toBe("light");
    expect(env.classes.has("dark")).toBe(false);
    expect(env.style.colorScheme).toBe("light");
    expect(env.metaContent).toBe("#faf9f7");

    // Cross-tab storage sync updates live tab
    hook.act(() => env.dispatchStorage(THEME_STORAGE_KEY, "dark"));
    expect(hook.current.theme).toBe("dark");
    expect(env.attributes["data-theme"]).toBe("dark");
    expect(env.classes.has("dark")).toBe(true);

    // Unrelated storage key is ignored
    hook.act(() => env.dispatchStorage("unrelated-key", "light"));
    expect(hook.current.theme).toBe("dark");

    // sessionStorage events (matching key or clear key=null) must be ignored
    hook.act(() => env.dispatchStorage(THEME_STORAGE_KEY, "light", env.sessionStorage));
    expect(hook.current.theme).toBe("dark");
    hook.act(() => env.dispatchStorage(null, null, env.sessionStorage));
    expect(hook.current.theme).toBe("dark");

    // Re-renders from toggles do not re-read localStorage.getItem
    const readsBeforeToggles = env.getItemCalls;
    hook.act(() => hook.current.toggleTheme());
    hook.act(() => hook.current.toggleTheme());
    expect(env.getItemCalls).toBe(readsBeforeToggles);

    // Clearing localStorage falls back to system preference and re-enables live OS updates
    env.storageMap.delete(THEME_STORAGE_KEY);
    hook.act(() => env.dispatchStorage(THEME_STORAGE_KEY, null));
    expect(hook.current.theme).toBe("dark");

    hook.act(() => env.setPrefersDark(false));
    expect(hook.current.theme).toBe("light");
    expect(env.attributes["data-theme"]).toBe("light");

    hook.unmount();
    expect(env.storageListeners.size).toBe(0);
    expect(env.mediaListeners.size).toBe(0);
  });

  it("toggles cleanly in-memory without throwing when localStorage raises SecurityError and ignores sessionStorage events", () => {
    const env = createMockThemeEnv({
      throwOnStorageGetter: true,
      prefersDark: false,
    });
    vi.stubGlobal("window", env.window);
    vi.stubGlobal("document", env.document);

    const hook = mountHook(() => useTheme());
    expect(hook.current.theme).toBe("light");

    expect(() => {
      hook.act(() => hook.current.toggleTheme());
    }).not.toThrow();
    expect(hook.current.theme).toBe("dark");
    expect(env.attributes["data-theme"]).toBe("dark");
    expect(env.classes.has("dark")).toBe(true);
    expect(env.metaContent).toBe("#070709");

    // sessionStorage events must be ignored even when window.localStorage getter throws
    hook.act(() => env.dispatchStorage(THEME_STORAGE_KEY, "light", env.sessionStorage));
    expect(hook.current.theme).toBe("dark");
    hook.act(() => env.dispatchStorage(null, null, env.sessionStorage));
    expect(hook.current.theme).toBe("dark");

    // Explicit in-session toggle is not overwritten by subsequent OS media changes
    hook.act(() => env.setPrefersDark(false));
    expect(hook.current.theme).toBe("dark");

    hook.unmount();
  });

  it("handles MediaQueryList implementations missing both addEventListener and addListener", () => {
    const env = createMockThemeEnv({
      prefersDark: true,
      omitMediaListeners: true,
    });
    vi.stubGlobal("window", env.window);
    vi.stubGlobal("document", env.document);

    const hook = mountHook(() => useTheme());
    expect(hook.current.theme).toBe("dark");
    expect(() => hook.unmount()).not.toThrow();
  });
});

describe("AppHeader theme toggle button", () => {
  it("renders accessible Sun/Moon theme toggle button beside Overview, Lab, and ?", () => {
    const lightMarkup = renderToStaticMarkup(
      createElement(AppHeader, {
        appView: "lab",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        theme: "light",
        onToggleTheme: () => {},
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );
    expect(lightMarkup).toContain('aria-label="Switch to dark mode"');
    expect(lightMarkup).toContain('title="Switch to dark mode"');
    expect(lightMarkup).toContain(">Overview<");
    expect(lightMarkup).toContain(">Lab<");
    expect(lightMarkup).toContain(">?<");

    const darkMarkup = renderToStaticMarkup(
      createElement(AppHeader, {
        appView: "lab",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        theme: "dark",
        onToggleTheme: () => {},
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );
    expect(darkMarkup).toContain('aria-label="Switch to light mode"');
    expect(darkMarkup).toContain('title="Switch to light mode"');
  });
});
