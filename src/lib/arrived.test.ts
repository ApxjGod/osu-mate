import { expect, it } from "vitest";
import { arrived } from "./arrived";

it("fills a collection with the maps that came and keeps waiting for the others", () => {
  const maps = [{ id: "a", onlineId: 1 }, { id: "a2", onlineId: 1 }, { id: "b", onlineId: 9 }, { id: "c", onlineId: null }];
  expect(arrived([1, 2, 2], maps)).toEqual({ here: ["a", "a2"], rest: [2] });
  expect(arrived([], maps)).toEqual({ here: [], rest: [] });
});
