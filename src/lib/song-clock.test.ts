import { expect, it } from "vitest";
import { SongClock } from "./song-clock";

/** What it says, for what the song says at some times. */
const read = (rate: number, ...all: [song: number, now: number, playing?: boolean][]): { said: number[]; clock: SongClock } => {
  const clock = new SongClock();
  return { clock, said: all.map(([song, now, playing = true]) => clock.read(song, now, rate, playing)) };
};

it("goes on while the song says the same, as fast as it plays", () => {
  const { said: [first, second] } = read(1, [1000, 0], [1000, 16]);
  expect(first).toBe(1000);
  expect(second).toBeGreaterThan(1010);
  expect(second).toBeLessThanOrEqual(1016);
  expect(read(1.5, [1000, 0], [1000, 20]).said[1]).toBeGreaterThan(1025);
});

it("doesn't go back if the song does by a little", () => {
  const song = [1000, 1016, 1032, 1020, 1064, 1050, 1096, 1112, 1100, 1144];
  const { said, clock } = read(1, ...song.map((time, i): [number, number] => [time, i * 16]));
  expect(said).toEqual([...said].sort((a, b) => a - b));
  expect(Math.abs(said.at(-1)! - 1144)).toBeLessThan(20);
  expect(clock.backSteps).toBe(3);
});

it("goes where the song is moved to, and stops with it", () => {
  expect(read(1, [1000, 0], [5000, 16], [2000, 32], [2000, 1000, false]).said).toEqual([1000, 5000, 2000, 2000]);
});
