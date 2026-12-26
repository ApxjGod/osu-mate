import { expect, it } from "vitest";
import { wavFallback } from "./wav";

const text = (words: string): number[] => [...words].map((letter) => letter.charCodeAt(0));
const small = (value: number): number[] => [value & 255, (value >> 8) & 255];
const large = (value: number): number[] => [...small(value), ...small(value >>> 16)];
const part = (name: string, bytes: number[]): number[] => [...text(name), ...large(bytes.length), ...bytes];

/** A file with one channel, in blocks of some bytes. */
function read(format: number, block: number, data: number[]) {
  const head = [...small(format), ...small(1), ...large(44_100), ...large(0), ...small(block), ...small(0)];
  const all = [...text("WAVE"), ...part("fmt ", head), ...part("data", data)];
  return wavFallback(new Uint8Array(part("RIFF", all)).buffer);
}
const values = (read: ReturnType<typeof wavFallback>): number[] | null => (read && "channels" in read ? [...read.channels[0]].map((value) => Math.round(value * 32_768)) : null);

it("takes out an Ogg that's in it", () => {
  const ogg = [...text("OggS"), 0, 2, 9, 9];
  const found = read(0x674f, 1, ogg);
  expect(found && "encoded" in found && [...new Uint8Array(found.encoded)]).toEqual(ogg);
});
it("reads both kinds of ADPCM", () => {
  // the first predictor, a step of 16, two values from before, and then the differences 0, 0, 1, 0
  const microsoft = [0, ...small(16), ...small(100), ...small(50), 0x00, 0x10];
  expect(values(read(2, microsoft.length, microsoft))).toEqual([50, 100, 100, 100, 116, 116]);
  // begins at 0; a difference of 7, then none
  const ima = [...small(0), 0, 0, 0x07, 0, 0, 0];
  expect(values(read(0x11, ima.length, ima))).toEqual([0, 11, 13, 14, 15, 16, 17, 18, 19]);
});
it("leaves alone what a browser can read, and what nobody can", () => {
  expect([read(1, 2, [1, 2, 3, 4]), read(0x31, 65, Array(65).fill(0)), wavFallback(new Uint8Array(3).buffer)]).toEqual([null, null, null]);
});
