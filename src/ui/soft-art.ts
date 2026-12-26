/* soft-art.ts: pictures blurred here, once, instead of by the stylesheet in every frame. WebKitGTK (Linux) does the
 * latter so slowly that the whole app stutters. A very blurred picture needs few pixels: it's shrunk, blurred, and
 * the browser makes it large again. */

export const softArtByHand = /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);

/** Whether a canvas can do it by itself. */
export const canvasFilters = typeof CanvasRenderingContext2D !== "undefined" && "filter" in CanvasRenderingContext2D.prototype;

export interface Tint {
  saturate: number;
  brightness: number;
}

/** Each pixel becomes the average of those around it, along lines: `count` lines `across` apart, of `length` pixels
 * `along` apart. A sum moves along, so it takes as long for far neighbours as for near ones. */
function average(pixels: Uint8ClampedArray, count: number, across: number, length: number, along: number, reach: number): void {
  const line = new Float32Array(length);
  const at = (i: number): number => line[Math.min(length - 1, Math.max(0, i))];
  for (let start = 0; start < count * 3; start++) {
    // red, green and blue of a line, one after the other
    const from = Math.floor(start / 3) * across * 4 + (start % 3);
    for (let i = 0; i < length; i++) line[i] = pixels[from + i * along * 4];
    let sum = 0;
    for (let i = -reach; i <= reach; i++) sum += at(i);
    for (let i = 0; i < length; i++) {
      pixels[from + i * along * 4] = sum / (2 * reach + 1);
      sum += at(i + reach + 1) - at(i - reach);
    }
  }
}

/** The stylesheet's saturate() and brightness(), with its numbers for how bright each colour looks. */
function tint(pixels: Uint8ClampedArray, { saturate, brightness }: Tint): void {
  for (let i = 0; i < pixels.length; i += 4) {
    const grey = 0.213 * pixels[i] + 0.715 * pixels[i + 1] + 0.072 * pixels[i + 2];
    for (let c = i; c < i + 3; c++) pixels[c] = (grey + (pixels[c] - grey) * saturate) * brightness;
    pixels[i + 3] = 255;
  }
}

/** Blurs and tints what's on a canvas. False if the browser doesn't let it be read. */
export function soften(paper: CanvasRenderingContext2D, width: number, height: number, radius: number, look: Tint): boolean {
  let picture: ImageData;
  try {
    picture = paper.getImageData(0, 0, width, height);
  } catch {
    return false;
  }
  const reach = Math.max(0, Math.round(radius));
  // three times is as good as a real blur
  for (let time = 0; time < 3 && reach; time++) {
    average(picture.data, height, width, width, 1, reach);
    average(picture.data, width, 1, height, width, reach);
  }
  tint(picture.data, look);
  paper.putImageData(picture, 0, 0);
  return true;
}

/** as soft as 70 px on a window of ordinary size */
const SMALL = { width: 48, height: 27, radius: 2 };

/** A picture that fills a window, as soft as it gets. Null if it can't be had. */
export async function softArt(url: string, look: Tint): Promise<HTMLCanvasElement | null> {
  const picture = new Image();
  picture.crossOrigin = "anonymous";
  picture.src = url;
  if (!(await picture.decode().then(() => true, () => false))) return null;
  const { width, height, radius } = SMALL;
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  const paper = canvas.getContext("2d", { willReadFrequently: true });
  if (!paper) return null;
  const scale = Math.max(width / picture.naturalWidth, height / picture.naturalHeight);
  const [w, h] = [picture.naturalWidth * scale, picture.naturalHeight * scale];
  paper.drawImage(picture, (width - w) / 2, (height - h) / 2, w, h);
  return soften(paper, width, height, radius, look) ? canvas : null;
}
