import { describe, expect, it } from "vitest";
import { SoundChain } from "./sounds";
import { FileSource } from "./textures";

const skin = (...names: string[]) => new FileSource(names.map((name): [string, string] => [name, name]), null);
const triangles = skin("normal-hitnormal.wav", "soft-hitclap.wav", "hitwhistle.wav", "catch-banana.wav");

describe("hit sounds", () => {
  it("come from the first skin that has one, with or without the bank", () => {
    const chain = new SoundChain([skin("hitclap.mp3", "Drum-HitWhistle.OGG"), triangles], 1);
    expect(chain.find("soft-hitclap")).toBe("hitclap.mp3");
    expect(chain.find("drum-hitwhistle")).toBe("Drum-HitWhistle.OGG");
    expect(chain.find("normal-hitnormal")).toBe("normal-hitnormal.wav");
    expect(chain.find("soft-hitfinish")).toBeUndefined();
  });

  it("are a drum's in old skins first, then the usual ones of the last", () => {
    const chain = new SoundChain([skin("taiko-soft-hitclap.wav", "normal-hitnormal.ogg"), skin("taiko-hitnormal.wav"), triangles], 2);
    expect(chain.find("taiko:b:soft-hitclap:soft")).toBe("taiko-soft-hitclap.wav");
    // the first skin's isn't for a drum
    expect(chain.find("taiko:b:normal-hitnormal:drum")).toBe("taiko-hitnormal.wav");
    expect(chain.find("taiko:s:drum-hitwhistle:normal")).toBe("hitwhistle.wav");
    expect(chain.find("taiko:f:normal-hitflourish:strong")).toBeUndefined();
  });

  it("are argon's own drums, by how loud they are", () => {
    const chain = new SoundChain([skin("taiko-drum-hitnormal.wav", "taiko-strong-hitflourish.wav", "taiko-hitclap.wav"), triangles], 0, true);
    expect(chain.find("taiko:b:soft-hitnormal:drum")).toBe("taiko-drum-hitnormal.wav");
    expect(chain.find("taiko:b:soft-hitclap:strong")).toBe("taiko-hitclap.wav");
    expect(chain.find("taiko:f:soft-hitflourish:strong")).toBe("taiko-strong-hitflourish.wav");
    expect(chain.find("taiko:s:soft-hitclap:normal")).toBeUndefined();
    // after a sound of the beatmap's own
    expect(chain.find("taiko:S:soft-hitclap:normal")).toBe("soft-hitclap.wav");
  });

  it("are a banana's", () => {
    expect(new SoundChain([skin("hitclap.wav"), triangles], 1).find("catch:banana:3")).toBe("catch-banana.wav");
    expect(new SoundChain([skin("metronomelow.ogg"), triangles], 1).find("catch:banana:0")).toBe("metronomelow.ogg");
  });
});
