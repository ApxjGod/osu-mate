/* Hi-Fi: the front of an amplifier. Two needles for low and high, lamps, and lights for every band. */
import { t } from "../../../lib/i18n";
import { duration } from "../../../lib/format";
import { css, mix, type Rgb } from "../../../lib/vis/palette";
import { bandPos } from "../../../lib/vis/sound";
import { glowBox, glowOf } from "../../../ui/glow";
import { type Box, type Draw, gradient, light, type Scene, TAU, write } from "../scene";

const STEPS = 20;
const LOUD: Rgb = [255, 116, 98];
const PAPER: Rgb = [255, 226, 178];
/** how far a needle goes to each side */
const SWING = 0.8;

/** Swings like a real one: it has some weight. */
class Needle {
  private at = 0;
  private speed = 0;

  step(goal: number, dt: number): number {
    for (let left = dt; left > 0; left -= 0.005) {
      const step = Math.min(left, 0.005);
      this.speed += ((goal - this.at) * 260 - this.speed * 21) * step;
      this.at += this.speed * step;
    }
    if (this.at < 0) this.at = this.speed = 0;
    return Math.min(1.05, this.at);
  }
  get moves(): boolean {
    return Math.abs(this.speed) > 0.002 || this.at > 0.002;
  }
}

function meter({ c, look }: Scene, { x, y, w, h }: Box, value: number, label: string): void {
  const warm = mix(PAPER, look.a, 0.25);
  glowBox(c, x, y, w, h, h * 0.08, h * 0.16, light(warm), 0.22);
  c.save();
  c.beginPath();
  c.roundRect(x, y, w, h, h * 0.08);
  c.clip();
  c.fillStyle = gradient(c, [0, y, 0, y + h], [[0, css(mix(warm, [255, 255, 255], 0.25))], [1, css(mix(warm, [60, 34, 12], 0.35))]]);
  c.fillRect(x, y, w, h);
  const [px, py] = [x + w / 2, y + h * 1.12];
  const long = h * 0.88;
  const spot = (at: number, out: number): [number, number] => {
    const angle = -Math.PI / 2 + (at * 2 - 1) * SWING;
    return [px + Math.cos(angle) * out, py + Math.sin(angle) * out];
  };
  const ink = "rgb(32 22 14 / .85)";
  const red = "rgb(196 40 28 / .95)";
  c.lineCap = "round";
  for (const [from, to, colour] of [[0, 0.72, ink], [0.72, 1, red]] as const) {
    c.strokeStyle = colour;
    c.lineWidth = h * (colour === red ? 0.028 : 0.01);
    c.beginPath();
    c.arc(px, py, long * 0.88, -Math.PI / 2 + (from * 2 - 1) * SWING, -Math.PI / 2 + (to * 2 - 1) * SWING);
    c.stroke();
  }
  for (let i = 0; i <= 20; i++) {
    c.strokeStyle = i > 14 ? red : ink;
    c.lineWidth = h * (i % 5 ? 0.006 : 0.014);
    c.beginPath();
    c.moveTo(...spot(i / 20, long * 0.89));
    c.lineTo(...spot(i / 20, long * (i % 5 ? 0.93 : 0.97)));
    c.stroke();
  }
  write(c, label, px, y + h * 0.66, { size: h * 0.1, weight: 700, colour: ink, align: "center" });
  c.shadowColor = "rgb(0 0 0 / .4)";
  c.shadowBlur = h * 0.03;
  c.shadowOffsetX = h * 0.02;
  c.strokeStyle = "#16100b";
  c.lineWidth = h * 0.013;
  c.beginPath();
  c.moveTo(px, py);
  c.lineTo(...spot(0.02 + value * 0.96, long * 0.97));
  c.stroke();
  c.shadowColor = "transparent";
  // glass
  c.fillStyle = gradient(c, [x, y, x + w * 0.6, y + h], [[0, "rgb(255 255 255 / .28)"], [0.45, "rgb(255 255 255 / .05)"], [0.46, "rgb(255 255 255 / 0)"]]);
  c.fillRect(x, y, w, h);
  c.restore();
}

