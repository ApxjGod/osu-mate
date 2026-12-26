import { describe, expect, it } from "vitest";
import { LATEST_VERSION, maniaLayout, parseSkinIni, STRETCHED } from "./ini";

const version = (value: string): number => parseSkinIni(`[General]\nVersion: ${value}\n`).version;
const mania = (keys: number, ...lines: string[]) => parseSkinIni(["[Mania]", ...lines].join("\n")).mania.get(keys);
const usual = maniaLayout(4);

describe("a skin.ini", () => {
  it("has a version, or is an old one", () => {
    expect(version("2.5")).toBe(2.5);
    expect(version("latest")).toBe(LATEST_VERSION);
    expect(version("2.4 // the old one")).toBe(2.4);
    expect(version("2,5")).toBe(1);
    expect(parseSkinIni("Name: something").version).toBe(1);
    expect(parseSkinIni("\uFEFF[General]\r\nVersion: 2\r\n").version).toBe(2);
  });

  it("keeps what it sets in any section, and colours apart from that", () => {
    const ini = parseSkinIni("[General]\nName: mine\nAnimationFramerate: 30\n[Fonts]\nScorePrefix: a:b\n[Colours]\nCombo2: 4,5,6\nCombo1: 1,2,3\nSliderBorder: 7,8,9,10\nBroken: 1,2\n[Nothing]\nCursorRotate: 0");
    expect([...ini.config]).toEqual([["AnimationFramerate", "30"], ["ScorePrefix", "a:b"], ["CursorRotate", "0"]]);
    expect(ini.combo).toEqual([[4, 5, 6, 255], [1, 2, 3, 255]]);
    expect([...ini.colours]).toEqual([["SliderBorder", [7, 8, 9, 10]]]);
  });
});

describe("its osu!mania stages", () => {
  it("are for the number of keys that's given, wherever that is", () => {
    const layout = mania(4, "ColumnWidth: 40,50,50,40", "HitPosition: 402", "Keys: 4", "ColumnSpacing: 10,0,10", "ColumnLineWidth: 1,1,1,1,1", "NoteBodyStyle: Stretch", "Colour1: 10,20,30,128", "NoteImage0: Notes\\note1", "JudgementLine: 0")!;
    expect(layout).toMatchObject({ widths: [64, 80, 80, 64], gaps: [16, 0, 16], lines: [1, 1, 1, 1, 1], line: false, body: STRETCHED });
    expect(layout.hit).toBeCloseTo(usual.hit);
    expect(layout.colours.get("Colour1")).toEqual([10, 20, 30, 128]);
    expect(layout.pictures.get("NoteImage0")).toBe("Notes\\note1");
  });

  it("take what isn't a number in a list for 0, and keep the line on the lower half", () => {
    const layout = mania(2, "Keys: 2", "HitPosition: 100", "ColumnWidth: 30,abc,99")!;
    expect(layout.widths).toEqual([48, 0]);
    expect(layout.hit).toBeCloseTo(384);
  });

  it("are the first ones for each number of keys", () => {
    const ini = parseSkinIni("[Mania]\nKeys: 4\nColumnWidth: 20\n[Mania]\nKeys: 4\nColumnWidth: 40\n[Mania]\nColumnWidth: 25\n[Colours]\n[Mania]\nKeys: 7");
    expect(ini.mania.get(4)!.widths).toEqual([32, 48, 48, 48]);
    expect(ini.mania.get(7)!.widths[0]).toBe(48);
  });

  it("end at a mistake", () => {
    expect(mania(4, "Keys: 4", "BarlineHeight: 2", "HitPosition: nope", "ColumnWidth: 20", "JudgementLine: 0")).toMatchObject({ bar: 2, widths: usual.widths, line: true });
    expect(mania(4, "Keys: 4", "ColumnStart: x", "ColumnWidth: 20")).toMatchObject({ widths: usual.widths });
    expect(mania(5, "Keys: x", "Keys: 5", "Colour1: 300,0,0", "ColourLight1: 1,2,3")!.colours.size).toBe(0);
    expect(mania(0, "Keys: 0")).toBeUndefined();
  });
});
