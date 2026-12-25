import type { Request, Response, NextFunction } from "express";

const MAX_LOG_METHOD_LENGTH = 16;
const MAX_LOG_PATH_LENGTH = 256;

/**
 * Strip ANSI escape sequences and ASCII/C1 control characters (including CR/LF)
 * from log fields to prevent log forging and terminal escape injection.
 */
export function sanitizeLogField(value: string, maxLength?: number): string {
  let out = "";
  let i = 0;
  const len = value.length;

  while (i < len) {
    const code = value.charCodeAt(i);

    if (code === 0x1b) {
      i++;
      if (i < len) {
        const next = value.charCodeAt(i);
        if (next === 0x5b) {
          i++;
          while (i < len) {
            const c = value.charCodeAt(i);
            i++;
            if (c >= 0x40 && c <= 0x7e) break;
          }
          continue;
        }
        if (next === 0x5d) {
          i++;
          while (i < len) {
            const c = value.charCodeAt(i);
            if (c === 0x07) {
              i++;
              break;
            }
            if (c === 0x1b && i + 1 < len && value.charCodeAt(i + 1) === 0x5c) {
              i += 2;
              break;
            }
            i++;
          }
          continue;
        }
        i++;
      }
      continue;
    }

    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      i++;
      continue;
    }

    out += value[i];
    i++;
    if (maxLength !== undefined && out.length >= maxLength) {
      break;
    }
  }

  return out;
}

export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const start = Date.now();
  res.on("finish", () => {
    const duration = Date.now() - start;
    const method = sanitizeLogField(req.method, MAX_LOG_METHOD_LENGTH);
    const path = sanitizeLogField(req.path, MAX_LOG_PATH_LENGTH);
    console.log(`${method} ${path} ${res.statusCode} ${duration}ms`);
  });
  next();
}
