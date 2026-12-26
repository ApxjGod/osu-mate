/* Starfield: a flight through space, faster the louder it is, with a push on every beat. */
import { css, mix } from "../../../lib/vis/palette";
import { type Draw, follow, layer, TAU, write } from "../scene";

interface Star {
  angle: number;
  /** from the middle, and how far away it still is: 1 to 0 */
  out: number;
  far: number;
  colour: number;
}

const born = (far = 1): Star => ({ angle: Math.random() * TAU, out: 0.06 + Math.random() * 1.3, far, colour: Math.floor(Math.random() * 3) });

export function stars(): Draw {
  let all: Star[] = [];
  let speed = 0;
  let turned = 0;
  return (scene) => {
    const { c, box, W, H, dt, look, sound, hit, kiai, playing, prefs, picture, track } = scene;
    picture.background(scene, Math.max(prefs.dim, 0.8));
    const wanted = Math.round(Math.max(80, Math.min(520, (W * H) / 3600)));
    if (all.length !== wanted) all = Array.from({ length: wanted }, () => born(0.05 + Math.random() * 0.95));
    const goal = playing ? 0.05 + 0.2 * sound.bass + 0.14 * sound.middle + 0.06 * sound.treble + 0.9 * hit + 0.3 * kiai : 0;
    speed = follow(speed, goal, dt, goal > speed ? 0.05 : 0.35);
    turned += dt * speed * 0.12;

    const [x, y] = [box.x + box.w / 2, box.y + box.h * 0.48];
    const reach = Math.hypot(W, H) / 2;
    // a cloud of light where it goes to
    const cloud = layer(scene, `cloud ${[...look.a, ...look.b].map((v) => Math.round(v / 24)).join()}`, (own) => {
      for (const [colour, dx, dy, size] of [[look.a, -0.1, -0.05, 0.75], [look.b, 0.12, 0.06, 0.6]] as const) {
        const [px, py] = [x + dx * W, y + dy * H];
        const mist = own.createRadialGradient(px, py, 0, px, py, reach * size);
        mist.addColorStop(0, css(colour, 0.55));
        mist.addColorStop(0.4, css(colour, 0.16));
        mist.addColorStop(1, css(colour, 0));
        own.fillStyle = mist;
        own.fillRect(0, 0, W, H);
      }
    });
    c.save();
    c.globalCompositeOperation = "lighter";
    c.globalAlpha = Math.min(1, 0.25 + 0.5 * sound.bass + 0.3 * kiai);
    c.drawImage(cloud, 0, 0, W, H);
    c.globalAlpha = 1;

    // few strokes for many stars: three colours, and three distances
    const lines = Array.from({ length: 9 }, () => new Path2D());
    const middle = 0.07 * reach;
    for (const star of all) {
      const before = Math.min(1, star.far + speed * dt * 0.7 + 0.004 + speed * 0.03);
      star.far -= speed * dt * 0.7;
      const place = (far: number): number => middle * star.out + (star.out * reach * 0.09) / Math.max(far, 0.01);
      if (star.far <= 0.02 || place(star.far) > reach * 1.1) {
        Object.assign(star, born());
        continue;
      }
      const angle = star.angle + turned;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const [to, from] = [place(star.far), place(before)];
      const line = lines[star.colour * 3 + (star.far > 0.6 ? 0 : star.far > 0.25 ? 1 : 2)];
      line.moveTo(x + cos * from, y + sin * from);
      line.lineTo(x + cos * to + 0.1, y + sin * to);
    }
    c.lineCap = "round";
    lines.forEach((line, i) => {
      const near = i % 3;
      const colour = [look.a, look.b, look.ink][Math.floor(i / 3)];
      c.strokeStyle = css(mix(colour, [255, 255, 255], 0.15 * near), [0.35, 0.7, 1][near]);
      c.lineWidth = Math.max(0.7, box.h * [0.0014, 0.0026, 0.0045][near]);
      c.stroke(line);
    });
    c.restore();

    if (prefs.title) {
      const size = box.h * 0.085 * (1 + 0.03 * hit);
      c.save();
      c.shadowColor = css(look.a, 0.4 + 0.4 * hit);
      c.shadowBlur = size * 0.5;
      write(c, track.title, x, y, { size, weight: 750, align: "center", middle: true, room: box.w * 0.86 });
      c.restore();
      write(c, track.artist, x, y + box.h * 0.08, { size: box.h * 0.028, weight: 500, colour: "rgb(255 255 255 / .68)", align: "center", middle: true, room: box.w * 0.8 });
    }
    return speed > 0.002;
  };
}
