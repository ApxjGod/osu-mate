import { describe, expect, it } from "vitest";
import capability from "../../src-tauri/capabilities/default.json";

const sources = import.meta.glob("../**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("links to the outside", () => {
  it("may all be opened (a blocked one does nothing when it's clicked)", () => {
    const rules = capability.permissions.flatMap((p) => (typeof p === "object" && p.identifier === "opener:allow-open-url" ? p.allow.map((a) => a.url) : []));
    const allowed = (url: string) => rules.some((r) => (r.endsWith("*") ? url.startsWith(r.slice(0, -1)) : url === r));
    const opened = Object.entries(sources).filter(([f]) => !f.includes(".test.")).flatMap(([, code]) => [...code.matchAll(/(?:openUrl|openPage|online)\(["`](https:[^"`$]+)/g)].map((m) => m[1]));
    expect(opened.length).toBeGreaterThan(4);
    expect(opened.filter((u) => !allowed(u))).toEqual([]);
    expect(allowed("https://osuskins.org/skin/x")).toBe(true);
  });
});
