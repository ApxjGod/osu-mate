/* Aurora: curtains of light that sway over the cover and flare up with the sound. */
import { css, mix, type Rgb } from "../../../lib/vis/palette";
import { Motes } from "../motes";
import { type Draw, follow, gradient, write } from "../scene";

const RIBS = 96;

interface Curtain {
  /** how high its hem hangs and how far its light goes up, of the box */
  hem: number;
  tall: number;
  speed: number;
  colour: (a: Rgb, b: Rgb, ink: Rgb) => Rgb;
  /** the part of the sound it dances to */
  from: number;
  to: number;
}
const CURTAINS: Curtain[] = [
  { hem: 0.52, tall: 0.5, speed: 0.11, colour: (_, b) => b, from: 0.45, to: 1 },
  { hem: 0.62, tall: 0.55, speed: -0.08, colour: (a, b) => mix(a, b, 0.4), from: 0.2, to: 0.65 },
  { hem: 0.72, tall: 0.62, speed: 0.06, colour: (a) => a, from: 0, to: 0.35 },
];

export function aurora(): Draw {
  const dust = new Motes({ drag: 0.15 });
  /** each rib's light, calmer than the sound itself */
  const lit = CURTAINS.map(() => new Float32Array(RIBS));
  let flare = 0;
  return (scene) => {
    const { c, box, W, H, dt, clock, look, sound, hit, kiai, playing, prefs, picture, track } = scene;
    picture.background(scene, Math.max(prefs.dim, 0.6));
    flare = follow(flare, hit, dt, hit > flare ? 0.03 : 0.3);
    const row = sound.bars(RIBS);
    c.save();
    c.globalCompositeOperation = "lighter";
    CURTAINS.forEach((curtain, which) => {
      const colour = curtain.colour(look.a, look.b, look.ink);
      const width = (W * 1.1) / RIBS;
      for (let i = 0; i < RIBS; i++) {
        const along = i / (RIBS - 1);
        // out from the middle, so both ends stay calm
        const place = curtain.from + (curtain.to - curtain.from) * Math.abs(along * 2 - 1);
        const goal = row[Math.min(RIBS - 1, Math.floor(place * RIBS))];
        lit[which][i] = follow(lit[which][i], goal, dt, goal > lit[which][i] ? 0.06 : 0.4);
        const time = clock * curtain.speed;
        const fold = Math.sin(along * 7 + time * 6 + which * 2) * 0.5 + Math.sin(along * 17 - time * 9) * 0.22 + Math.sin(along * 3 + time * 4) * 0.5;
        const x = -W * 0.05 + along * W * 1.1 + fold * W * 0.025;
        const hem = box.y + box.h * (curtain.hem + fold * 0.05);
        const strength = lit[which][i];
        const tall = box.h * curtain.tall * (0.35 + 0.85 * strength + 0.12 * flare);
        const alpha = (0.03 + 0.2 * strength + 0.05 * flare + 0.05 * kiai) * (0.75 + 0.25 * Math.sin(along * 41 + time * 20));
        c.fillStyle = gradient(c, [0, hem - tall, 0, hem + box.h * 0.05], [[0, css(colour, 0)], [0.55, css(colour, alpha * 0.45)], [0.93, css(mix(colour, look.ink, 0.5), alpha)], [1, css(colour, 0)]]);
        c.fillRect(x - width * 1.3, hem - tall, width * 2.6, tall + box.h * 0.05);
      }
    });
    c.restore();

    if (playing) {
      dust.release((4 + 30 * kiai + 14 * sound.treble) * dt, () => ({
        x: Math.random() * W,
        y: box.y + box.h * (0.5 + Math.random() * 0.5),
        dx: 0,
        dy: -box.h * (0.02 + Math.random() * 0.06),
        size: box.h * (0.0008 + Math.random() * 0.0018),
        lives: 3 + Math.random() * 4,
        sway: box.h * 0.02,
        second: Math.random() < 0.4,
      }));
    }
    dust.draw(c, dt, [look.ink, look.b], 0.8);

    if (prefs.title) {
      c.fillStyle = gradient(c, [0, H, 0, H * 0.6], [[0, "rgb(0 0 0 / .6)"], [1, "rgb(0 0 0 / 0)"]]);
      c.fillRect(0, H * 0.6, W, H * 0.4);
      const x = box.x + box.w / 2;
      write(c, track.title, x, box.y + box.h * 0.87, { size: box.h * 0.075, weight: 700, align: "center", room: box.w * 0.88 });
      write(c, track.artist, x, box.y + box.h * 0.925, { size: box.h * 0.028, weight: 500, colour: css(look.ink, 0.75), align: "center", room: box.w * 0.8 });
    }
    return dust.flying || lit.some((ribs) => ribs.some((v) => v > 0.01));
  };
}
