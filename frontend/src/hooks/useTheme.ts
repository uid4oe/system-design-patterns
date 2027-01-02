import { useCallback, useEffect, useRef, useState } from "react";
import {
  DARK_MEDIA_QUERY,
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getSystemTheme,
  isTheme,
  readStoredTheme,
  resolveInitialTheme,
  writeStoredTheme,
  type Theme,
} from "../engine/theme.ts";

export interface UseThemeResult {
  theme: Theme;
  setTheme: (next: Theme) => void;
  toggleTheme: () => void;
}

export function useTheme(): UseThemeResult {
  const [theme, setThemeState] = useState<Theme>(() => resolveInitialTheme());
  const themeRef = useRef<Theme>(theme);
  themeRef.current = theme;

  const manualOverrideRef = useRef<boolean | null>(null);
  if (manualOverrideRef.current === null) {
    manualOverrideRef.current = readStoredTheme() !== null;
  }

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    themeRef.current = next;
    manualOverrideRef.current = true;
    writeStoredTheme(next);
    applyThemeToDocument(next);
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: Theme = themeRef.current === "dark" ? "light" : "dark";
    setTheme(next);
  }, [setTheme]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      let local: Storage | null = null;
      try {
        local = window.localStorage;
      } catch {
        local = null;
      }
      if (event.storageArea != null && event.storageArea !== local) {
        return;
      }
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      if (event.key === THEME_STORAGE_KEY && isTheme(event.newValue)) {
        themeRef.current = event.newValue;
        manualOverrideRef.current = true;
        applyThemeToDocument(event.newValue);
        setThemeState(event.newValue);
      } else {
        manualOverrideRef.current = false;
        const fallback = getSystemTheme();
        themeRef.current = fallback;
        applyThemeToDocument(fallback);
        setThemeState(fallback);
      }
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    let mediaQuery: MediaQueryList;
    try {
      mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
    } catch {
      return;
    }

    const handleMediaChange = (event: MediaQueryListEvent) => {
      if (manualOverrideRef.current || readStoredTheme() !== null) return;
      const next: Theme = event.matches ? "dark" : "light";
      themeRef.current = next;
      applyThemeToDocument(next);
      setThemeState(next);
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleMediaChange);
      return () => mediaQuery.removeEventListener("change", handleMediaChange);
    }
    if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleMediaChange);
      return () => {
        if (typeof mediaQuery.removeListener === "function") {
          mediaQuery.removeListener(handleMediaChange);
        }
      };
    }
    return undefined;
  }, []);

  return { theme, setTheme, toggleTheme };
}