export function hifi(): Draw {
  const needles = [new Needle(), new Needle()];
  let held: { step: number; since: number }[] = [];
  return (scene) => {
    const { c, W, H, box, dt, look, sound, prefs, track, beat, kiai, pulse, playing, picture } = scene;
    const u = box.h / 100;
    c.fillStyle = gradient(c, [0, 0, 0, H], [[0, "#17171b"], [0.5, "#0c0c0f"], [1, "#060608"]]);
    c.fillRect(0, 0, W, H);
    if (prefs.background !== "black") {
      c.save();
      c.globalAlpha = 0.14;
      picture.paint(scene, { x: 0, y: 0, w: W, h: H }, { soft: true, zoom: 1.05 });
      c.restore();
    }

    const [left, right] = [box.x + box.w * 0.05, box.x + box.w * 0.95];
    const wide = Math.min(46 * u, (right - left) * 0.24);
    const tall = wide * 0.56;
    const top = box.y + 7 * u;
    const low = needles[0].step(Math.min(1, sound.bass * 1.15), dt);
    const high = needles[1].step(Math.min(1, (sound.middle + sound.treble) * 0.95), dt);
    meter(scene, { x: right - wide * 2 - 3 * u, y: top, w: wide, h: tall }, low, t("Bass"));
    meter(scene, { x: right - wide, y: top, w: wide, h: tall }, high, t("Treble"));

    const cover = tall * 0.86;
    picture.card(scene, { x: left, y: top, w: cover, h: cover }, u);
    const text = left + cover + 3 * u;
    const room = right - wide * 2 - 7 * u - text;
    if (prefs.title && room > 10 * u) {
      write(c, track.title, text, top + 6 * u, { size: 4.6 * u, weight: 700, colour: css(look.ink), room });
      write(c, track.artist, text, top + 10.5 * u, { size: 2.5 * u, weight: 500, colour: css(look.ink, 0.62), room });
    }
    write(c, duration(scene.time * 1000), text, top + cover, { size: 5 * u, weight: 600, colour: css(look.a) });
    let lamp = text + 17 * u;
    for (const [label, on] of [[beat ? `${Math.round(beat.bpm)} BPM` : t("Beat"), playing ? pulse : 0], [t("Kiai"), kiai]] as const) {
      if (on > 0.05) glowBox(c, lamp, top + cover - 1.6 * u, 1.4 * u, 1.4 * u, u, 1.6 * u, light(look.a), on);
      c.fillStyle = css(mix([58, 58, 64], look.a, on));
      c.beginPath();
      c.arc(lamp + 0.7 * u, top + cover - 0.9 * u, 0.7 * u, 0, TAU);
      c.fill();
      lamp += 3 * u + write(c, label, lamp + 2.4 * u, top + cover - 0.1 * u, { size: 2 * u, weight: 650, colour: `rgb(255 255 255 / ${0.4 + 0.5 * on})` }) + 2.4 * u;
    }

    const count = Math.max(16, Math.min(64, Math.round(prefs.bars * 0.6)));
    if (held.length !== count) held = Array.from({ length: count }, () => ({ step: 0, since: 0 }));
    const [from, to] = [box.y + 42 * u, box.y + 90 * u];
    const each = (right - left) / count;
    const row = (to - from) / STEPS;
    const parts = { off: new Path2D(), low: new Path2D(), middle: new Path2D(), high: new Path2D(), top: new Path2D() };
    sound.bars(count).forEach((height, i) => {
      const lit = Math.round(height * STEPS);
      const top = held[i];
      top.since += dt;
      if (lit >= top.step) Object.assign(top, { step: lit, since: 0 });
      else if (top.since > 0.5) top.step = Math.max(0, top.step - dt * 14);
      for (let step = 1; step <= STEPS; step++) {
        const part = step <= lit ? (step > STEPS * 0.85 ? "high" : step > STEPS * 0.6 ? "middle" : "low") : step === Math.floor(top.step) ? "top" : "off";
        parts[part].roundRect(left + (i + 0.1) * each, to - step * row + row * 0.15, each * 0.8, row * 0.7, row * 0.15);
      }
    });
    glowOf(c, left, from, right - left, to - from, 2.6 * u, css(look.a, 0.35 + 0.45 * kiai), (small) => {
      small.fill(parts.low);
      small.fill(parts.middle);
    });
    for (const [part, colour] of [["off", "rgb(255 255 255 / .05)"], ["low", css(look.b)], ["middle", css(look.a)], ["high", css(LOUD)], ["top", css(look.ink)]] as const) {
      c.fillStyle = colour;
      c.fill(parts[part]);
    }
    for (const hz of [50, 200, 1000, 4000, 12_000]) {
      const label = hz < 1000 ? `${hz}` : `${hz / 1000}k`;
      write(c, label, left + bandPos(hz) * (right - left), to + 4 * u, { size: 1.8 * u, weight: 550, colour: "rgb(255 255 255 / .4)", align: "center" });
    }
    return needles.some((needle) => needle.moves) || held.some(({ step }) => step > 0);
  };
}
