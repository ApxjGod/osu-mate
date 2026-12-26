/* Stage: the cover from wall to wall, lights along the floor and beams from above. When osu!mate follows a
 * play in osu!, the show goes with it: a combo brings the lights up, losing it cuts them, little health makes
 * it dark at the edges, and a full combo gets the finale it deserves.
 *
 * In OBS it can be over the game itself. Then there's no picture, only the lights and the words. */
import { isLinux } from "../../../../lib/api";
import type { FeelFrame } from "../../../../lib/vis/feel";
import { css, mix, type Rgb, WHITE } from "../../../../lib/vis/palette";
import { reduceMotion } from "../../../../ui/controls";
import { Motes } from "../../motes";
import { type Box, coarse, type Draw, follow, gradient, layer, type Scene, type Strip, write } from "../../scene";
import { Ending } from "./ending";
import { Lamps } from "./lamps";
import { clamp, flicker, heartbeat, pass, Spring } from "./moves";
import { Numbers } from "./numbers";

const GOLD: Rgb = [255, 224, 168];
const ALARM: Rgb = [255, 96, 84];
const ASH: Rgb = [148, 148, 156];
/** beams from above: where they hang and how they swing */
const BEAMS = [
  { at: 0.12, lean: 0.34, pace: 0.23 },
  { at: 0.36, lean: 0.12, pace: -0.31 },
  { at: 0.64, lean: -0.12, pace: 0.29 },
  { at: 0.88, lean: -0.34, pace: -0.21 },
];

/** Light that passes over everything, from the left. */
interface Sweep {
  at: number;
  lasts: number;
  wide: number;
  alpha: number;
}

const NOTHING: Pick<FeelFrame, "energy" | "grief" | "danger" | "breath" | "rest" | "end"> = { energy: 0, grief: 0, danger: 0, breath: 0, rest: 0, end: null };

class Show {
  /** seconds, also while the song stands still */
  now = 0;
  readonly lamps = new Lamps();
  readonly numbers = new Numbers();
  readonly motes = new Motes({ drag: 0.45 });
  readonly camera = { x: new Spring(1.95, 0.45), y: new Spring(1.95, 0.45), turn: new Spring(1.75, 0.4), near: new Spring(1.5, 0.6) };
  sweeps: Sweep[] = [];
  ending: Ending | null = null;
  endThere = 0;
  /** all of it is bright for a moment */
  flash = 0;
  jolted = -Infinity;
  /** motes to let go at once, and each second */
  burst = 0;
  rising = 0;
  /** the title goes down with the floor, a little later */
  low = 0;

  shake(far: number, turn: number, near: number): void {
    const side = (): number => Math.random() * 2 - 1;
    this.camera.x.push(side() * far);
    this.camera.y.push(side() * far * 0.8);
    this.camera.turn.push(Math.sign(side()) * turn);
    this.camera.near.push(near);
  }

  /** Answers what happened in the play since the last frame. */
  answer({ events }: FeelFrame, calm: boolean): void {
    const { now, lamps, numbers } = this;
    for (const event of events) {
      if (event.kind === "start") {
        lamps.reset();
        lamps.dark(now, 1, 0.05, 0.8);
        numbers.reset();
        this.ending = null;
        this.rising = 0;
      } else if (event.kind === "miss") {
        this.jolted = now;
        // with the combo gone there's a larger one
        if (calm || events.some(({ kind }) => kind === "break")) continue;
        const hard = Math.min(1, 0.35 + event.combo / 300) * Math.min(1.6, Math.sqrt(event.n));
        this.shake(0.0035 * hard, 0.0035 * hard, 0.008 * hard);
      } else if (event.kind === "break") {
        this.jolted = now;
        lamps.dark(now, 0.5 + 0.5 * event.size, 0.1 + 0.3 * event.size, 0.45 + 0.45 * event.size);
        numbers.drop(event.lost, now);
        if (!calm) this.shake(0.009 * event.size, 0.009 * event.size, 0.022 * event.size);
      } else if (event.kind === "milestone") {
        this.sweeps.push({ at: now, lasts: 0.95, wide: 0.13, alpha: event.big ? 0.2 : 0.12 });
        lamps.run(now);
        lamps.swell = Math.max(lamps.swell, event.big ? 0.55 : 0.3);
        numbers.jump(now);
        if (event.big) this.burst += 26;
      } else this.end(new Ending(event, now), calm);
    }
  }

