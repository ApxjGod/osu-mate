/* Ring: the cover turns like a record in the middle, the sound goes around it. */
import { css, mix } from "../../../lib/vis/palette";
import { glowCircle } from "../../../ui/glow";
import { Motes } from "../motes";
import { type Draw, light, TAU, write } from "../scene";

/** seconds a record takes to turn once */
const TURN = 40;

/** A closed line through points around a middle, without corners. */
function around(count: number, radius: (i: number) => number, x: number, y: number, turned: number): Path2D {
  const at = (i: number): [number, number] => {
    const angle = turned + (i / count) * TAU;
    const r = radius(((i % count) + count) % count);
    return [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
  };
  const middle = ([ax, ay]: [number, number], [bx, by]: [number, number]): [number, number] => [(ax + bx) / 2, (ay + by) / 2];
  const path = new Path2D();
  path.moveTo(...middle(at(-1), at(0)));
  for (let i = 0; i < count; i++) path.quadraticCurveTo(...at(i), ...middle(at(i), at(i + 1)));
  path.closePath();
  return path;
}

export function ring(): Draw {
  let waves: { age: number; strong: boolean }[] = [];
  const sparks = new Motes({ drag: 0.9, tail: 0.05 });
  return (scene) => {
    const { c, box, dt, look, sound, hit, kiai, playing, prefs, picture, track, clock } = scene;
    picture.background(scene);
    const [x, y] = [box.x + box.w / 2, box.y + box.h * (prefs.title ? 0.45 : 0.5)];
    const radius = box.h * 0.185 * (1 + 0.06 * hit + 0.05 * sound.bass);

    const begins = scene.beat ? scene.newBeat : sound.drum === "kick";
    if (begins && playing && prefs.pulse > 0) waves.push({ age: 0, strong: !scene.beat?.inBar });
    waves = waves.filter((wave) => (wave.age += dt) < 1.1);
    for (const { age, strong } of waves) {
      const left = 1 - age / 1.1;
      c.strokeStyle = css(look.ink, left ** 2 * (strong ? 0.5 : 0.22) * Math.min(1, prefs.pulse * 1.4));
      c.lineWidth = box.h * 0.006 * left + 0.5;
      c.beginPath();
      c.arc(x, y, radius + box.h * 0.42 * (1 - left ** 2), 0, TAU);
      c.stroke();
    }

    // three soft shapes, each with the sound in another place
    const points = 72;
    const row = sound.bars(points / 2);
    c.save();
    c.globalCompositeOperation = "lighter";
    [look.b, look.a, look.ink].forEach((colour, i) => {
      const reach = box.h * [0.2, 0.15, 0.09][i];
      const shape = around(points, (at) => radius * 1.03 + row[Math.min(at, points - 1 - at)] * reach, x, y, clock * [0.14, -0.1, 0.07][i] + i * 2.1);
      c.fillStyle = css(colour, [0.22, 0.28, 0.2][i]);
      c.fill(shape);
      c.strokeStyle = css(colour, 0.6);
      c.lineWidth = Math.max(1, box.h * 0.0018);
      c.stroke(shape);
    });
    c.restore();

    const count = Math.max(48, Math.min(180, prefs.bars * 2));
    const bars = sound.bars(count / 2);
    const from = radius * 1.07;
    c.lineCap = "round";
    c.lineWidth = Math.max(1, ((TAU * radius) / count) * 0.5);
    for (let shade = 0; shade < 6; shade++) {
      c.strokeStyle = css(mix(look.ink, look.b, shade / 5));
      c.beginPath();
      for (let i = Math.floor((shade * bars.length) / 6); i < Math.floor(((shade + 1) * bars.length) / 6); i++) {
        const far = from + box.h * (0.004 + 0.17 * bars[i]);
        for (const side of [-1, 1]) {
          const angle = -Math.PI / 2 + (side * (i + 0.5) * TAU) / count;
          c.moveTo(x + Math.cos(angle) * from, y + Math.sin(angle) * from);
          c.lineTo(x + Math.cos(angle) * far, y + Math.sin(angle) * far);
        }
      }
      c.stroke();
    }

    glowCircle(c, x, y, radius * 2, box.h * 0.07, light(look.a), 0.35 + 0.4 * sound.bass);
    c.save();
    c.beginPath();
    c.arc(x, y, radius, 0, TAU);
    c.clip();
    c.translate(x, y);
    // a storyboard or a video isn't printed on a record
    if (!picture.moves) c.rotate((clock / TURN) * TAU);
    picture.paint(scene, { x: -radius, y: -radius, w: radius * 2, h: radius * 2 });
    c.restore();
    c.strokeStyle = css(look.ink, 0.7);
    c.lineWidth = Math.max(1, box.h * 0.004);
    c.beginPath();
    c.arc(x, y, radius, 0, TAU);
    c.stroke();

    if (kiai > 0.02 && playing) {
      sparks.release(kiai * (30 + 130 * sound.bass) * dt, () => {
        const angle = Math.random() * TAU;
        const speed = box.h * (0.2 + Math.random() * 0.45);
        return {
          x: x + Math.cos(angle) * radius * 1.1,
          y: y + Math.sin(angle) * radius * 1.1,
          dx: Math.cos(angle) * speed,
          dy: Math.sin(angle) * speed,
          size: box.h * (0.001 + Math.random() * 0.002),
          lives: 0.7 + Math.random() * 0.8,
          second: Math.random() < 0.5,
        };
      });
    }
    sparks.draw(c, dt, [look.a, look.ink]);

    if (prefs.title) {
      write(c, track.title, x, box.y + box.h * 0.9, { size: box.h * 0.05, weight: 750, align: "center", room: box.w * 0.86 });
      write(c, `${track.artist}  ·  ${track.version}`, x, box.y + box.h * 0.945, { size: box.h * 0.022, weight: 500, colour: "rgb(255 255 255 / .62)", align: "center", room: box.w * 0.8 });
    }
    return waves.length > 0 || sparks.flying;
  };
}
