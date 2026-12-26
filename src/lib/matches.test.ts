import { describe, expect, it, vi } from "vitest";
import type { Match, MatchGame, MatchScore, Side } from "./matches";
import type { Pool } from "./pools";

vi.mock("./pools", () => ({ kindOfSlot: (_: unknown, slot: string) => ({ code: slot.replace(/\d/, "") }) }));
vi.mock("./api", () => ({ api: {}, asApiError: (error: unknown) => error }));
vi.mock("./kept-list", () => ({ KeptList: class {} }));
vi.mock("./i18n", () => ({ t: (text: string) => text }));
const { choices, matchState, strengths } = await import("./matches");

const POOL = ["", "RC1", "RC2", "LN1", "LN2", "HB1", "TB"];
const slot = (beatmap: number): string | null => POOL[beatmap] ?? null;
const [ANN, BOB, REF] = [10, 20, 30];

const score = (user: number, points: number, team: MatchScore["team"] = "none"): MatchScore => ({ user, score: points, acc: points / 1000, combo: 1, misses: 0, team, passed: true, mods: [] });
const game = (beatmapId: number, scores: MatchScore[], more: Partial<MatchGame> = {}): MatchGame =>
  ({ id: Math.random(), beatmapId, title: "", start: 1, end: 2, mode: 3, mods: [], scoring: "scorev2", teamType: "head-to-head", scores, ...more });
/** Ann's points, and Bob's. */
const duel = (beatmapId: number, ann: number, bob: number): MatchGame => game(beatmapId, [score(BOB, bob), score(ANN, ann)]);
const match = (games: MatchGame[], more: Partial<Match> = {}): Match => ({
  id: "m", poolId: "p", red: "ann", blue: "BOB", bestOf: 5, warmups: 0, bans: [], picks: [], note: "", created: 0, updated: 0,
  result: { id: 1, name: "", users: [{ id: REF, name: "Referee" }, { id: ANN, name: "Ann" }, { id: BOB, name: "Bob" }], games }, ...more,
});
const told = (one: Match) => ({ match: one, pool: {} as Pool, state: matchState(one, slot) });

describe("a match", () => {
  it("has points, and knows who picked what", () => {
    const { players, games, points, winner, status, nextPick } = matchState(
      match([duel(77, 5, 4), duel(1, 9, 8), duel(3, 5, 6), duel(88, 9, 7), duel(4, 5, 6), duel(6, 7, 6)], { warmups: 1, firstPick: "blue", picks: [{ side: "red", slot: "LN1" }] }), slot,
    );
    expect([players.red, players.blue].map((side) => side.map(({ name }) => name))).toEqual([["Ann"], ["Bob"]]);
    // one map isn't of the pool but counts, and nobody picks the last
    expect(games.map((one) => [one.slot, one.winner, one.pickedBy, one.tiebreaker])).toEqual([
      ["RC1", "red", "blue", false], ["LN1", "blue", "red", false], [null, "red", "blue", false], ["LN2", "blue", "red", false], ["TB", "red", null, true],
    ]);
    expect({ points, winner, status, nextPick }).toEqual({ points: { red: 3, blue: 2 }, winner: "red", status: "done", nextPick: null });
  });

  it("can still be played", () => {
    const now = matchState(match([duel(1, 1, 2), game(2, [], { end: undefined })], { red: "", blue: "", firstPick: "red" }), slot);
    expect(now).toMatchObject({ points: { red: 1, blue: 0 }, status: "live", winner: null, nextPick: "blue", live: { beatmapId: 2 } });
    // without names, who's first in the first game's scores is red
    expect(now.players.red[0].id).toBe(BOB);
    const last = matchState(match([duel(1, 2, 1), duel(2, 1, 2)], { bestOf: 3, firstPick: "red" }), slot);
    expect([last.status, last.nextPick]).toEqual(["live", null]);
  });
  it("can be later", () => expect(matchState({ ...match([]), result: undefined, at: 200 }, slot, 100).status).toBe("upcoming"));

  it("can be between teams, and about accuracy", () => {
    const team = (...all: [number, number, Side][]) => all.map((one) => score(...one));
    const { games, players } = matchState(match([
      game(1, team([1, 400, "red"], [2, 400, "red"], [3, 700, "blue"], [4, 50, "blue"]), { teamType: "team-vs" }),
      game(2, team([1, 900, "red"], [3, 800, "blue"]), { teamType: "team-vs", scoring: "accuracy" }),
    ]), slot);
    expect(games.map(({ red, blue, winner }) => [red, blue, winner])).toEqual([[800, 750, "red"], [0.9, 0.8, "red"]]);
    expect(players.red.map(({ id }) => id)).toEqual([1, 2]);
  });
});

describe("all matches together", () => {
  it("tell what someone's good at", () => {
    const all = strengths([told(match([duel(1, 900, 800), duel(3, 700, 800), duel(2, 950, 600)]))]);
    expect(Object.fromEntries(all.get("Ann")!)).toEqual({ RC: { played: 2, won: 2, acc: 1.85 }, LN: { played: 1, won: 0, acc: 0.7 } });
    expect(all.get("Bob")!.get("LN")!.won).toBe(1);
  });
  it("and what they pick and ban", () => {
    const one = match([duel(1, 9, 8), duel(3, 7, 8)], { firstPick: "red", bans: [{ side: "red", slot: "HB1" }, { side: "blue", slot: "RC2" }], picks: [{ side: "blue", slot: "LN2" }] });
    const all = choices([told(one)]);
    expect(Object.fromEntries(all.get("Ann")!)).toEqual({ HB: { picks: 0, bans: 1 }, RC: { picks: 1, bans: 0 } });
    expect(Object.fromEntries(all.get("Bob")!)).toEqual({ RC: { picks: 0, bans: 1 }, LN: { picks: 2, bans: 0 } });
    // a team is one
    const teams = match([game(1, [score(1, 1, "red"), score(2, 1, "red"), score(3, 9, "blue")], { teamType: "team-vs" })], { red: "Reds", firstPick: "red" });
    expect([...choices([told(teams)]).keys()]).toEqual(["Reds"]);
  });
});
