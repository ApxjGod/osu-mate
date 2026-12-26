import { describe, expect, it } from "vitest";
import { parseSkinIni } from "./ini";
import { FileSource, frameAt, TextureChain } from "./textures";

const skin = (names: string[], ini: string | null = null) => new FileSource(names.map((name): [string, string] => [name, name]), ini === null ? null : parseSkinIni(ini));
const names = (animation: ReturnType<TextureChain["animation"]>) => animation?.frames.map(({ url }) => url);

describe("a skin's pictures", () => {
  it("are found however they're written, the large one first", () => {
    const it = skin(["Cursor.png", "cursor@2x.png", "sub\\Note1.JPG", "odd.name.png", "raw"]);
    expect(it.texture("cursor")).toEqual({ url: "cursor@2x.png", ratio: 2 });
    expect(it.texture("cursor@2x.png")).toEqual({ url: "cursor@2x.png", ratio: 2 });
    expect(it.texture("SUB/note1")).toEqual({ url: "sub\\Note1.JPG", ratio: 1 });
    expect(it.texture("odd.name")).toEqual({ url: "odd.name.png", ratio: 1 });
    expect(it.texture("raw")).toEqual({ url: "raw", ratio: 1 });
    expect(it.texture("nothing")).toBeNull();
  });

  it("are an animation from one skin, or a single one", () => {
    const chain = new TextureChain([skin(["hit-0.png", "hit-1.png", "hit-3.png", "one.png"], "AnimationFramerate: 20"), skin(["hit-2.png", "one-0.png", "two-0.png"])]);
    const hit = chain.animation("hit", true, true, { applyConfigFrameRate: true })!;
    expect(names(hit)).toEqual(["hit-0.png", "hit-1.png"]);
    expect(hit.frameLength).toBe(50);
    expect(names(chain.animation("one", true, false))).toEqual(["one.png"]);
    expect(names(chain.animation("two", true, false))).toEqual(["two-0.png"]);
    expect(chain.animation("two", false, false)).toBeNull();
    expect(chain.animation("two", true, false, { applyConfigFrameRate: true })!.frameLength).toBe(1000);
  });

  it("follow each other, over and over or once", () => {
    const frames = ["a", "b", "c"].map((url) => ({ url, ratio: 1 }));
    const at = (loop: boolean, ms: number) => frameAt({ frames, frameLength: 10, loop }, ms).url;
    expect([-5, 0, 10, 29, 30, 45].map((ms) => at(true, ms)).join("")).toBe("aabcab");
    expect([0, 29, 300].map((ms) => at(false, ms)).join("")).toBe("acc");
  });
});
