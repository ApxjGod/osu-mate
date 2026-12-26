/* playfield.ts: the osu! playfield. It knows what is where at any time of the song, going by osu!lazer's
 * timing (MIT, ppy Pty Ltd); the skin draws it. It's played by autoplay or by a replay. */
import type { Mod } from "../../lib/mods";
import type { OsuReplay } from "../../lib/osu-replay";
import { GREAT, MISS, type Result } from "../../lib/replay";
import { firstAfter, firstFrom } from "../../lib/sorted";
import type { ChartData } from "../../lib/types";
import { breakPeriods, Combo, comboScale, drawCircleLight, FlashlightSize } from "../flashlight";
import { clamp, ease, share, tween } from "../tween";
import { type Canvas, type Colour, fromBytes, layer, type Place, times, WHITE } from "../paint";
import { fitCanvas } from "../playfield";
import { Bodies } from "./body";
import { CIRCLE, Cursor, FIELD, MISS_WINDOW, OsuChart, type Point, type Slider, SLIDER, SPINNER, type Stop } from "./chart";
import type { CircleLook, OsuSkin, Scene, TrailPart } from "./skin";

/** how much of the canvas the field takes */
const FILLS = 0.8;
/** how bright things are until they can be hit, and how long it takes them to get there, ms */
const DIM = 195 / 255;
const BRIGHTENS = 100;

/** how long things take to go, ms */
const CIRCLE_GOES = 800;
const MISSED_GOES = 100;
const APPROACH_GOES = 50;
const SLIDER_GOES = 240;
const BODY_GOES = 40;
const SPINNER_GOES = 240;
const RESULT_GOES = 1100;
/** a tick comes and goes this fast; an arrow at most takes twice as long */
const TICK = 150;
const ARROW = 300;

/** the dots between objects: how far apart, and for how long, ms */
const DOTS = 32;
const DOT_COMES = 800;
const DOT_FADES = 400;
/** objects have to come faster than this for the dots to do so as well, ms */
const FASTEST = 450;

/** what a spinner's speed is measured over, ms */
const SPEED_OVER = 595;
/** how long the other player's cursor leaves a line, ms */
const GHOST_LINE = 180;

/** The Hidden mod: parts of the time something is there before it's due, to come and to go. */
const HIDDEN = { comes: 0.4, goes: 0.3 };
/** The Flashlight mod: its size, how soft its edge is, how long it follows the cursor, ms, and how dark it
 * is while a slider is held. */
const FLASHLIGHT = { size: 125, breakScale: 2.5, comboScale, speed: 1.875 / 1000 };
const LIGHT = { soft: 1.4, follows: 120, onSlider: 0.8 };

const FRAME = 1000 / 60;

/** ms since something happened, if it did */
const since = (t: number, at: number): number | undefined => (t >= at ? t - at : undefined);
const latest = (times: readonly number[]): number => times.reduce((last, time) => Math.max(last, time), -Infinity);

/** An object with what the mods and its slider do to it right now. */
interface Seen {
  id: number;
  start: number;
  /** when it begins to show */
  appears: number;
  colour: Colour;
  white: Colour;
  /** what Hidden leaves of it */
  hidden: number;
}

interface Approach {
  place: Place;
  colour: Colour;
}

interface Shown {
  time: number;
  id: number;
  result: Result;
}

