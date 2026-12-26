import { describe, expect, it } from "vitest";
import { eased, EASING_COUNT } from "./easings";
import { numbered, readStoryboard, valueAt } from "./storyboard";

const difficulty = (events: string[], general = ""): string => ["osu file format v14", "[General]", general, "[Events]", ...events, "[TimingPoints]", "0,500,4,2,0,100,1,0"].join("\r\n");
const only = (...events: string[]) => readStoryboard(difficulty(events), null).sprites[0];

describe("what a storyboard's lines mean", () => {
  it("a picture and its commands", () => {
    const { sprites, widescreen, replacesBackground } = readStoryboard(difficulty(['0,0,"bg.jpg",0,0', 'Sprite,Foreground,Centre,"SB\\A, b.png",320,240', " F,0,1000,2000,0,1", " M,0,1000,2000,0,0,640,480"]), null);
    expect({ count: sprites.length, widescreen, replacesBackground }).toEqual({ count: 1, widescreen: false, replacesBackground: false });
    const [sprite] = sprites;
    expect(sprite).toMatchObject({ name: "sb/a, b.png", anchor: [0.5, 0.5], start: 1000, end: 2000 });
    expect([999, 2001].map((ms) => sprite.at(ms))).toEqual([null, null]);
    expect(sprite.at(1500)).toMatchObject({ alpha: 0.5, x: 320, y: 240, picture: "sb/a, b.png" });
  });

  it("no end means at once, and more goals follow one after another", () => {
    const sprite = only("Sprite,Pass,TopLeft,a.png,10,20", " MX,0,0,,50", " F,0,0,100,0,1,0.5");
    expect(sprite.at(50)).toMatchObject({ x: 50, y: 20, alpha: 0.5 });
    expect(sprite.at(200)!.alpha).toBe(0.5);
    expect(sprite.end).toBe(200);
  });

  it("a loop takes as long as what's in it", () => {
    const sprite = only("Sprite,Foreground,Centre,a.png,0,0", " L,1000,3", "  F,0,100,200,0,1", "  F,0,200,300,1,0", " S,0,1100,1700,1");
    expect(sprite.tracks.alpha!.map(({ start }) => start)).toEqual([1100, 1200, 1300, 1400, 1500, 1600]);
    expect([sprite.start, sprite.end]).toEqual([1100, 1700]);
  });

  it("nothing if it needs a hitsound", () => {
    expect(only("Sprite,Foreground,Centre,a.png,0,0", " T,HitSoundClap,0,1000", "  F,0,0,100,1,0")).toBeUndefined();
  });

  it("colours, turned pictures and added light", () => {
    const sprite = only("Sprite,3,1,a.png,0,0", " C,0,0,100,255,0,0,0,0,255", " P,0,50,,A", " P,0,0,100,H");
    expect(sprite.at(0)).toMatchObject({ red: 1, green: 0, blue: 0, mirrored: true, additive: false });
    expect(sprite.at(100)).toMatchObject({ red: 0, green: 0, blue: 1, mirrored: false, additive: true });
  });

  it("animations, over and over or once", () => {
    const film = (loop: string) => only(`Animation,Foreground,Centre,"sb/run.png",0,0,4,100,${loop}`, " F,0,0,1000,1");
    expect([250, 450].map((ms) => film("LoopForever").at(ms)!.picture)).toEqual(["sb/run2.png", "sb/run0.png"]);
    expect(film("LoopOnce").at(900)!.picture).toBe("sb/run3.png");
    expect(film("LoopOnce").pictures).toHaveLength(4);
    expect(numbered("a/b.c/x", 3)).toBe("a/b.c/x3");
  });

  it("isn't there before its first fade in", () => {
    expect(only("Sprite,Foreground,Centre,a.png,0,0", " M,0,0,5000,0,0,100,100", " F,0,2000,2500,0,1").start).toBe(2000);
  });
});

describe("both files of a storyboard", () => {
  const shared = ["[Variables]", "$in=F,0,0,500,0,1", "$inside=9", "[Events]", "Sprite,Background,Centre,bg.jpg,320,240", " $in", "Sprite,Overlay,Centre,top.png,320,240", " $in"].join("\n");

  it("are put together, the difficulty's above", () => {
    const board = readStoryboard(difficulty(['0,0,"BG.jpg",0,0', "Sprite,Background,Centre,mine.png,320,240", " $in"], "WidescreenStoryboard: 1"), shared);
    expect(board.sprites.map(({ name }) => name)).toEqual(["bg.jpg", "mine.png", "top.png"]);
    expect(board).toMatchObject({ widescreen: true, replacesBackground: true });
  });

  it("replace the background with a picture that does nothing", () => {
    const board = readStoryboard(difficulty(['0,0,"bg.jpg",0,0']), '[Events]\nVideo,0,"v.mp4"\nSprite,Background,Centre,"bg.jpg",320,240\nSprite,Foreground,Centre,a.png,0,0\n F,0,0,100,1');
    expect(board).toMatchObject({ replacesBackground: true, sprites: { length: 1 } });
  });
});

describe("values", () => {
  const track = only("Sprite,Foreground,Centre,a.png,0,0", " S,0,0,100,2,3", " S,0,500,600,5,6").tracks.size;

  it("are kept before, between and after changes", () => {
    expect([-100, 50, 300, 550, 9999].map((ms) => valueAt(track, ms, 1))).toEqual([2, 2.5, 3, 5.5, 6]);
    expect(valueAt(undefined, 0, 7)).toBe(7);
  });

  it("start and end where they should with every easing", () => {
    expect(EASING_COUNT).toBe(35);
    for (let easing = 0; easing < EASING_COUNT; easing++) {
      expect(eased(easing, 0), `${easing}`).toBeCloseTo(0, 2);
      expect(eased(easing, 1), `${easing}`).toBeCloseTo(1, 2);
    }
    expect([1, 2, 99].map((easing) => eased(easing, 0.5))).toEqual([0.75, 0.25, 0.5]);
  });
});
