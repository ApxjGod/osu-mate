import { describe, expect, it } from "vitest";
import { Queue, type Rules } from "./queue";

const inOrder: Rules = { shuffle: false, repeat: "off" };
const shuffled: Rules = { shuffle: true, repeat: "off" };

function queue(list: number[], first: number): Queue {
  const made = new Queue();
  made.start(first, list);
  return made;
}

describe("the queue", () => {
  it("goes on through the list, and ends with it", () => {
    const songs = queue([4, 7, 9], 7);
    expect(songs.next(inOrder)).toBe(9);
    songs.go(9);
    expect(songs.next(inOrder)).toBeNull();
    expect(songs.next({ ...inOrder, repeat: "all" })).toBe(4);
  });

  it("has nothing after a single song, unless it repeats", () => {
    const songs = queue([4], 4);
    expect(songs.next(shuffled)).toBeNull();
    expect(songs.next({ ...inOrder, repeat: "all" })).toBe(4);
  });

  it("plays each song once before any again when shuffled", () => {
    const list = [1, 2, 3, 4, 5, 6];
    const songs = queue(list, 3);
    const played = [3];
    for (let i = 0; i < 5; i++) {
      const next = songs.next(shuffled)!;
      expect(songs.next(shuffled)).toBe(next);
      songs.go(next);
      played.push(next);
    }
    expect([...played].sort()).toEqual(list);
    expect(songs.next(shuffled)).not.toBe(played[5]);
  });

  it("goes back the way it came, then up the list", () => {
    const songs = queue([1, 2, 3], 2);
    songs.go(3);
    expect(songs.back(false)).toBe(2);
    expect(songs.back(true)).toBeNull();
    expect(songs.back(false)).toBe(1);
    expect(songs.back(false)).toBeNull();
  });

  it("keeps its list when a song in it is picked, and gets a new one otherwise", () => {
    const songs = queue([1, 2, 3], 1);
    songs.start(2);
    expect(songs.next(inOrder)).toBe(3);
    songs.start(8);
    expect(songs.next(inOrder)).toBeNull();
  });

  it("leaves out what can't be played", () => {
    const songs = queue([1, 2, 3], 1);
    songs.drop(2);
    expect(songs.next(inOrder)).toBe(3);
  });

  it("can be put away and taken up again", () => {
    const songs = queue([1, 2, 3], 1);
    songs.go(2);
    const saved = songs.save();
    songs.clear();
    expect(songs.next(inOrder)).toBeNull();
    songs.restore(saved);
    expect(songs.next(inOrder)).toBe(3);
    expect(songs.back(true)).toBe(1);
  });
});
