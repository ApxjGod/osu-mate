/* Spectrum: bars across the floor and what they look like in it, the song above them. */
import { css, mix } from "../../../lib/vis/palette";
import { glowOf } from "../../../ui/glow";
import { type Draw, gradient, type Scene, write } from "../scene";

/** The cover with the song's name beside it, small ones too. */
export function nowPlaying(scene: Scene, x: number, y: number, height: number, room: number): void {
  const { c, picture, track, prefs, hit, sound } = scene;
  const grown = height * (1 + 0.04 * hit);
  picture.card(scene, { x, y: y - grown / 2, w: grown, h: grown }, grown * 0.12, 0.3 + 0.4 * sound.bass);
  if (!prefs.title) return;
  const left = x + height * 1.22;
  const width = room - height * 1.22;
  write(c, track.artist, left, y - height * 0.24, { size: height * 0.115, weight: 600, colour: css(scene.look.ink, 0.85), room: width });
  write(c, track.title, left, y + height * 0.08, { size: height * 0.27, weight: 750, colour: "rgb(255 255 255 / .97)", room: width });
  write(c, track.version, left, y + height * 0.31, { size: height * 0.1, weight: 500, colour: "rgb(255 255 255 / .6)", room: width });
}

export function spectrum(): Draw {
  /** little lights that stay on top for a moment and then drop */
  let tops: { height: number; speed: number }[] = [];
  return (scene) => {
    const { c, box, dt, look, sound, prefs, kiai, picture } = scene;
    picture.background(scene);
    const count = prefs.bars;
    const heights = sound.bars(count, prefs.mirror);
    if (tops.length !== count) tops = Array.from({ length: count }, () => ({ height: 0, speed: 0 }));

    const floor = box.y + box.h * 0.84;
    const tallest = box.h * 0.4;
    const each = (box.w * 0.94) / count;
    const width = Math.max(1, each * 0.66);
    const left = (i: number): number => box.x + box.w * 0.03 + i * each + (each - width) / 2;
    const bars = new Path2D();
    const mirror = new Path2D();
    const lights = new Path2D();
    const round = Math.min(width / 2, box.h * 0.012);
    const thin = Math.max(1.5, box.h * 0.004);
    heights.forEach((height, i) => {
      const top = tops[i];
      top.speed = height >= top.height ? 0 : top.speed + dt * 2.2;
      top.height = Math.max(height, top.height - top.speed * dt);
      const tall = Math.max(width, height * tallest);
      bars.roundRect(left(i), floor - tall, width, tall, round);
      mirror.roundRect(left(i), floor + box.h * 0.01, width, tall * 0.45, round);
      if (top.height > 0.02) lights.roundRect(left(i), floor - Math.max(width, top.height * tallest) - thin * 4, width, thin, thin / 2);
    });

    const shine = 0.12 + 0.3 * sound.bass + 0.45 * kiai;
    glowOf(c, box.x + box.w * 0.03, floor - tallest, box.w * 0.94, tallest, box.h * 0.04, css(look.a, shine), (small) => small.fill(bars));
    c.fillStyle = gradient(c, [0, floor - tallest, 0, floor], [[0, css(look.ink)], [0.3, css(look.a)], [1, css(look.b)]]);
    c.fill(bars);
    c.fillStyle = gradient(c, [0, floor, 0, floor + tallest * 0.4], [[0, css(look.b, 0.3)], [1, css(look.b, 0)]]);
    c.fill(mirror);
    c.fillStyle = css(mix(look.ink, [255, 255, 255], 0.5), 0.9);
    c.fill(lights);
    // a line of light where they stand
    c.fillStyle = gradient(c, [box.x, 0, box.x + box.w, 0], [[0, css(look.a, 0)], [0.5, css(look.ink, 0.7)], [1, css(look.a, 0)]]);
    c.fillRect(box.x, floor + box.h * 0.004, box.w, Math.max(1, box.h * 0.002));
    const size = Math.min(box.h * 0.26, box.w * 0.2);
    nowPlaying(scene, box.x + box.w * 0.05, box.y + box.h * 0.22, size, box.w * 0.88);
    return tops.some(({ height }) => height > 0.01);
  };
}