  private end(ending: Ending, calm: boolean): void {
    const { now, lamps } = this;
    this.ending = ending;
    if (ending.event.kind === "fail") return lamps.out(now);
    lamps.ring(now);
    if (ending.event.kind === "pass") {
      lamps.swell = Math.max(lamps.swell, 0.5);
      this.burst += 14;
      this.sweeps.push({ at: now, lasts: 1.5, wide: 0.2, alpha: 0.16 });
      return;
    }
    lamps.swell = this.flash = 1;
    this.burst += 80;
    this.rising = 34;
    this.numbers.jump(now);
    if (!calm) this.camera.near.push(-0.03);
    this.sweeps.push({ at: now, lasts: 1.25, wide: 0.24, alpha: 0.34 }, { at: now + 0.16, lasts: 1.05, wide: 0.07, alpha: 0.26 });
  }
}

const fillAll = ({ c, W, H }: Scene, colour: string | CanvasGradient, how: { alpha?: number; mode?: GlobalCompositeOperation } = {}): void => {
  c.save();
  c.globalAlpha = how.alpha ?? 1;
  c.globalCompositeOperation = how.mode ?? "source-over";
  c.fillStyle = colour;
  c.fillRect(0, 0, W, H);
  c.restore();
};

/** Draws as if the floor were the ceiling, for lights that hang down. */
function turned(c: CanvasRenderingContext2D, strip: Strip | null, draw: () => void): void {
  c.save();
  if (strip?.flip) c.transform(1, 0, 0, -1, 0, strip.y * 2 + strip.h);
  draw();
  c.restore();
}

/** Something dark for words and lights to stand on, where the game is behind them. */
function ground(scene: Scene, dark: number): void {
  const { c, W, H, prefs, place } = scene;
  c.clearRect(0, 0, W, H);
  const { strip, lights } = place;
  const words = prefs.title || prefs.stats;
  if (!strip) {
    if (words || lights) fillAll(scene, gradient(c, [0, H, 0, H * (words ? 0.55 : 0.84)], [[0, `rgb(0 0 0 / ${(words ? 0.62 : 0.5) + dark})`], [0.55, `rgb(0 0 0 / ${(words ? 0.22 : 0.16) + dark / 2})`], [1, "rgb(0 0 0 / 0)"]]));
    return;
  }
  if (!lights) return;
  turned(c, strip, () => {
    const { x, y, w, h } = strip;
    c.fillStyle = gradient(c, [0, y + h, 0, y - h / 4], [[0, `rgb(0 0 0 / ${0.46 + dark})`], [0.5, `rgb(0 0 0 / ${0.16 + dark / 2})`], [1, "rgb(0 0 0 / 0)"]]);
    c.fillRect(x, y - h / 4, w, h * 1.25);
    if (x <= 1 && x + w >= W - 1) return;
    // it shouldn't end with a hard edge
    const soft = Math.min(0.2, (h * 0.8) / Math.max(1, w));
    c.globalCompositeOperation = "destination-in";
    c.fillStyle = gradient(c, [x, 0, x + w, 0], [[0, "transparent"], [soft, "#000"], [1 - soft, "#000"], [1, "transparent"]]);
    c.fillRect(0, 0, W, H);
  });
}

function cover(scene: Scene, show: Show, { grief, danger, rest, breath }: typeof NOTHING, failed: number, thump: number, calm: boolean): void {
  const { c, W, H, dt, clock, hit, kiai, picture } = scene;
  const { x, y, turn, near } = show.camera;
  if (calm) for (const spring of [x, y, turn, near]) spring.reset();
  else {
    x.step(dt);
    y.step(dt, 0.016 * failed);
    turn.step(dt, -0.008 * failed);
    near.step(dt, 0.035 * danger + 0.028 * breath + 0.005 * thump * danger - 0.03 * failed - 0.012 * rest);
  }
  const moved = [Math.sin(clock * 0.06) * 0.018 + x.at, Math.cos(clock * 0.045) * 0.012 + y.at] as const;
  // however it's moved and turned, no edge may show
  const least = 1 + 2 * Math.max(...moved.map(Math.abs)) + Math.abs(turn.at) * (W / H + H / W) * 1.05;
  const zoom = Math.max(least, 1.06 + 0.035 * hit + 0.02 * kiai + near.at);
  const all = { x: 0, y: 0, w: W, h: H };
  fillAll(scene, "#000");
  c.save();
  c.translate(W / 2, H / 2);
  c.rotate(turn.at);
  c.translate(-W / 2, -H / 2);
  picture.paint(scene, all, { zoom, moved });
  const unclear = picture.hasBlur ? clamp(0.75 * grief + 0.6 * failed) : 0;
  if (unclear > 0.01) {
    c.globalAlpha = unclear;
    picture.paint(scene, all, { soft: true, zoom, moved });
  }
  c.restore();
}

