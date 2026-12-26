/* Wave: a landscape of the last seconds. The sound rises in front and wanders off to the horizon. */
import { css, mix } from "../../../lib/vis/palette";
import { type Draw, gradient, write } from "../scene";

const ROWS = 34;
const POINTS = 90;
/** seconds between two rows */
const EVERY = 0.055;

export function wave(): Draw {
  /** the newest first */
  let rows: Float32Array[] = [];
  let since = 0;
  return (scene) => {
    const { c, box, W, H, dt, look, sound, prefs, hit, kiai, playing, track, picture } = scene;
    picture.background(scene, Math.min(0.92, prefs.dim + 0.12));
    const current = Float32Array.from(sound.bars(POINTS, prefs.mirror), (height, i) => {
      // flat at both ends, and a little of the wave itself in it
      const edge = Math.sin((Math.PI * i) / (POINTS - 1)) ** 0.8;
      return edge * (height + 0.12 * (sound.wave[i * 8] ?? 0));
    });
    since = playing || sound.moving ? since + dt : since;
    if (!rows.length) rows = Array.from({ length: ROWS }, () => new Float32Array(POINTS));
    for (; since > EVERY; since -= EVERY) rows = [current, ...rows.slice(0, ROWS - 1)];
    const between = since / EVERY;

    const horizon = box.y + box.h * 0.3;
    const front = box.y + box.h * 0.8;
    c.save();
    c.lineJoin = "round";
    for (let at = rows.length; at >= 0; at--) {
      const row = at ? rows[at - 1] : current;
      // from 1 in front to 0 far away
      const near = (1 - Math.max(0, at - 1 + between) / ROWS) ** 1.7;
      const y = horizon + (front - horizon) * near;
      const width = W * (0.55 + 0.6 * near);
      const tall = box.h * 0.34 * (0.25 + 0.75 * near) * (1 + 0.15 * hit * near);
      const left = (W - width) / 2;
      const line = new Path2D();
      row.forEach((height, i) => {
        const [px, py] = [left + (i / (POINTS - 1)) * width, y - height * tall];
        if (!i) line.moveTo(px, py);
        else {
          const before = left + ((i - 0.5) / (POINTS - 1)) * width;
          line.quadraticCurveTo(before, y - row[i - 1] * tall, px, py);
        }
      });
      // what's in front hides what's behind it
      const ground = new Path2D(line);
      ground.lineTo(left + width, y + box.h * 0.06);
      ground.lineTo(left, y + box.h * 0.06);
      c.fillStyle = gradient(c, [0, y - tall, 0, y + box.h * 0.06], [[0, `rgb(5 5 9 / ${0.55 + 0.35 * near})`], [0.8, `rgb(5 5 9 / ${0.4 + 0.3 * near})`], [1, "rgb(5 5 9 / 0)"]]);
      c.fill(ground);
      c.strokeStyle = css(at ? mix(look.b, look.a, near) : mix(look.a, look.ink, 0.6 + 0.4 * kiai), 0.12 + 0.88 * near ** 1.4);
      c.lineWidth = Math.max(0.6, box.h * (at ? 0.0028 : 0.0045) * (0.35 + 0.65 * near));
      c.stroke(line);
    }
    c.restore();

    if (prefs.title) {
      const x = box.x + box.w * 0.05;
      c.fillStyle = gradient(c, [0, H, 0, H * 0.72], [[0, "rgb(0 0 0 / .55)"], [1, "rgb(0 0 0 / 0)"]]);
      c.fillRect(0, H * 0.72, W, H * 0.28);
      write(c, track.title, x, box.y + box.h * 0.905, { size: box.h * 0.07, weight: 750, room: box.w * 0.88 });
      write(c, `${track.artist}  ·  ${track.version}`, x, box.y + box.h * 0.955, { size: box.h * 0.025, weight: 500, colour: "rgb(255 255 255 / .65)", room: box.w * 0.88 });
    }
    return rows.some((row) => row.some((height) => Math.abs(height) > 0.01));
  };
}
