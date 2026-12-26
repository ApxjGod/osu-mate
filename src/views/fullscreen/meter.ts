/* meter.ts: how smooth it all is, for computers where it isn't. Ctrl+F11 shows the frames a second and how long
 * drawing one takes, Ctrl+F12 leaves parts out one after another, and Ctrl+Shift+F12 tries them all and copies
 * a report to send along with a bug. */
import { t } from "../../lib/i18n";
import { systemLines } from "../../lib/report";
import { toast } from "../../ui/controls";
import { setRenderScale } from "../../ui/render-scale";
import { setStills } from "../../ui/still";

/** what's left out; in English, as it's for reports */
const TESTS = {
  everything: {},
  "no side panel": { panel: true },
  "no drawing": { drawing: true },
  "half resolution": { pixels: true },
  "no background": { cover: true },
  "nothing behind": { app: true },
  "no blur effects": { blur: true },
  "no bitmaps": { stills: true },
} as const satisfies Record<string, Partial<Record<Part, true>>>;
type Part = "panel" | "drawing" | "pixels" | "cover" | "app" | "blur" | "stills";
type Test = keyof typeof TESTS;
const NAMES = Object.keys(TESTS) as Test[];

/** how often the numbers change, ms */
const EVERY = 500;
/** what a test takes in the report, after a moment to settle, ms */
const SETTLE = 700;
const LENGTH = 3000;
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

class Tally {
  private readonly since = performance.now();
  private frames = 0;
  private sum = 0;
  private worst = 0;

  add(ms: number): void {
    this.frames++;
    this.sum += ms;
    this.worst = Math.max(this.worst, ms);
  }

  get age(): number {
    return performance.now() - this.since;
  }

  toString(): string {
    if (!this.frames) return "nothing drawn (was the song playing?)";
    return `${Math.round((this.frames * 1000) / this.age)} fps · draw ${(this.sum / this.frames).toFixed(1)} ms · worst ${this.worst.toFixed(1)} ms`;
  }
}

export class Meter {
  private on = false;
  private test: Test = "everything";
  private now = new Tally();
  /** the whole of a test that runs for the report */
  private whole: Tally | null = null;
  private reporting = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly box: HTMLElement,
    private readonly about: { open(): boolean; showing(): string },
  ) {}

  leavesOut(part: Part): boolean {
    return part in TESTS[this.test];
  }

  /** `back`: how often the song's clock went back since the last time. */
  frame(ms: number, back: () => number): void {
    if (!this.on) return;
    this.now.add(ms);
    this.whole?.add(ms);
    if (this.now.age < EVERY) return;
    const times = back();
    this.box.textContent = `[${this.test}] ${this.now}${times ? ` · time back ${times}×` : ""}`;
    this.now = new Tally();
  }

  /** Whether the key was for this. */
  key({ key, ctrlKey, shiftKey }: KeyboardEvent): boolean {
    if (!ctrlKey || (key !== "F11" && key !== "F12")) return false;
    if (this.reporting) return true;
    if (key === "F11") this.show(!this.on);
    else if (shiftKey) void this.report();
    else if (this.on) this.try(NAMES[(NAMES.indexOf(this.test) + 1) % NAMES.length]);
    return true;
  }

  private show(on: boolean): void {
    this.on = on;
    this.box.hidden = !on;
    this.try("everything");
  }

  private try(test: Test): void {
    this.test = test;
    setRenderScale(this.leavesOut("pixels") ? 0.5 : 1);
    setStills(!this.leavesOut("stills"));
    this.root.classList.toggle("test-no-cover", this.leavesOut("cover"));
    document.body.classList.toggle("fs-test-alone", this.leavesOut("app"));
    document.body.classList.toggle("fs-test-no-blur", this.leavesOut("blur"));
    this.now = new Tally();
    this.box.textContent = `[${test}] …`;
  }

  private async report(): Promise<void> {
    const was = this.on;
    this.reporting = true;
    this.show(true);
    const rows: string[] = [];
    for (const test of NAMES) {
      if (!this.about.open()) break;
      this.try(test);
      await wait(SETTLE);
      this.whole = new Tally();
      await wait(LENGTH);
      rows.push(`${test}: ${this.whole}`);
    }
    this.whole = null;
    this.reporting = false;
    this.show(was);
    if (rows.length < NAMES.length) return;
    try {
      await navigator.clipboard.writeText(["osu!mate frame meter report", ...(await systemLines()), `Showing: ${this.about.showing()}`, "", ...rows].join("\n"));
      toast(t("The report is copied, now you can paste it anywhere"), { kind: "success" });
    } catch {
      toast(t("Couldn't access the clipboard"), { kind: "danger" });
    }
  }
}