export class OsuPlayfield {
  readonly chart: OsuChart;
  private readonly bodies = new Bodies();
  private replay: OsuReplay | null = null;
  private results: Shown[] = [];
  private resultTimes = new Float64Array(0);
  private stops = new Map<number, readonly Stop[]>();
  private ghost: { cursor: Cursor; colour: string } | null = null;
  private hidden = false;
  /** Hidden leaves the first object its approach circle */
  private readonly first: number;
  private light: FlashlightSize | null = null;
  private perfect?: Combo;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    readonly data: ChartData,
    private skin: OsuSkin,
  ) {
    this.chart = new OsuChart(data);
    this.first = this.chart.kind.findIndex((kind) => kind !== SPINNER);
    this.setPlay(null);
  }

  // ── what to show ─────────────────────────────────────────────────────────

  /** Shows a replay, or autoplay. */
  setPlay(replay: OsuReplay | null): void {
    const { chart } = this;
    this.replay = replay;
    this.stops.clear();
    chart.playedBy(replay && new Cursor(replay.frames, replay.rate));
    this.results = replay
      ? replay.judgements.map(({ time, obj: id, result }) => ({ time, id, result }))
      : Array.from(chart.kind, (kind, id) => ({ time: (kind === SPINNER ? chart.end : chart.time)[id], id, result: GREAT })).sort((a, b) => a.time - b.time);
    this.resultTimes = Float64Array.from(this.results, ({ time }) => time);
  }

  /** Another player's cursor besides (time, x, y, buttons, again and again), or none. */
  setGhost(frames: ArrayLike<number> | null, colour = "#ffb454"): void {
    this.ghost = frames && frames.length >= 8 ? { cursor: new Cursor(frames), colour } : null;
  }

  setSkin(skin: OsuSkin): void {
    this.skin = skin;
    this.bodies.clear();
  }

  setMods(mods: readonly Mod[]): void {
    this.hidden = mods.includes("HD");
    if (!mods.includes("FL")) this.light = null;
    else this.light ??= new FlashlightSize(FLASHLIGHT, this.combo(), breakPeriods(this.data, this.combo()));
  }

  /** The combo of someone who misses nothing. */
  combo(): Combo {
    const { chart } = this;
    this.perfect ??= Combo.perfect(
      Array.from(chart.kind, (kind, i) => {
        if (kind === SPINNER) return chart.end[i];
        return kind === SLIDER ? [chart.time[i], ...chart.slider(i).stops().map(({ time }) => time)] : chart.time[i];
      }).flat(),
    );
    return this.perfect;
  }

  /** What has to be followed on a slider and how that went; autoplay gets all of it. */
  private stopsOf(i: number): readonly Stop[] {
    let stops = this.stops.get(i);
    if (!stops) {
      stops = this.replay?.stops(i) ?? this.chart.slider(i).stops().map((stop) => ({ ...stop, judgedAt: stop.time, hit: true }));
      this.stops.set(i, stops);
    }
    return stops;
  }

  /** When an object was hit, or missed; Infinity if it wasn't. */
  private outcome(i: number): { hit: number; missed: number } {
    if (!this.replay) return { hit: this.chart.time[i], missed: Infinity };
    const { result, at } = this.replay.hits[i];
    return { hit: result === null || result === MISS ? Infinity : at, missed: result === MISS ? at : Infinity };
  }

  private colour(i: number): Colour {
    const { colours, colour } = this.chart;
    const own = colours.length ? colours : this.skin.colours;
    const at = ((colour[i] % own.length) + own.length) % own.length;
    return colours.length ? fromBytes(colours[at]) : this.skin.colours[at];
  }

  // ── drawing ──────────────────────────────────────────────────────────────

  draw(t: number, _rate?: number): void {
    const sheet = fitCanvas(this.canvas);
    if (!sheet) return;
    const { ctx, w, h, ratio } = sheet;
    const scale = Math.min((w * FILLS) / FIELD.width, (h * FILLS) / FIELD.height);
    const [left, top] = [(w - FIELD.width * scale) / 2, (h - FIELD.height * scale) / 2];
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    this.objects({ ctx, t }, ratio * scale);
    this.playedResults({ ctx, t });
    if (this.approaches.length) this.drawApproaches({ ctx, t });
    if (this.ghost) this.drawGhost(ctx, t);
    this.drawCursor({ ctx, t });
    ctx.restore();
    if (!this.light) return;
    const [x, y] = this.lightAt(t);
    const onSlider = this.someSliderAt(t) ? LIGHT.onSlider : 0;
    drawCircleLight(ctx, this.canvas.width, this.canvas.height, ratio * (left + x * scale), ratio * (top + y * scale), this.light.at(t) * ratio * scale, LIGHT.soft, onSlider);
  }

  private objects(scene: Scene, pixels: number): void {
    const { chart } = this;
    const { t } = scene;
    const from = firstFrom(chart.time, t - chart.longest - CIRCLE_GOES - MISSED_GOES);
    const to = firstAfter(chart.time, t + chart.preempt);
    for (let i = from; i < to; i++) if (chart.kind[i] === SPINNER) this.spinner(scene, i);
    for (let i = Math.max(1, from); i < to; i++) if (!chart.newCombo[i] && chart.kind[i] !== SPINNER && chart.kind[i - 1] !== SPINNER) this.dots(scene, i - 1, i);
    // the next one to hit is on top of those after it
    for (let i = to - 1; i >= from; i--) {
      if (chart.kind[i] === SPINNER) continue;
      const seen = this.seen(i, t);
      if (chart.kind[i] === CIRCLE) this.circle(scene, seen, [chart.x[i], chart.y[i]], "circle", 1);
      else this.slider(scene, seen, pixels);
    }
  }

  private seen(id: number, t: number): Seen {
    const { time, preempt } = this.chart;
    const [start, appears] = [time[id], time[id] - preempt];
    const bright = tween(t - start + MISS_WINDOW, DIM, 1, BRIGHTENS);
    const hidden = this.hidden ? 1 - share(t - appears - preempt * HIDDEN.comes, preempt * HIDDEN.goes) : 1;
    return { id, start, appears, colour: times(this.colour(id), bright), white: times(WHITE, bright), hidden };
  }

  // ── circles ──────────────────────────────────────────────────────────────

  /** The approach circles, which go on top of everything else. */
  private readonly approaches: Approach[] = [];

  private circle(scene: Scene, seen: Seen, [x, y]: Point, part: CircleLook["part"], alpha: number): void {
    const { chart, hidden } = this;
    const { t } = scene;
    const { id, start, appears, colour, white } = seen;
    const { hit, missed } = this.outcome(id);
    if (t < appears || t >= hit + CIRCLE_GOES || t >= missed + MISSED_GOES) return;
    const comes = hidden ? chart.preempt * HIDDEN.comes : chart.fadeIn;
    const there = share(t - appears, comes) * seen.hidden * (1 - share(t - missed, MISSED_GOES)) * alpha;
    layer(scene.ctx, { x, y, scale: chart.scale, alpha: there }, () => this.skin.circle(scene, { id, part, colour, white, number: chart.number[id] || undefined, hit: since(t, hit) }));

    const over = Math.min(start, hit, missed);
    if (t >= over + APPROACH_GOES || (hidden && id !== this.first)) return;
    const seenApproach = 0.9 * share(t - appears, Math.min(comes * 2, chart.preempt)) * (1 - share(t - over, APPROACH_GOES)) * alpha;
    this.approaches.push({ place: { x, y, scale: chart.scale * tween(t - appears, 4, 1, chart.preempt), alpha: seenApproach }, colour: this.colour(id) });
  }

  private drawApproaches(scene: Scene): void {
    for (const { place, colour } of this.approaches.splice(0).reverse()) layer(scene.ctx, place, () => this.skin.approach(scene, colour));
  }

  private playedResults(scene: Scene): void {
    const { x, y, scale } = this.chart;
    const { t } = scene;
    for (let k = firstFrom(this.resultTimes, t - RESULT_GOES); k < this.results.length && this.results[k].time <= t; k++) {
      const { time, id, result } = this.results[k];
      layer(scene.ctx, { x: x[id], y: y[id], scale }, () => this.skin.result(scene, { result, since: t - time, seed: time + id }));
    }
  }

  // ── sliders ──────────────────────────────────────────────────────────────

  private slider(scene: Scene, seen: Seen, pixels: number): void {
    const slider = this.chart.slider(seen.id);
    const { t } = scene;
    if (t < seen.appears || t > slider.end + SLIDER_GOES) return;
    const there = 1 - share(t - slider.end, SLIDER_GOES);
    // its line grows from the start, and shrinks behind the ball on its last way
    const over = slider.over(t);
    const part = slider.part(over);
    let [from, to] = [0, share(t - seen.appears, this.chart.preempt / 3)];
    if (slider.lap(over) === slider.laps - 1) {
      if (slider.laps % 2) from = part;
      else to = part;
    }
    if (from > to) [from, to] = [to, from];
    const ends = [slider.path.at(from), slider.path.at(to)] as const;

    this.body(scene, seen, slider, [from, to], there, pixels);
    this.end(scene, seen, slider, ends[1], there);
    for (const stop of this.stopsOf(seen.id)) if (stop.kind === "tick") this.tick(scene, seen, slider, stop, there);
    for (const [k, stop] of this.stopsOf(seen.id).filter(({ kind }) => kind === "turn").entries()) this.turn(scene, seen, slider, stop, k, ends[k % 2 ? 0 : 1], there);
    this.circle(scene, seen, slider.path.at(0), "head", there);
    if (t >= seen.start - 1) this.ball(scene, seen, slider, there);
  }

  private body(scene: Scene, { id, start, appears }: Seen, { path, end }: Slider, [from, to]: Point, there: number, pixels: number): void {
    const { chart } = this;
    const { t, ctx } = scene;
    let alpha = share(t - appears, chart.fadeIn) * (1 - share(t - end, BODY_GOES)) * there;
    // with Hidden it goes for as long as it's there
    const shown = start - chart.preempt + chart.fadeIn;
    if (this.hidden) alpha *= tween(t - shown, 1, 0, Math.max(1, end - shown), ease.out);
    if (to <= from) return;
    const { radius, bands } = this.skin.body(this.colour(id));
    layer(ctx, { alpha }, () => this.bodies.draw(scene, id, `${from.toFixed(4)}-${to.toFixed(4)}`, () => path.cut(from, to), radius * chart.scale, bands, pixels));
  }

  /** The circle some skins have at the end. */
  private end(scene: Scene, { id, colour, white, appears, hidden }: Seen, { end, laps, lapTime, path }: Slider, grown: Point, there: number): void {
    const { chart, skin } = this;
    const { t } = scene;
    // on a slider that goes back it comes two ways before
    const alpha = laps > 1 ? Number(t >= end - lapTime * 2) : share(t - appears - chart.preempt / 3, chart.fadeIn);
    const stops = this.stopsOf(id);
    const isHit = stops[stops.length - 1].hit;
    const [x, y] = laps % 2 ? grown : path.at(0);
    layer(scene.ctx, { x, y, scale: chart.scale, alpha: alpha * there * hidden }, () => skin.circle(scene, { id, part: "end", colour, white, hit: isHit ? since(t, end) : undefined }));
  }

  private tick(scene: Scene, { start, id }: Seen, { path, laps, lapTime }: Slider, { time, part, judgedAt, hit }: Stop, there: number): void {
    const { t } = scene;
    const lap = clamp(Math.floor((time - start) / lapTime), 0, laps - 1);
    const ahead = (time - start - lap * lapTime) / 2 + (lap ? 200 : this.chart.preempt * 0.66);
    const age = t - time + ahead;
    const gone = since(t, judgedAt);
    if (age < 0 || (gone ?? 0) >= TICK) return;
    let alpha = share(age, TICK) * tween(gone ?? 0, 1, 0, TICK, ease.outQuint);
    let scale = tween(age, 0.5, 1, TICK * 4, ease.outElasticHalf);
    if (hit) scale *= tween(gone ?? 0, 1, 1.5, TICK, ease.out);
    // with Hidden it's gone when it's due
    const goes = Math.max(1, Math.min(ahead - TICK, 1000));
    if (this.hidden) alpha *= 1 - share(t - time + goes, goes);
    const [x, y] = path.at(part);
    layer(scene.ctx, { x, y, scale: this.chart.scale * scale, alpha: alpha * there }, () => this.skin.tick(scene, { colour: this.colour(id), missed: gone !== undefined && !hit }));
  }

  /** Where the ball turns around: an arrow, on a circle in some skins. */
  private turn(scene: Scene, seen: Seen, { path, lapTime }: Slider, { time, judgedAt, hit }: Stop, k: number, [x, y]: Point, there: number): void {
    const { chart, skin } = this;
    const { t } = scene;
    const { id, white } = seen;
    // the first one is there with the slider, others two ways before
    const appears = k ? time - lapTime * 2 : seen.appears;
    const leaves = Math.min(ARROW, lapTime);
    const gone = since(t, judgedAt);
    if (t < appears || (gone ?? 0) >= leaves) return;
    const age = t - appears - (k ? 0 : chart.preempt / 3);
    const left = tween(gone ?? 0, 1, 0, leaves, ease.out) * there;
    const isHit = hit && gone !== undefined;
    const place = { x, y, scale: chart.scale };
    const circle = (k ? Number(age >= 0) : share(age, chart.fadeIn)) * left * seen.hidden;
    layer(scene.ctx, { ...place, alpha: circle }, () => skin.circle(scene, { id, part: "end", colour: seen.colour, white }));
    if (this.hidden && isHit) return;
    const [nextX, nextY] = path.after(k % 2 ? 4 : path.length - 4);
    layer(scene.ctx, { ...place, turn: Math.atan2(nextY - y, nextX - x), alpha: share(age, k ? Math.min(lapTime, 150) : 150) * left }, () =>
      skin.arrow(scene, { colour: this.colour(id), white, beating: t - appears, hit: isHit ? gone : undefined, leaves }),
    );
  }

  private ball(scene: Scene, { id, start }: Seen, slider: Slider, there: number): void {
    const { t } = scene;
    const { end, path, lapTime } = slider;
    const over = slider.over(t);
    const [x, y] = slider.ball(over);
    // followed or not, by turns; what came before the start shows from there on
    const changes = this.replay ? this.replay.followed(id).filter((at) => at < end && at <= t).map((at) => Math.max(at, start)) : [start].filter((at) => at <= t);
    const isFollowed = changes.length % 2 === 1;
    const followed = changes[changes.length - (isFollowed ? 1 : 2)];
    const left = isFollowed ? undefined : changes[changes.length - 1];
    const past = this.stopsOf(id).filter(({ kind, judgedAt }) => kind !== "end" && judgedAt <= t);
    const tick = latest(past.filter(({ hit }) => hit).map(({ judgedAt }) => judgedAt));
    const broken = latest(past.filter(({ hit }) => !hit).map(({ judgedAt }) => judgedAt));
    const ago = (at: number | undefined): number | undefined => (at === undefined || at === -Infinity ? undefined : t - at);
    layer(scene.ctx, { x, y, scale: this.chart.scale, alpha: there }, () =>
      this.skin.ball(scene, {
        colour: this.colour(id),
        direction: direction(slider, over),
        speed: lapTime > 0 ? path.length / lapTime : 0,
        begun: t - start,
        ended: t - end,
        followed: ago(followed),
        left: ago(left),
        tick: ago(tick),
        broken: broken >= (left ?? followed ?? -Infinity) ? ago(broken) : undefined,
      }),
    );
  }

  // ── spinners and what's between objects ──────────────────────────────────

  private spinner(scene: Scene, i: number): void {
    const { chart, hidden, replay } = this;
    const { t } = scene;
    const { preempt } = chart;
    const [start, end] = [chart.time[i], chart.end[i]];
    if (t < start - preempt || t > end + SPINNER_GOES) return;
    const { disc, counted } = chart.spun(i, t);
    const over = Math.min(SPEED_OVER, Math.max(1, t - start));
    // a replay has fewer moments than the game had, so only its result says whether it was cleared
    const clearedAt = !replay || replay.hits[i].result === GREAT ? chart.whenCleared(i) : Infinity;
    const alpha = Math.min(1 - share(t - end, SPINNER_GOES), hidden ? 1 - share(t - end, preempt * HIDDEN.goes) : 1);
    layer(scene.ctx, { x: FIELD.width / 2, y: FIELD.height / 2, alpha }, () =>
      this.skin.spinner(scene, {
        start,
        end,
        preempt,
        fadeIn: hidden ? preempt * HIDDEN.comes : chart.fadeIn,
        turn: disc,
        done: chart.cleared(i, t),
        cleared: t >= clearedAt,
        clearedAt,
        turning: t >= start && t <= end && (!replay || chart.cursor.buttons(t) > 0),
        speed: t > start ? ((counted - chart.spun(i, t - SPEED_OVER).counted) / 360 / over) * 60_000 : 0,
        hidden,
      }),
    );
  }

  /** The dots that lead from one object to the next. */
  private dots(scene: Scene, a: number, b: number): void {
    const { chart, skin } = this;
    const { t, ctx } = scene;
    const [from, to] = [chart.end[a], chart.time[b]];
    const comes = DOT_COMES * Math.min(1, chart.preempt / FASTEST);
    if (t < from - comes || t > to + DOT_FADES) return;
    const [x, y] = chart.leaves(a);
    const [wide, high] = [chart.x[b] - x, chart.y[b] - y];
    const far = Math.floor(Math.hypot(wide, high));
    const turn = Math.atan2(high, wide);
    for (let at = DOTS * 1.5; at < far - DOTS; at += DOTS) {
      const goes = from + (at / far) * (to - from);
      const age = t - goes + comes;
      if (age < 0) return;
      const moved = tween(age, 0, 1, DOT_FADES, ease.out);
      const part = at / far - 0.1 * (1 - moved);
      const place = { x: x + wide * part, y: y + high * part, turn, scale: chart.scale * (1.5 - 0.5 * moved), alpha: share(age, DOT_FADES) * (1 - share(t - goes, DOT_FADES)) };
      layer(ctx, place, () => skin.followPoint(scene, age));
    }
  }

  // ── cursors ──────────────────────────────────────────────────────────────

  private drawCursor(scene: Scene): void {
    const { cursor } = this.chart;
    const { t, ctx } = scene;
    if (!cursor.time.length) return;
    const { lasts, every } = this.skin.trailKind;
    const parts: TrailPart[] = [];
    const add = (at: number): void => {
      const [x, y] = cursor.at(at);
      const life = 1 - (t - at) / lasts;
      if (life > 0) parts.push({ x, y, life });
    };
    const [first, last, step] = every ? [cursor.way(t - lasts), cursor.way(t), every] : [t - lasts, t, FRAME];
    for (let k = Math.ceil(first / step); k * step <= last; k++) add(every ? cursor.whenCome(k * step) : k * step);
    layer(ctx, {}, () => this.skin.trail(scene, parts));
    const [x, y] = cursor.at(t);
    const { pressed, released } = cursor.since(t);
    layer(ctx, { x, y }, () => this.skin.cursor(scene, { pressed: since(t, pressed), released: since(t, released) }));
  }

  /** The other player: a ring with a line behind it, full while a button is down. */
  private drawGhost(ctx: Canvas, t: number): void {
    const { cursor, colour } = this.ghost!;
    const [x, y] = cursor.at(t);
    layer(ctx, {}, () => {
      ctx.strokeStyle = ctx.fillStyle = colour;
      ctx.lineCap = "round";
      const steps = 12;
      let last: Point = [x, y];
      for (let k = 1; k <= steps; k++) {
        const next = cursor.at(t - (GHOST_LINE * k) / steps);
        ctx.globalAlpha = 0.6 * (1 - k / (steps + 1));
        ctx.lineWidth = 6 * (1 - k / (steps + 1)) + 1;
        ctx.beginPath();
        ctx.moveTo(...last);
        ctx.lineTo(...next);
        ctx.stroke();
        last = next;
      }
      ctx.globalAlpha = 0.95;
      ctx.lineWidth = 3;
      const { pressed } = cursor.since(t);
      ctx.beginPath();
      ctx.arc(x, y, Number.isNaN(pressed) ? 10.5 : tween(t - pressed, 10.5, 8, 80, ease.out), 0, Math.PI * 2);
      ctx.stroke();
      if (!Number.isNaN(pressed)) ctx.fill();
    });
  }

  // ── flashlight ───────────────────────────────────────────────────────────

  private someSliderAt(t: number): boolean {
    const { chart } = this;
    for (let i = firstAfter(chart.time, t) - 1; i >= 0 && chart.time[i] >= t - chart.longest; i--) if (chart.kind[i] === SLIDER && t < chart.end[i]) return true;
    return false;
  }

  /** Where the light is: it follows the cursor, a bit nearer with every frame. */
  private lightAt(t: number): Point {
    const { cursor } = this.chart;
    const now = Math.floor(t / FRAME);
    const towards = ([x, y]: Point, at: number, ms: number): Point => {
      const [toX, toY] = cursor.at(at);
      const nearer = ease.out(ms / LIGHT.follows);
      return [x + (toX - x) * nearer, y + (toY - y) * nearer];
    };
    let place = cursor.at((now - 30) * FRAME);
    for (let k = now - 29; k <= now; k++) place = towards(place, k * FRAME, FRAME);
    return towards(place, t, t - now * FRAME);
  }
}

/** Which way a slider's ball goes. */
function direction(slider: Slider, over: number): number {
  const near = 0.1 / Math.max(1, slider.end - slider.start);
  let [from, to] = [slider.ball(Math.max(0, over - near)), slider.ball(Math.min(1, over + near))];
  // it just turned: go by the line
  if (from[0] === to[0] && from[1] === to[1]) {
    const at = slider.part(over) * slider.path.length;
    const ahead = slider.lap(over) % 2 ? -2 : 2;
    [from, to] = [slider.path.after(at - ahead), slider.path.after(at + ahead)];
  }
  return Math.atan2(to[1] - from[1], to[0] - from[0]);
}
