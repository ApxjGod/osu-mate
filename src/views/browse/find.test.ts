import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../../lib/importing", () => ({ importTarget: () => to }));
let to = "lazer";
const kept = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) });
vi.stubGlobal("window", globalThis);
vi.stubGlobal("navigator", { userAgent: "Windows" });
const { store } = await import("../../lib/store");
const { buildIndex } = await import("../../lib/search");
const { firstWish, isOwned, owned, placeOf, searchLibrary, usualStars } = await import("./find");
const { keepSearch, recentSkins, rememberSkin, skinCollection, toggleSkinCollection } = await import("../../lib/browse-memory");

const map = (id: number, set: number, sr: number, more = {}) => ({ id: `m${id}`, onlineId: id, set, mode: 0, cs: 4, ar: 9, od: 8, hp: 5, sr, bpm: 180, length: 90_000, objects: 100, holds: 0, version: `v${id}`, patterns: [], status: 1, ...more });
const set = (id: number, maps: number[], more = {}) => ({ id: `s${id}`, onlineId: id, title: `Song ${id}`, artist: "A", creator: "B", tags: "", source: "", status: 1, maps, ...more });

beforeEach(() => {
  kept.clear();
  to = "lazer";
  const maps = [map(1, 0, 5), map(2, 0, 2), map(3, 1, 4, { best: { plays: 3 } }), map(4, 2, 6, { status: -2 }), map(5, 3, 3)];
  const snap = { maps, sets: [set(10, [0, 1], { ranked: 5, added: 1 }), set(20, [2], { ranked: 9, added: 3 }), set(30, [3], { from: "stable", status: -2 }), set(0, [4])] };
  Object.assign(store, { snap, index: buildIndex(snap as never), prefs: { ...store.prefs, mode: 0, keys: [4] } });
});

it("looks through the library as if it were a mirror", () => {
  const wish = firstWish();
  const ids = (more = {}) => searchLibrary({ ...wish, ...more }).map(({ id }) => id);
  expect(ids()).toEqual([20, 10, 30]);
  expect(ids({ sort: "ranked" })).toEqual([20, 10, 30]);
  expect(ids({ sort: "stars" })).toEqual([10, 20, 30]);
  expect(ids({ srMin: 4.5 }).sort()).toEqual([10, 30]);
  expect(ids({ status: [-2] })).toEqual([30]);
  expect(searchLibrary(wish)[1].maps.map(({ sr }) => sr)).toEqual([2, 5]);
});
it("knows what's there, and that lazer lacks what only stable has", () => {
  expect([10, 30, 99].map((id) => isOwned(owned(), id))).toEqual([true, false, false]);
  to = "stable";
  expect(isOwned(owned(), 30)).toBe(true);
  expect([10, 30, 99].map(placeOf)).toEqual([0, 2, -1]);
});
it("begins with the last search, whatever is left of it", () => {
  expect(firstWish()).toMatchObject({ mode: 0, keys: [], status: [1, 2, 4], fresh: false });
  keepSearch("maps", { text: "camellia", mode: 3, keys: [7], status: "broken", page: 4 });
  expect(firstWish()).toMatchObject({ text: "camellia", mode: 3, keys: [7], status: [1, 2, 4], page: 0 });
});
it("finds the level only with enough passes", () => {
  expect(usualStars(0)).toBeNull();
  store.snap!.maps.push(...([2, 3, 4, 5, 6].map((sr, i) => map(50 + i, 0, sr, { mode: 1, best: { plays: 1 } })) as never[]));
  expect(usualStars(1)).toBe(5);
  expect(usualStars(null)).toBeNull();
});
it("remembers skins once, the newest first", () => {
  const skin = (slug: string) => ({ slug, name: slug, creator: "" });
  for (const slug of ["a", "b", "a"]) rememberSkin(skin(slug));
  expect(recentSkins().map(({ slug }) => slug)).toEqual(["a", "b"]);
  expect([toggleSkinCollection(skin("a")), toggleSkinCollection(skin("b")), toggleSkinCollection(skin("a"))]).toEqual([true, true, false]);
  expect(skinCollection().map(({ slug }) => slug)).toEqual(["b"]);
});
