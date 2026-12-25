/**
 * Strip CR/LF and ASCII/C1 control characters from inline text so untrusted
 * labels, queries, or event messages cannot inject extra lines or control sequences.
 */
export function sanitizeInlineText(text: string): string {
  let out = "";
  let prevWasSpace = false;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x0d || code === 0x0a) {
      if (!prevWasSpace && out.length > 0) {
        out += " ";
        prevWasSpace = true;
      }
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }
    out += text[i];
    prevWasSpace = code === 0x20;
  }

  return out.trimEnd();
}

/**
 * Escape Markdown table cell delimiters and angle brackets (`\`, `|`, `<`, `>`)
 * while collapsing newlines and stripping control characters.
 */
export function escapeMarkdownCell(text: string): string {
  return sanitizeInlineText(text).replace(/([\\|<>])/g, "\\$1");
}