const shade = (c: CanvasRenderingContext2D, W: number, H: number): void => {
  c.fillStyle = gradient(c, [0, H, 0, H * 0.28], [[0, "rgb(0 0 0 / .92)"], [0.45, "rgb(0 0 0 / .4)"], [1, "rgb(0 0 0 / 0)"]]);
  c.fillRect(0, 0, W, H);
  c.fillStyle = gradient(c, [0, 0, W * 0.6, 0], [[0, "rgb(0 0 0 / .42)"], [1, "rgb(0 0 0 / 0)"]]);
  c.fillRect(0, 0, W, H);
};

/** The picture gets darker and loses its colours when it goes badly. */
function gloom(scene: Scene, { energy, grief, danger }: typeof NOTHING, failed: number, lit: number): void {
  const { c, W, H, prefs } = scene;
  const dark = 0.22 * (1 - lit) + 0.35 * failed;
  const sad = clamp(0.85 * grief + 0.5 * danger + failed);
  fillAll(scene, `rgb(0 0 0 / ${Math.min(0.9, 0.45 * prefs.dim * (1 - 0.3 * energy * lit) + dark)})`);
  c.drawImage(layer(scene, "stage", shade), 0, 0, W, H);
  // blending the whole window is too slow on Linux
  if (isLinux) return sad > 0.01 ? fillAll(scene, `rgb(10 12 18 / ${0.25 * sad})`) : undefined;
  if (sad > 0.01) fillAll(scene, "#777", { alpha: sad, mode: "saturation" });
  if (danger > 0.01) fillAll(scene, "rgb(186 200 255)", { alpha: 0.32 * danger, mode: "multiply" });
}

/** Beams from above that swing with the song; only when it's lively. */
function beams({ c, W, H, clock, look, sound, kiai, hit, place }: Scene, strength: number): void {
  const bright = strength * (0.1 + 0.3 * sound.bass + 0.25 * hit + 0.5 * kiai);
  if (bright < 0.01 || place.over || isLinux) return;
  c.save();
  c.globalCompositeOperation = "screen";
  BEAMS.forEach(({ at, lean, pace }, i) => {
    const angle = lean + Math.sin(clock * pace * 2.2 + i * 1.7) * 0.22;
    c.save();
    c.translate(W * at, -H * 0.04);
    c.rotate(angle);
    const colour = i % 2 ? look.b : look.a;
    const long = H * 1.05;
    c.fillStyle = gradient(c, [0, 0, 0, long], [[0, css(mix(colour, WHITE, 0.4), bright * 0.55)], [0.35, css(colour, bright * 0.22)], [1, css(colour, 0)]]);
    // wide and faint, narrow and bright
    for (const [top, bottom] of [[0.012, 0.15], [0.007, 0.08]]) {
      c.beginPath();
      c.moveTo(-W * top, 0);
      c.lineTo(W * top, 0);
      c.lineTo(W * bottom, long);
      c.lineTo(-W * bottom, long);
      c.fill();
    }
    c.restore();
  });
  c.restore();
}

function sweep({ c, W, H }: Scene, { wide, alpha }: Sweep, at: number, colour: Rgb): void {
  // a little slanted: sharp in front, soft behind
  const slope = H * 0.28;
  c.save();
  c.globalCompositeOperation = "screen";
  c.fillStyle = gradient(c, [0, 0, W, slope], [[at - wide, css(colour, 0)], [at - wide * 0.45, css(colour, alpha * 0.35)], [at - wide * 0.08, css(colour, alpha)], [at + wide * 0.12, css(colour, 0)]]);
  c.fillRect(0, 0, W, H);
  c.restore();
}

