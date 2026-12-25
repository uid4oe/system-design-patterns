interface FocusableElementLike {
  focus: () => void;
  isConnected?: boolean;
}

function isFocusableConnectedElement(value: unknown): value is FocusableElementLike {
  if (!value || typeof value !== "object") return false;
  if (typeof HTMLElement !== "undefined") {
    return value instanceof HTMLElement && value.isConnected;
  }
  const candidate = value as Partial<FocusableElementLike>;
  return typeof candidate.focus === "function" && candidate.isConnected === true;
}

const MAX_SLUG_LENGTH = 64;
const MAX_DOWNLOAD_FILENAME_LENGTH = 128;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function normalizeSlugToken(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-z0-9-_]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
}

function neutralizeReservedName(stem: string): string {
  const trimmed = stem.trim();
  return WINDOWS_RESERVED_NAME_RE.test(trimmed) ? `${trimmed}-file` : stem;
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }
    out += value[i];
  }
  return out;
}

function sanitizeDownloadFilename(filename: string): string {
  const cleaned = stripControlChars(filename)
    .replace(/[/\\:*?"<>|]/g, "")
    .replace(/^[\s.]+/, "")
    .replace(/[\s.]+$/, "")
    .trim();

  if (cleaned.length === 0) {
    return "download.txt";
  }

  const dotIdx = cleaned.lastIndexOf(".");
  let stem = dotIdx > 0 ? cleaned.slice(0, dotIdx) : cleaned;
  const ext = dotIdx > 0 ? cleaned.slice(dotIdx) : "";

  const firstDotIdx = stem.indexOf(".");
  if (firstDotIdx > 0) {
    const firstSegment = stem.slice(0, firstDotIdx);
    const restSegment = stem.slice(firstDotIdx);
    stem = `${neutralizeReservedName(firstSegment)}${restSegment}`;
  } else {
    stem = neutralizeReservedName(stem);
  }

  const safeExt = ext.length <= 16 ? ext : ext.slice(0, 16);
  const maxStemLen = Math.max(1, MAX_DOWNLOAD_FILENAME_LENGTH - safeExt.length);
  const cappedStem = stem.slice(0, maxStemLen).replace(/[\s.]+$/, "") || "download";

  return `${cappedStem}${safeExt}`;
}

/** Sanitize a free-form identifier into a safe filename slug. */
export function slugifyFilename(
  value: string | null | undefined,
  fallback = "simulation",
): string {
  const safeFallback =
    neutralizeReservedName(normalizeSlugToken(fallback)) || "simulation";
  if (!value) return safeFallback;
  const slug = normalizeSlugToken(value);
  if (slug.length === 0) return safeFallback;
  return neutralizeReservedName(slug);
}

/**
 * Copy text to the system clipboard using the async Clipboard API with a
 * clean hidden-textarea `execCommand("copy")` fallback that restores focus.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea fallback
  }

  if (typeof document === "undefined" || !document.body) {
    return false;
  }

  const previousActive = document.activeElement;
  const el = document.createElement("textarea");
  el.value = text;
  el.setAttribute("readonly", "");
  el.style.position = "fixed";
  el.style.top = "0";
  el.style.left = "-9999px";
  el.style.opacity = "0";
  el.style.pointerEvents = "none";
  document.body.appendChild(el);

  try {
    if (typeof el.focus === "function") {
      el.focus();
    }
    el.select();
    if (typeof el.setSelectionRange === "function") {
      el.setSelectionRange(0, text.length);
    }
    return typeof document.execCommand === "function"
      ? document.execCommand("copy")
      : false;
  } catch {
    return false;
  } finally {
    if (typeof el.remove === "function") {
      el.remove();
    } else if (el.parentNode) {
      el.parentNode.removeChild(el);
    }
    if (isFocusableConnectedElement(previousActive)) {
      previousActive.focus();
    }
  }
}

/**
 * Trigger a browser file download from an in-memory text payload.
 * Returns false when browser download APIs are unavailable.
 */
export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "application/json;charset=utf-8",
): boolean {
  if (
    typeof document === "undefined" ||
    !document.body ||
    typeof Blob === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  let url: string | null = null;
  const anchor = document.createElement("a");
  try {
    const blob = new Blob([content], { type: mimeType });
    url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = sanitizeDownloadFilename(filename);
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    if (typeof URL.revokeObjectURL === "function") {
      const revokeUrl = url;
      setTimeout(() => {
        URL.revokeObjectURL(revokeUrl);
      }, 1000);
    }
    return true;
  } catch {
    if (url !== null && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
    return false;
  } finally {
    if (typeof anchor.remove === "function") {
      anchor.remove();
    } else if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
  }
}
