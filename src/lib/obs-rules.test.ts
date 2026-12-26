import { describe, expect, it } from "vitest";
import { clipName, clipReason, HOLD, OSU_SCENES, type OsuScene, sceneOf, SceneRules } from "./obs-rules";
import { authAnswer, EVENTS, identify } from "./obs-ws";
import { message } from "./tosu.fake";

describe("saying hello to OBS", () => {
  it("answers with the password as OBS expects it", async () => {
    // from obs-websocket's own documentation
    const [salt, challenge] = ["lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=", "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="];
    expect(await authAnswer("supersecretpassword", salt, challenge)).toBe("1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=");
  });
  it("asks for scenes and outputs", () => {
    expect(identify(null)).toEqual({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 68 } });
    expect(identify("x").d).toEqual({ rpcVersion: 1, eventSubscriptions: EVENTS, authentication: "x" });
  });
});

describe("the scene", () => {
  const scenes = { select: "Songs", play: "Game", results: "Score", closed: "Chat" };
  /** What's decided if osu! shows something for long enough, with a scene on already. */
  const settled = (shown: OsuScene, current: string | null, own: Record<OsuScene, string> = scenes): string | null => {
    const rules = new SceneRules();
    expect(rules.decide(shown, 0, current, own)).toBeNull();
    expect(rules.decide(shown, HOLD[shown] - 1, current, own)).toBeNull();
    const scene = rules.decide(shown, HOLD[shown], current, own);
    expect(rules.decide(shown, HOLD[shown] + 1, current, own)).toBeNull();
    return scene;
  };

  it("is known from what osu! shows", () => {
    expect([null, ...[0, 2, 5, 7].map((state) => message({ state }))].map(sceneOf)).toEqual(["closed", "select", "play", "select", "results"]);
  });
  it("changes once, after a moment", () => {
    for (const shown of OSU_SCENES) expect(settled(shown, shown === "play" ? "Songs" : "Game")).toBe(scenes[shown]);
    expect(settled("play", null)).toBe("Game");
  });
  it("stays if it's right, there's none for it, or it was picked by hand", () => {
    expect([settled("play", "Game"), settled("play", "Songs", { ...scenes, play: "" }), settled("play", "Back soon")]).toEqual([null, null, null]);
  });
  it("isn't changed by something short", () => {
    const rules = new SceneRules();
    const seen = [["play", 0], ["play", 1000], ["select", 1100], ["play", 1300], ["play", 5000]] as const;
    expect(seen.map(([shown, at]) => rules.decide(shown, at, "Game", scenes))).toEqual([null, null, null, null, null]);
  });
});

describe("a clip", () => {
  const all = { fc: true, best: true, close: true };
  const pass = { pass: true, misses: 5, newBest: false, leastHealth: 0.5, failsBefore: 0 };
  it.each([
    [{}, null],
    [{ newBest: true, misses: 0 }, "fc"],
    [{ newBest: true, leastHealth: 0 }, "best"],
    [{ leastHealth: 0.05 }, "close"],
    [{ leastHealth: null, failsBefore: 3 }, "close"],
    [{ pass: false, misses: 0 }, null],
  ])("is kept of a pass with %o: %s", (more, reason) => expect(clipReason({ ...pass, ...more }, all)).toBe(reason));
  it("is only kept for what's wanted", () => {
    expect(clipReason({ ...pass, misses: 0, newBest: true }, { ...all, fc: false })).toBe("best");
    expect(clipReason({ ...pass, misses: 0 }, { ...all, fc: false })).toBeNull();
  });
  it("has the map's name", () => {
    const at = new Date(2026, 2, 4, 5, 6, 7);
    expect([clipName("Song", "Hard", "FC", at), clipName("Song", "", "best", at)]).toEqual(["Song [Hard] FC 2026-03-04 05-06-07", "Song best 2026-03-04 05-06-07"]);
  });
});
