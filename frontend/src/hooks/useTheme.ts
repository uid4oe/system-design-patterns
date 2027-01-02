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
  const manualOverrideRef = useRef<boolean>(readStoredTheme() !== null);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    manualOverrideRef.current = true;
    writeStoredTheme(next);
    applyThemeToDocument(next);
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: Theme = prev === "dark" ? "light" : "dark";
      manualOverrideRef.current = true;
      writeStoredTheme(next);
      applyThemeToDocument(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
      if (event.key === THEME_STORAGE_KEY && isTheme(event.newValue)) {
        manualOverrideRef.current = true;
        applyThemeToDocument(event.newValue);
        setThemeState(event.newValue);
      } else {
        manualOverrideRef.current = false;
        const fallback = getSystemTheme();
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
      applyThemeToDocument(next);
      setThemeState(next);
    };

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleMediaChange);
      return () => mediaQuery.removeEventListener("change", handleMediaChange);
    }
    mediaQuery.addListener(handleMediaChange);
    return () => mediaQuery.removeListener(handleMediaChange);
  }, []);

  return { theme, setTheme, toggleTheme };
}
