import { expect, it, vi } from "vitest";

vi.stubGlobal("screen", { width: 1920, height: 1080 });
const { closest, screens } = await import("./skin-wishes");

it("knows which shape a screen has", () => {
  expect([[1920, 1080], [2560, 1600], [1366, 768], [3440, 1440], [1024, 768], [5120, 1440]].map(([w, h]) => closest(w, h))).toEqual(["16:9", "16:10", "16:9", "21:9", "4:3", "32:9"]);
  expect(screens().filter(({ label }) => label.includes("your screen")).map(({ value }) => value)).toEqual(["16:9"]);
});
