import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import request from "supertest";
import { createApp, loadPatterns } from "../index.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const EXPECTED_PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=()";

const EXPECTED_FRONTEND_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

interface FirebaseHeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

interface FirebaseConfig {
  hosting: {
    headers: FirebaseHeaderRule[];
  };
}

interface NginxHeaderEntry {
  value: string;
  always: boolean;
}

function parseNginxLocations(conf: string): Map<string, Map<string, NginxHeaderEntry>> {
  const withoutComments = conf.replace(/^\s*#.*$/gm, "");
  const locations = new Map<string, Map<string, NginxHeaderEntry>>();
  const blockRegex = /^\s*location\s+([^{]+?)\s*\{([^}]*)\}/gm;

  for (const match of withoutComments.matchAll(blockRegex)) {
    const pattern = match[1]?.trim();
    const body = match[2] ?? "";
    if (!pattern) continue;

    const headers = new Map<string, NginxHeaderEntry>();
    const headerRegex = /^\s*add_header\s+([A-Za-z0-9-]+)\s+"([^"]+)"(\s+always)?\s*;/gm;
    for (const hMatch of body.matchAll(headerRegex)) {
      const key = hMatch[1];
      const value = hMatch[2];
      const always = Boolean(hMatch[3]);
      if (key && value !== undefined) {
        headers.set(key, { value, always });
      }
    }
    locations.set(pattern, headers);
  }

  return locations;
}

describe("Deployment security and caching headers", () => {
  const firebaseRaw = readFileSync(resolve(REPO_ROOT, "firebase.json"), "utf-8");
  const firebase = JSON.parse(firebaseRaw) as FirebaseConfig;
  const nginxConf = readFileSync(resolve(REPO_ROOT, "frontend/nginx.conf"), "utf-8");
  const nginxLocations = parseNginxLocations(nginxConf);

  it("enforces strict security headers, HSTS, and cache policy in firebase.json", () => {
    const sources = firebase.hosting.headers.map((rule) => rule.source);
    const wildcardIdx = sources.indexOf("**");
    const assetsIdx = sources.indexOf("/assets/**");
    expect(wildcardIdx).toBeGreaterThanOrEqual(0);
    expect(wildcardIdx).toBeLessThan(assetsIdx);

    const rulesBySource = new Map(
      firebase.hosting.headers.map((rule) => [
        rule.source,
        new Map(rule.headers.map((h) => [h.key, h.value])),
      ]),
    );

    const wildcard = rulesBySource.get("**");
    expect(wildcard).toBeDefined();
    expect(wildcard?.get("Cache-Control")).toBe("no-cache");
    expect(wildcard?.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(wildcard?.get("X-Frame-Options")).toBe("DENY");
    expect(wildcard?.get("X-Content-Type-Options")).toBe("nosniff");
    expect(wildcard?.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(wildcard?.get("Permissions-Policy")).toBe(EXPECTED_PERMISSIONS_POLICY);
    expect(wildcard?.get("Content-Security-Policy")).toBe(EXPECTED_FRONTEND_CSP);

    const assets = rulesBySource.get("/assets/**");
    expect(assets?.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(rulesBySource.has("/index.html")).toBe(false);
  });

  it("keeps every static location in frontend/nginx.conf aligned with firebase.json CSP and security headers", () => {
    const staticPatterns = Array.from(nginxLocations.keys()).filter(
      (pattern) => pattern !== "/api/",
    );
    expect(staticPatterns).toEqual(["/assets/", "= /index.html", "/"]);

    for (const pattern of staticPatterns) {
      const headers = nginxLocations.get(pattern);
      expect(headers, `location ${pattern}`).toBeDefined();

      expect(headers?.get("X-Frame-Options")).toEqual({ value: "DENY", always: true });
      expect(headers?.get("X-Content-Type-Options")).toEqual({
        value: "nosniff",
        always: true,
      });
      expect(headers?.get("Referrer-Policy")).toEqual({
        value: "strict-origin-when-cross-origin",
        always: true,
      });
      expect(headers?.get("Permissions-Policy")).toEqual({
        value: EXPECTED_PERMISSIONS_POLICY,
        always: true,
      });
      expect(headers?.get("Content-Security-Policy")).toEqual({
        value: EXPECTED_FRONTEND_CSP,
        always: true,
      });
      expect(headers?.has("Strict-Transport-Security")).toBe(false);

      if (pattern === "/assets/") {
        expect(headers?.get("Cache-Control")?.value).toBe(
          "public, max-age=31536000, immutable",
        );
      } else {
        expect(headers?.get("Cache-Control")?.value).toBe("no-cache");
      }
    }
  });

  it("aligns Express API security headers with deployment security baselines", async () => {
    const app = createApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["permissions-policy"]).toBe(EXPECTED_PERMISSIONS_POLICY);
    expect(res.headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});