function closeIn(scene: Scene, near: number, alpha: number): void {
  if (alpha < 0.003) return;
  const { c, W, H } = scene;
  const dark = layer(scene, "dark", (own) => {
    const far = Math.hypot(W, H) / 2;
    const edge = own.createRadialGradient(W / 2, H / 2, far * 0.32, W / 2, H / 2, far);
    for (const [at, colour] of [[0, "rgb(6 0 3 / 0)"], [0.45, "rgb(6 0 3 / .5)"], [1, "rgb(6 0 3 / .94)"]] as const) edge.addColorStop(at, colour);
    own.fillStyle = edge;
    own.fillRect(0, 0, W, H);
  });
  // larger than the window it's only at the very edges
  const size = 2.25 - 1.1 * near;
  c.save();
  c.globalAlpha = Math.min(1, alpha);
  c.drawImage(dark, (W * (1 - size)) / 2, (H * (1 - size)) / 2, W * size, H * size);
  c.restore();
}

/** Light that the lamps throw up at the picture. */
function spill(scene: Scene, { x, w }: Box, floor: number, strength: number): void {
  if (strength < 0.004) return;
  const { c, W, H, look } = scene;
  const colour = coarse(look.a);
  const light = layer(scene, `spill ${colour.join()}`, (own) => {
    own.fillStyle = gradient(own, [0, H, 0, H * 0.35], [[0, css(colour)], [0.45, css(colour, 0.3)], [1, css(colour, 0)]]);
    own.fillRect(0, 0, W, H);
  });
  c.save();
  c.globalCompositeOperation = "screen";
  c.globalAlpha = Math.min(0.6, strength);
  c.drawImage(light, x, floor - H, w, H);
  c.restore();
}

