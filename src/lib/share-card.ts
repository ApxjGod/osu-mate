/* share-card.ts — a picture to post: a player's name, numbers and best plays (profile, year or
 * session), drawn on a canvas and saved where they pick. */
import { api, asApiError, thumbUrl } from "./api";
import { date } from "./format";
import { t } from "./i18n";
import { toast } from "../ui/controls";

export interface ShareCard {
  title: string;
  sub: string;
  stats: { label: string; value: string }[];
  listTitle: string;
  /** the plays: a cover (a library background), two lines and what's on the right */
  rows: { bg?: string; title: string; sub: string; end: string }[];
  /** the file's name */
  file: string;
}

const W = 1200;
const PAD = 64;

const load = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
    setTimeout(() => resolve(null), 6000);
  });

function fit(g: CanvasRenderingContext2D, text: string, max: number): string {
  if (g.measureText(text).width <= max) return text;
  let s = text;
  while (s && g.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

export async function drawCard(c: ShareCard): Promise<HTMLCanvasElement> {
  const family = getComputedStyle(document.body).fontFamily || "sans-serif";
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#8b7cff";
  const arts = await Promise.all(c.rows.map((r) => (r.bg ? load(thumbUrl(r.bg, 360)) : Promise.resolve(null))));
  const statRows = Math.ceil(c.stats.length / 4);
  const listAt = 210 + statRows * 118;
  const H = listAt + (c.rows.length ? 62 + c.rows.length * 92 : 0) + 74;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#0f0f13";
  g.fillRect(0, 0, W, H);
  const hero = arts.find((a) => a);
  if (hero) {
    const s = Math.max(W / hero.width, 420 / hero.height);
    g.globalAlpha = 0.35;
    g.filter = "blur(26px)";
    g.drawImage(hero, (W - hero.width * s) / 2, (420 - hero.height * s) / 2, hero.width * s, hero.height * s);
    g.filter = "none";
    g.globalAlpha = 1;
    const fade = g.createLinearGradient(0, 0, 0, 470);
    fade.addColorStop(0, "rgba(15,15,19,.2)");
    fade.addColorStop(0.9, "#0f0f13");
    g.fillStyle = fade;
    g.fillRect(0, 0, W, 480);
  }
  const put = (text: string, x: number, y: number, font: string, colour: string, max = W, align: CanvasTextAlign = "left") => {
    g.font = `${font} ${family}`;
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(fit(g, text, max), x, y);
  };
  put(c.title, PAD, 112, "750 58px", "#f5f5f8", W - PAD * 2);
  put(c.sub, PAD, 154, "500 24px", "rgba(255,255,255,.62)", W - PAD * 2);
  const colW = (W - PAD * 2 - 3 * 16) / 4;
  c.stats.forEach((s, i) => {
    const x = PAD + (i % 4) * (colW + 16);
    const y = 194 + Math.floor(i / 4) * 118;
    g.fillStyle = "rgba(255,255,255,.07)";
    g.beginPath();
    g.roundRect(x, y, colW, 102, 18);
    g.fill();
    put(s.label, x + 20, y + 36, "600 18px", "rgba(255,255,255,.55)", colW - 40);
    put(s.value, x + 20, y + 78, "700 34px", "#f5f5f8", colW - 40);
  });
  if (c.rows.length) {
    put(c.listTitle, PAD, listAt + 36, "700 26px", accent);
    c.rows.forEach((r, i) => {
      const y = listAt + 56 + i * 92;
      const art = arts[i];
      g.save();
      g.beginPath();
      g.roundRect(PAD, y, 128, 76, 12);
      g.clip();
      g.fillStyle = "#1d1c24";
      g.fillRect(PAD, y, 128, 76);
      if (art) {
        const s = Math.max(128 / art.width, 76 / art.height);
        g.drawImage(art, PAD + (128 - art.width * s) / 2, y + (76 - art.height * s) / 2, art.width * s, art.height * s);
      }
      g.restore();
      put(r.title, PAD + 150, y + 34, "650 25px", "#f5f5f8", W - PAD * 2 - 380);
      put(r.sub, PAD + 150, y + 63, "500 19px", "rgba(255,255,255,.55)", W - PAD * 2 - 380);
      put(r.end, W - PAD, y + 48, "700 28px", "#f5f5f8", 210, "right");
    });
  }
  put("osu!mate", PAD, H - 32, "700 20px", accent);
  put(date(Date.now()), W - PAD, H - 32, "500 18px", "rgba(255,255,255,.45)", 300, "right");
  return canvas;
}

/** Draws it and asks where it goes. */
export async function saveCard(c: ShareCard): Promise<void> {
  try {
    const canvas = await drawCard(c);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("no image");
    const saved = await api.saveFile("png", `${c.file}.png`, new Uint8Array(await blob.arrayBuffer()), t("Save the picture"), t("PNG image"));
    if (saved) toast(t("Saved {name}", { name: saved }), { kind: "success" });
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger" });
  }
}
