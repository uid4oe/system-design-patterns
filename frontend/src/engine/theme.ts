export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "sysdesign-theme";
export const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export const THEME_META_COLORS: Record<Theme, string> = {
  light: "#faf9f7",
  dark: "#070709",
};

export function isTheme(value: unknown): value is Theme {
  return value === "light" || value === "dark";
}

export function readStoredTheme(
  storage?: Pick<Storage, "getItem"> | null,
): Theme | null {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!store) return null;
    const raw = store.getItem(THEME_STORAGE_KEY);
    return isTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredTheme(
  theme: Theme,
  storage?: Pick<Storage, "setItem"> | null,
): boolean {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!store) return false;
    store.setItem(THEME_STORAGE_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

export function getSystemTheme(): Theme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  try {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function resolveInitialTheme(): Theme {
  const stored = readStoredTheme();
  if (stored) return stored;
  return getSystemTheme();
}

export function applyThemeToDocument(theme: Theme, doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : null);
  if (!targetDoc) return;

  const root = targetDoc.documentElement;
  if (root) {
    root.setAttribute("data-theme", theme);
    root.classList.toggle("dark", theme === "dark");
    root.style.colorScheme = theme;
  }

  const meta = targetDoc.querySelector?.('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", THEME_META_COLORS[theme]);
  }
}