export function stage(): Draw {
  const show = new Show();
  const { lamps, numbers, motes, camera } = show;
  return (scene) => {
    const { c, box, W, H, dt, look, sound, kiai, prefs, place, track } = scene;
    const now = (show.now += dt);
    const calm = reduceMotion();
    const play = scene.play;
    const feel: typeof NOTHING = play && prefs.react ? play : NOTHING;
    if (play && prefs.react) show.answer(play, calm);
    const { end, danger, energy, breath, rest } = feel;
    const failed = end?.kind === "fail" ? pass(end.t / 1.6) * end.k : 0;
    const thump = danger > 0.003 ? heartbeat(scene.beat, now) : 0;
    const flashes = !calm && prefs.flashes !== "off";
    const missing = flashes ? flicker(now - show.jolted) : 0;

    const count = Math.max(48, Math.min(200, Math.round(prefs.bars * 2.2)));
    const heights = sound.bars(count, prefs.mirror);
    lamps.step(count, heights, dt, now, missing);

    if (place.over) ground(scene, 0.2 * failed);
    else {
      cover(scene, show, feel, failed, thump, calm);
      gloom(scene, feel, failed, lamps.lit);
      if (missing) fillAll(scene, `rgb(0 0 0 / ${0.12 * missing})`);
      beams(scene, (0.5 + 0.8 * energy) * lamps.lit * (1 - 0.7 * danger));
    }

    // ── the floor ──
    const { strip } = place;
    const floor = strip ? strip.y + strip.h : box.y + box.h + scene.drop;
    const [left, width] = strip ? [strip.x, strip.w] : [box.x, box.w];
    const lift = 1 + 0.32 * energy * lamps.lit + 0.5 * lamps.swell + 0.25 * breath;
    const tall = strip ? strip.h * Math.min(1, 0.72 * lift) : box.h * Math.min(0.135, 0.095 * lift);
    const gold = mix(look.ink, GOLD, 0.6);
    if (kiai > 0.01 && (place.lights || !strip)) {
      turned(c, strip, () => {
        const reach = strip ? strip.h * 3 : H * 0.6;
        const from = strip ? floor : H;
        c.fillStyle = gradient(c, [0, from, 0, from - reach], [[0, css(look.a, (place.over ? 0.2 : 0.35) * kiai)], [1, css(look.a, 0)]]);
        c.fillRect(strip ? left : 0, from - reach, strip ? width : W, reach);
      });
    }
    if (place.lights) {
      const mood = (colour: Rgb, red: number): Rgb => mix(mix(colour, ALARM, red * danger), ASH, 0.85 * failed);
      turned(c, strip, () => {
        spill(scene, { x: strip ? left : 0, y: 0, w: strip ? width : W, h: H }, floor, (0.05 + 0.17 * sound.bass) * energy * lamps.lit + 0.2 * lamps.swell + 0.12 * breath);
        lamps.draw(c, { x: left, y: floor - tall, w: width, h: tall }, heights, now, strip ? strip.h * 0.02 : box.h * 0.003, { top: mood(look.ink, 0.55), bottom: mood(look.a, 0.35), flare: gold });
        if (!calm) motes.release(show.burst + show.rising * dt, () => {
          const i = Math.floor(Math.random() * count);
          return {
            x: left + ((i + Math.random()) / count) * width,
            y: floor - lamps.tops[i] * (0.3 + Math.random() * 0.7),
            dx: (Math.random() - 0.5) * box.h * 0.03,
            dy: -box.h * (0.07 + Math.random() * 0.13),
            size: box.h * (0.001 + Math.random() * 0.002),
            lives: 2 + Math.random() * 2.4,
            sway: box.h * (0.004 + Math.random() * 0.01),
            second: Math.random() < 0.6,
          };
        });
        motes.draw(c, dt, [look.ink, gold]);
      });
    }
    show.burst = 0;
    show.rising = show.rising < 0.5 ? 0 : show.rising * Math.exp(-dt / 1.6);

    // ── light and dark over everything ──
    show.sweeps = show.sweeps.filter(({ at, lasts }) => now - at < lasts);
    if (place.whole) {
      for (const each of show.sweeps) if (now >= each.at) sweep(scene, calm ? { ...each, alpha: each.alpha * 0.6 } : each, -0.2 + 1.5 * pass((now - each.at) / each.lasts), gold);
      if (show.flash > 0.005 && flashes) fillAll(scene, css(gold, 0.2 * show.flash), { mode: "screen" });
      closeIn(scene, Math.max(danger, failed * 0.6), (danger * (0.5 + 0.5 * thump * (calm ? 0.3 : 1)) + 0.55 * failed) * (place.over ? 0.6 : 1));
    }
    show.flash *= Math.exp(-dt / 0.22);

    // ── the words ──
    c.save();
    if (place.over) Object.assign(c, { shadowColor: "rgb(0 0 0 / .55)", shadowBlur: box.h * 0.012, shadowOffsetY: box.h * 0.002 });
    show.low = Math.abs(scene.drop - show.low) < 0.3 ? scene.drop : follow(show.low, scene.drop, dt, 0.2);
    const line = (at: number): number => box.y + show.low + box.h * at;
    const [x, right] = [box.x + box.w * 0.05, box.x + box.w * 0.95];
    const seen = !!play && prefs.stats && (play.phase === "play" || play.phase === "end");
    const taken = numbers.draw(c, play, { right, y: line(0.805), size: box.h * 0.064, dt, now, calm, wanted: seen ? 1 - 0.45 * rest : 0, fade: 1 - 0.4 * failed, warm: GOLD });
    if (prefs.title) {
      const room = box.w * 0.9 - taken;
      const faded = 1 - 0.45 * failed;
      write(c, track.title, x, line(0.74), { size: box.h * 0.1, weight: 750, colour: `rgb(255 255 255 / ${faded})`, room });
      write(c, track.artist, x, line(0.803), { size: box.h * 0.036, weight: 600, colour: css(mix(look.ink, WHITE, 0.4), 0.88 * faded), room });
      write(c, track.version, x, line(0.848), { size: box.h * 0.024, weight: 500, colour: `rgb(255 255 255 / ${0.6 * faded})`, room });
      show.endThere = follow(show.endThere, end?.k ?? 0, dt, 0.15);
      if (show.ending && show.endThere > 0.005) {
        c.globalAlpha = show.endThere;
        show.ending.draw(c, x, line(0.652), box.h * 0.022, now, calm, look.ink, gold);
      }
    }
    c.restore();

    const settling = !calm && !(camera.x.still() && camera.y.still(0.016 * failed) && camera.turn.still(-0.008 * failed));
    return !!play || settling || lamps.busy || motes.flying || numbers.visible || show.sweeps.length > 0 || show.low !== scene.drop || show.endThere > 0.005 || show.flash > 0.005 || missing > 0;
  };
}
