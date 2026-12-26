import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { FeelEvent } from "../lib/vis/feel";

beforeAll(() => {
  vi.stubGlobal("location", { search: "?edit=1", origin: "http://127.0.0.1" });
  vi.useFakeTimers({ toFake: ["performance"] });
});
afterEach(async () => (await import("./live")).live.take(null));

/** What happens in the whole of a made-up try. */
async function through(kind: "pass" | "fail"): Promise<{ events: FeelEvent["kind"][]; begun: number }> {
  const { madeUp } = await import("./arranged");
  const { live } = await import("./live");
  const events: FeelEvent["kind"][] = [];
  let begun = 0;
  const off = live.bus.on("begin", () => begun++);
  for (let s = -2.2; ; s += 0.05) {
    const now = madeUp(kind, s);
    if (!now) break;
    live.take(now);
    events.push(...live.feel.frame(0.05, performance.now() / 1000)?.events.map((event) => event.kind) ?? []);
    vi.advanceTimersByTime(50);
  }
  off();
  return { events, begun };
}

it("a made-up try has something of everything in it", async () => {
  const pass = await through("pass");
  expect(pass.begun).toBe(1);
  expect(pass.events[0]).toBe("start");
  expect(pass.events).toEqual(expect.arrayContaining(["milestone", "miss", "break", "pass"]));
  const fail = await through("fail");
  expect(fail.begun).toBe(1);
  expect(fail.events.at(-1)).toBe("fail");
});
