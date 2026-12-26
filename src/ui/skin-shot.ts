/* skin-shot.ts: pictures of skins from the web in osu!taiko, osu!catch and osu!mania, for their cards. The sites
 * only have pictures of osu!, so these are drawn here, on the playfield, out of the skin's own pieces. */
import { api } from "../lib/api";
import { scrollSpeed, scrollsUp } from "../lib/scroll";
import { loadPieces, loadSkinList, NO_SKINS } from "../lib/skin/skins";
import { CATCH, demoChart, MANIA } from "./demo-chart";
import { openField } from "./fields";

/** what's drawn, and the part of it that's kept: a mania stage is slim, and notes should be large enough to see */
const WHOLE = { w: 960, h: 540 };
const PARTS: Record<number, { x: number; y: number; w: number }> = { 1: { x: 0, y: 50, w: 640 }, [CATCH]: { x: 160, y: 180, w: 640 }, [MANIA]: { x: 160, y: 180, w: 640 } };
const SAVED = { w: 480, h: 270 };
const AT_ONCE = 3;
const MOST = 400;

/** null: there's none to be had */
const shots = new Map<string, string | null>();
let queue: { key: string; slug: string; mode: number; done: (url: string | null) => void }[] = [];
let running = 0;

const keyOf = (slug: string, mode: number): string => `${mode}|${slug}`;
/** undefined: nobody has asked for it yet */
export const shotOf = (slug: string, mode: number): string | null | undefined => shots.get(keyOf(slug, mode));

async function shoot(slug: string, mode: number): Promise<string | null> {
  const pieces = await api.skinPieces(slug, mode, null, true);
  if (!pieces.files.some(([name]) => /\.(png|jpe?g)$/i.test(name))) return null;
  const list = await loadSkinList().catch(() => NO_SKINS);
  const skin = await loadPieces({ slug, name: slug, creator: "" }, pieces, `${mode}:card`, list);
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:fixed;left:-9999px;top:0;width:${WHOLE.w}px;height:${WHOLE.h}px;pointer-events:none`;
  document.body.append(canvas);
  try {
    const field = await openField(canvas, demoChart(mode, [0, mode === MANIA ? Math.max(340, scrollSpeed().ms / 2) : 420, 4], 20_000, pieces.keys || 4), skin, list);
    field.draw(8 * 420 + 60, 1);
    const small = Object.assign(document.createElement("canvas"), { width: SAVED.w, height: SAVED.h });
    const ctx = small.getContext("2d")!;
    ctx.fillStyle = "#14141a";
    ctx.fillRect(0, 0, SAVED.w, SAVED.h);
    const { x, y, w } = PARTS[mode];
    const scale = canvas.width / WHOLE.w;
    const top = mode === MANIA && scrollsUp() ? 0 : y;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, x * scale, top * scale, w * scale, ((w * 9) / 16) * scale, 0, 0, SAVED.w, SAVED.h);
    return small.toDataURL("image/webp", 0.86);
  } finally {
    canvas.remove();
  }
}

function next(): void {
  while (running < AT_ONCE && queue.length) {
    const { key, slug, mode, done } = queue.shift()!;
    running++;
    shoot(slug, mode)
      .then(
        (url) => {
          if (shots.size >= MOST) shots.delete(shots.keys().next().value!);
          shots.set(key, url);
          done(url);
        },
        // may work the next time it's asked for
        (error) => {
          console.warn("[skin] picture", slug, error);
          done(null);
        },
      )
      .finally(() => {
        running--;
        next();
      });
  }
}

export function askShot(slug: string, mode: number, done: (url: string | null) => void): void {
  const key = keyOf(slug, mode);
  if (queue.some((asked) => asked.key === key)) return;
  queue.push({ key, slug, mode, done });
  next();
}
/** Those that haven't begun aren't wanted any more. */
export function forgetShots(): void {
  queue = [];
}
