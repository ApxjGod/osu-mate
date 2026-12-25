/* vanish.ts: things that are gone for good. A line of light passes down over them; what it has
 * touched breaks up into sparks. They keep their place, so nothing around them moves. */
import { still } from "./motion";

const PASS = 900;
const LIFE = 760;

export async function vanish(host: HTMLElement, items: HTMLElement[]): Promise<void> {
  const after: KeyframeAnimationOptions = { duration: 260, easing: "ease-in", fill: "forwards" };
  const over = (animations: Animation[]) => Promise.allSettled(animations.map((a) => a.finished));
  if (still()) return void (await over(items.map((el) => el.animate({ opacity: 0 }, after))));

  const box = host.getBoundingClientRect();
  const canvas = document.createElement("canvas");
  const scale = devicePixelRatio;
  canvas.className = "vanish";
  canvas.width = box.width * scale;
  canvas.height = box.height * scale;
  host.append(canvas);
  const paint = canvas.getContext("2d")!;
  paint.scale(scale, scale);
  paint.fillStyle = paint.shadowColor = getComputedStyle(host).getPropertyValue("--accent-ink");

  const touched = (y: number) => Math.max(0, Math.min(1, (y - box.top) / box.height)) * PASS;
  const sparks: { x: number; y: number; at: number; turn: number; size: number }[] = [];
  const fades = items.map((el) => {
    const { top, height } = el.getBoundingClientRect();
    const at = touched(top + height / 2);
    for (let i = 0; i < 26; i++) sparks.push({ x: Math.random() * box.width, y: top - box.top + Math.random() * height, at: at + Math.random() * 90, turn: Math.random() * 6.3, size: 1 + Math.random() * 2.2 });
    // its own transform holds it in place
    return el.animate([{}, { opacity: 0, filter: "blur(8px)", scale: "1.04 .7" }], { ...after, delay: at });
  });
  const start = performance.now();
  const drawing = new Promise<void>((done) => {
    const frame = (now: number) => {
      const time = now - start;
      paint.clearRect(0, 0, box.width, box.height);
      if (time < PASS) {
        paint.globalAlpha = Math.sin((time / PASS) * Math.PI);
        paint.shadowBlur = 22;
        paint.fillRect(0, (time / PASS) * box.height, box.width, 2);
        paint.shadowBlur = 0;
      }
      for (const s of sparks) {
        const age = (time - s.at) / LIFE;
        if (age <= 0 || age >= 1) continue;
        const far = 46 * (1 - (1 - age) ** 3);
        paint.globalAlpha = (1 - age) ** 1.5;
        paint.fillRect(s.x + Math.cos(s.turn) * far, s.y + Math.sin(s.turn) * far * 0.6 - far * 0.5, s.size, s.size);
      }
      if (time < PASS + LIFE && canvas.isConnected) requestAnimationFrame(frame);
      else done();
    };
    requestAnimationFrame(frame);
  });
  await Promise.all([drawing, over(fades)]);
  canvas.remove();
}
