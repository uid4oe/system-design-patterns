import { describe, it, expect, vi, afterEach } from "vitest";
import type { Request, Response } from "express";
import { requestLogger, sanitizeLogField } from "../middleware/request-logger.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sanitizeLogField", () => {
  it("strips CR/LF, NUL, C0/C1 control characters, and ANSI escape sequences", () => {
    expect(sanitizeLogField("GET\r\nFAKE 200")).toBe("GETFAKE 200");
    expect(sanitizeLogField("/api/\x1b[31mred\x1b[0m/test")).toBe("/api/red/test");
    expect(sanitizeLogField("/api/\x1b]0;malicious-title\x07/ok")).toBe("/api//ok");
    expect(sanitizeLogField("/api/\x1b]2;title\x1b\\/done")).toBe("/api//done");
    expect(sanitizeLogField("/api/a\x00b\x07c\x1fd\x7fe\u0085f")).toBe("/api/abcdef");
  });

  it("truncates sanitized fields to maxLength", () => {
    const longPath = `/${"a".repeat(400)}`;
    const truncated = sanitizeLogField(longPath, 256);
    expect(truncated).toHaveLength(256);
    expect(truncated.startsWith("/aaa")).toBe(true);
  });
});

describe("requestLogger middleware", () => {
  it("logs sanitized method and truncated path on response finish", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const finishHandlers: Array<() => void> = [];
    const req = {
      method: "POST\r\nINJECT",
      path: `/api/\x1b[31mpatterns\x1b[0m/${"x".repeat(300)}\r\nGET /fake 200`,
    } as unknown as Request;
    const res = {
      statusCode: 200,
      on(event: string, handler: () => void) {
        if (event === "finish") finishHandlers.push(handler);
      },
    } as unknown as Response;
    const next = vi.fn();

    requestLogger(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(finishHandlers).toHaveLength(1);

    finishHandlers[0]!();
    expect(logSpy).toHaveBeenCalledTimes(1);

    const loggedLine = String(logSpy.mock.calls[0]?.[0] ?? "");
    expect(loggedLine).not.toMatch(/[\r\n]/);
    expect(loggedLine).not.toContain("\x1b");
    expect(loggedLine).toContain("POSTINJECT ");

    const loggedPath = loggedLine.split(" ")[1] ?? "";
    expect(loggedPath).toHaveLength(256);
    expect(loggedPath.startsWith("/api/patterns/")).toBe(true);
  });
});
