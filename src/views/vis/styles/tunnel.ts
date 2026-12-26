/* Tunnel: frames of light come out of the cover and fly past; each keeps the sound it began with. */
import { css, mix } from "../../../lib/vis/palette";
import { type Draw, follow, write } from "../scene";

/** how many frames there are between the cover and the eye */
const DEEP = 22;
const SIDE = 14;

interface Frame {
  /** 1 far away, 0 at the eye */
  far: number;
  heights: Float32Array;
  /** began on a beat; on the first of a bar it's 1 */
  strong: number;
}

export function tunnel(): Draw {
  let frames: Frame[] = [];
  let speed = 0;
  let strong = 0;
  return (scene) => {
    const { c, box, W, H, dt, clock, look, sound, hit, kiai, playing, prefs, picture, track, beat, newBeat } = scene;
    picture.background(scene, Math.max(prefs.dim, 0.75));
    speed = follow(speed, playing ? 0.2 + 0.18 * sound.bass + 0.3 * hit + 0.12 * kiai : 0, dt, 0.12);
    if (beat ? newBeat : sound.drum === "kick") strong = beat?.inBar ? 0.55 : 1;
    for (const frame of frames) frame.far -= dt * speed;
    frames = frames.filter(({ far }) => far > 0.03);
    const last = frames.at(-1)?.far ?? 0;
    if (last < 1 - 1 / DEEP && speed > 0.01) {
      frames.push({ far: 1, heights: sound.bars(SIDE), strong });
      strong = 0;
    }

    // it bends a little to the sides
    const middle = [box.x + box.w / 2 + Math.sin(clock * 0.31) * W * 0.05, box.y + box.h * 0.47 + Math.cos(clock * 0.23) * H * 0.04];
    const small = box.h * 0.13;
    const shape = W / H;
    c.save();
    c.globalCompositeOperation = "lighter";
    c.lineCap = "round";
    for (const { far, heights, strong: loud } of frames) {
      const size = small * (0.55 / far + 0.45);
      const near = 1 - far;
      const bend = far ** 2;
      const [x, y] = [middle[0] * bend + (W / 2) * (1 - bend), middle[1] * bend + (H / 2) * (1 - bend)];
      const [across, down] = [size * (1 + (shape - 1) * near), size];
      const alpha = Math.min(1, near * 3) * Math.min(1, far * 7) * (0.3 + 0.7 * loud);
      if (alpha < 0.01) continue;
      const colour = loud > 0.9 ? look.ink : mix(look.b, look.a, near);
      c.strokeStyle = css(colour, alpha);
      c.lineWidth = Math.max(0.7, size * 0.007 * (1 + loud));
      c.beginPath();
      c.roundRect(x - across, y - down, across * 2, down * 2, size * 0.2);
      c.stroke();
      // the sound stands on its four sides, pointing inwards
      const bars = new Path2D();
      heights.forEach((height, i) => {
        const place = (i + 0.7) / SIDE;
        const long = height * size * 0.42;
        for (const side of [-1, 1]) {
          const [px, py] = [x + side * place * across * 0.86, y + side * place * down * 0.86];
          bars.moveTo(px, y - down);
          bars.lineTo(px, y - down + long);
          bars.moveTo(px, y + down);
          bars.lineTo(px, y + down - long);
          bars.moveTo(x - across, py);
          bars.lineTo(x - across + long, py);
          bars.moveTo(x + across, py);
          bars.lineTo(x + across - long, py);
        }
      });
      c.strokeStyle = css(colour, alpha * 0.7);
      c.lineWidth = Math.max(0.7, size * 0.022);
      c.stroke(bars);
    }
    c.restore();

    const cover = small * 1.75 * (1 + 0.08 * hit);
    picture.card(scene, { x: middle[0] - cover / 2, y: middle[1] - cover / 2, w: cover, h: cover }, cover * 0.1, 0.5 + 0.5 * sound.bass);
    if (prefs.title) {
      const x = box.x + box.w / 2;
      c.save();
      c.shadowColor = "rgb(0 0 0 / .8)";
      c.shadowBlur = box.h * 0.02;
      write(c, track.title, x, box.y + box.h * 0.89, { size: box.h * 0.055, weight: 750, align: "center", room: box.w * 0.8 });
      write(c, track.artist, x, box.y + box.h * 0.935, { size: box.h * 0.025, weight: 500, colour: "rgb(255 255 255 / .75)", align: "center", room: box.w * 0.8 });
      c.restore();
    }
    return speed > 0.004;
  };
}
