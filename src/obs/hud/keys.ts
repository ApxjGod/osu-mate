/* keys.ts: the keys one plays with, in the live overlay. The ones held are lit, and every press leaves a trail that
 * rises. Rust reads the keyboard (keys.rs) and only tells about these. */
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import type { ObsKeys } from "../../lib/obs-parts";
import type { TosuNow } from "../../lib/tosu";
import { heard, parts } from "../link";
import { live } from "../live";
import { news } from "../shared";
import { fill, type MakePiece } from "./piece";

/** ms a trail takes to the top */
const RISE = 1100;
/** ms a press lasted if it was over before anyone said so */
const TAP = 25;
const SPACE = 0x39;

/** Which of osu!lazer's bindings are used (as keys.rs names them), and how many of them are shown. */
function bindings({ mode, keys }: TosuNow): [name: string, count: number] {
  if (mode === 1) return ["taiko/0", 4];
  if (mode === 2) return ["fruits/0", 3];
  if (mode !== 3) return ["osu/0", 2];
  const columns = keys ?? 0;
  // more than ten are two players' stages
  return [`mania/${columns > 10 ? 1000 + columns : columns}`, columns];
}

interface Press {
  column: number;
  from: number;
  to: number | null;
}
interface Column {
  keys: number[];
  cap: HTMLElement;
  number: HTMLElement;
  /** the press that's still held */
  held: Press | null;
  /** all there were, and how many before this try */
  count: number;
  before: number;
}

export const keys: MakePiece = (el) => {
  const { all, trails, caps, speed } = fill<"all" | "trails" | "caps" | "speed">(el, `
    <div class="keys" data-is="all"><span class="caption" data-is="speed"></span><canvas data-is="trails"></canvas><div class="caps" data-is="caps"></div></div>`);
  const canvas = trails as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const other = news();
  let columns: Column[] = [];
  let presses: Press[] = [];

  const countOf = (which: number[], { count }: ObsKeys): number => which.reduce((sum, key) => sum + (count[key] ?? 0), 0);
  const NONE: ObsKeys = { down: [], count: {} };

  function setUp(now: TosuNow): void {
    const [name, count] = bindings(now);
    const used = (parts.keymap?.map[name] ?? []).slice(0, count);
    if (!other(JSON.stringify([used, parts.keymap?.names]))) return;
    all.hidden = !used.length;
    const label = ([key]: number[]): string => (key === SPACE ? "␣" : (parts.keymap?.names[key] ?? "").trim().slice(0, 3).toUpperCase());
    caps.innerHTML = used.map((which) => `<div class="cap"><b>${esc(label(which))}</b><small>0</small></div>`).join("");
    columns = used.map((which, i) => {
      const cap = caps.children[i] as HTMLElement;
      const pressed = countOf(which, parts.keys ?? NONE);
      return { keys: which, cap, number: cap.querySelector("small")!, held: null, count: pressed, before: pressed };
    });
    presses = [];
  }

  function take(said: ObsKeys): void {
    const ms = performance.now();
    columns.forEach((one, column) => {
      const down = one.keys.some((key) => said.down.includes(key));
      const count = countOf(one.keys, said);
      const press = (from: number, to: number | null): Press => presses[presses.push({ column, from, to }) - 1];
      if (one.held && !down) one.held.to = ms;
      if (!down) {
        if (!one.held && count > one.count) press(ms - TAP, ms);
        one.held = null;
      } else one.held ??= press(ms, null);
      one.count = count;
      one.cap.classList.toggle("down", down);
      one.number.textContent = `${Math.max(0, count - one.before)}`;
    });
  }
  heard.on("keys", (said) => said && take(said));

  function drawTrails(ms: number): void {
    const { clientWidth: width, clientHeight: height } = canvas;
    const sharp = Math.min(2, devicePixelRatio);
    const [w, h] = [width, height].map((size) => Math.round(size * sharp));
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    else ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;
    const colour = getComputedStyle(all).getPropertyValue("--accent");
    const fade = ctx.createLinearGradient(0, 0, 0, h);
    fade.addColorStop(0, "transparent");
    fade.addColorStop(0.65, colour);
    ctx.fillStyle = fade;
    presses = presses.filter(({ to }) => to === null || ms - to < RISE);
    const up = (when: number): number => h - ((ms - when) / RISE) * h;
    for (const { column, from, to } of presses) {
      const cap = columns[column].cap;
      const [top, bottom] = [Math.max(0, up(from)), to === null ? h : up(to)];
      ctx.beginPath();
      ctx.roundRect(cap.offsetLeft * sharp, top, cap.offsetWidth * sharp, Math.max(3 * sharp, bottom - top), 4 * sharp);
      ctx.fill();
    }
  }

  return {
    begin() {
      presses = [];
      for (const one of columns) {
        one.before = one.count;
        one.number.textContent = "0";
      }
    },
    draw() {
      setUp(live.now!);
      if (all.hidden) return;
      const ms = performance.now();
      drawTrails(ms);
      const lately = presses.filter(({ from }) => ms - from < 1000).length;
      speed.textContent = lately ? `${lately} ${t("KPS")}` : "";
    },
  };
};
