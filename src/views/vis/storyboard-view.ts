/* storyboard-view.ts: draws a storyboard with WebGL, the background and the video below it. Its pictures are
 * fetched a few seconds before they're needed, and those not seen for long go again when there are many. */
import type { Pose, Sprite, Storyboard } from "../../lib/vis/storyboard";

/** A storyboard is 480 high, and its own 640 are in the middle. */
const HEIGHT = 480;
const WIDTH = 640;
/** a larger canvas gets a storyboard of this many pixels made larger */
const PIXELS = 1920 * 1080;
/** ms of the song */
const SOON = 3000;
const AT_ONCE = 6;
/** bytes of pictures to keep, and ms for which none goes */
const ROOM = 768 * 2 ** 20;
const RECENT = 5000;

/** a corner: place, place in the picture, colour */
const PARTS = [
  ["place", 2],
  ["at", 2],
  ["tint", 4],
] as const;
const CORNER = 8;
const QUADS = 4096;

const VERTEX = `
attribute vec2 place, at; attribute vec4 tint; uniform vec2 size; varying vec2 where; varying vec4 colour;
void main() { where = at; colour = tint; vec2 p = place / size * 2.0 - 1.0; gl_Position = vec4(p.x, -p.y, 0.0, 1.0); }`;
const FRAGMENT = `
precision mediump float; uniform sampler2D picture; varying vec2 where; varying vec4 colour;
void main() { gl_FragColor = texture2D(picture, where) * colour; }`;

interface Picture {
  state: "wanted" | "coming" | "here" | "missing";
  texture: WebGLTexture | null;
  width: number;
  height: number;
  /** when it was last needed */
  used: number;
}

function sizeOf(source: TexImageSource): [width: number, height: number] {
  if (source instanceof HTMLImageElement) return [source.naturalWidth, source.naturalHeight];
  if (source instanceof HTMLVideoElement) return [source.videoWidth, source.videoHeight];
  const { width = 0, height = 0 } = source as { width?: number; height?: number };
  return [width, height];
}

/** Draws pictures with as few calls as it can: they're collected until the texture or the way of blending is
 * another one. */
class Brush {
  private readonly corners = new Float32Array(QUADS * 4 * CORNER);
  private quads = 0;
  private texture: WebGLTexture | null = null;
  private adding = false;
  private readonly size: WebGLUniformLocation | null;

  constructor(readonly gl: WebGLRenderingContext) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "no program");
    gl.useProgram(program);
    this.size = gl.getUniformLocation(program, "size");

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, this.corners.byteLength, gl.DYNAMIC_DRAW);
    let offset = 0;
    for (const [name, count] of PARTS) {
      const place = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(place);
      gl.vertexAttribPointer(place, count, gl.FLOAT, false, CORNER * 4, offset * 4);
      offset += count;
    }
    // two triangles for each four corners
    const order = Uint16Array.from({ length: QUADS * 6 }, (_, i) => Math.floor(i / 6) * 4 + [0, 1, 2, 2, 1, 3][i % 6]);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.STATIC_DRAW);
    gl.enable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  begin(width: number, height: number): void {
    const { gl } = this;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(this.size, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.blend(false);
  }

  private blend(adding: boolean): void {
    this.adding = adding;
    this.gl.blendFunc(this.gl.ONE, adding ? this.gl.ONE : this.gl.ONE_MINUS_SRC_ALPHA);
  }

  /** `place`: where its corners are, left to right and top to bottom. */
  quad(texture: WebGLTexture, adding: boolean, place: readonly (readonly [number, number])[], { mirrored = false, upsideDown = false, red = 1, green = 1, blue = 1, alpha = 1 }: Partial<Pose> = {}): void {
    if (texture !== this.texture || adding !== this.adding || this.quads === QUADS) this.flush();
    if (texture !== this.texture) this.gl.bindTexture(this.gl.TEXTURE_2D, (this.texture = texture));
    if (adding !== this.adding) this.blend(adding);
    place.forEach(([x, y], corner) => {
      const across = (corner % 2 === 1) !== mirrored;
      const down = corner > 1 !== upsideDown;
      this.corners.set([x, y, +across, +down, red * alpha, green * alpha, blue * alpha, alpha], (this.quads * 4 + corner) * CORNER);
    });
    this.quads++;
  }

  flush(): void {
    if (!this.quads) return;
    const { gl } = this;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.corners.subarray(0, this.quads * 4 * CORNER));
    gl.drawElements(gl.TRIANGLES, this.quads * 6, gl.UNSIGNED_SHORT, 0);
    this.quads = 0;
  }

  /** A texture with that in it, or null if it may not be read. */
  load(source: TexImageSource, into: WebGLTexture | null = null): WebGLTexture | null {
    const { gl } = this;
    this.flush();
    const texture = into ?? gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, (this.texture = texture));
    if (!into) {
      for (const which of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, which, gl.LINEAR);
      for (const which of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, which, gl.CLAMP_TO_EDGE);
    }
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      return texture;
    } catch {
      this.drop(texture);
      return null;
    }
  }

  drop(texture: WebGLTexture | null): void {
    if (this.texture === texture) this.texture = null;
    this.gl.deleteTexture(texture);
  }

  /** Only what's between two places across gets drawn from here on. */
  only(from: number, width: number, height: number): void {
    this.flush();
    this.gl.enable(this.gl.SCISSOR_TEST);
    this.gl.scissor(Math.round(from), 0, Math.round(width), height);
  }
}

export class StoryboardView {
  readonly canvas = document.createElement("canvas");
  private brush: Brush | null = null;
  private readonly sprites: Sprite[];
  private readonly pictures = new Map<string, Picture>();
  /** the ones to fetch, the most urgent last */
  private line: string[] = [];
  private coming = 0;
  private bytes = 0;
  private looked = { at: -Infinity, ms: -Infinity };
  private background: { source: TexImageSource; texture: WebGLTexture | null } | null = null;
  private video: WebGLTexture | null = null;

  constructor(
    private readonly board: Storyboard,
    /** where a picture is, by its name; null if the set doesn't have it */
    private readonly find: (name: string) => string | null,
    /** something new is there to be drawn */
    private readonly arrived: () => void,
  ) {
    // nobody fails here
    this.sprites = board.sprites.filter(({ layer }) => layer !== "fail");
    const gl = this.canvas.getContext("webgl", { alpha: false, antialias: false });
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.brush = null;
    });
    try {
      if (gl) this.brush = new Brush(gl);
    } catch (error) {
      console.warn("[storyboard]", error);
    }
  }

  get works(): boolean {
    return !!this.brush;
  }

  /** The storyboard at a moment for a canvas of that size, or null if it can't be drawn. */
  draw(ms: number, width: number, height: number, background: TexImageSource | null, video: HTMLVideoElement | null): HTMLCanvasElement | null {
    const { brush, canvas } = this;
    if (!brush) return null;
    const share = Math.min(1, Math.sqrt(PIXELS / (width * height)));
    const [W, H] = [width, height].map((size) => Math.max(1, Math.round(size * share)));
    if (canvas.width !== W || canvas.height !== H) Object.assign(canvas, { width: W, height: H });
    brush.begin(W, H);
    this.below(brush, background, video);

    const scale = H / HEIGHT;
    const left = (W - WIDTH * scale) / 2;
    if (!this.board.widescreen) brush.only(left, WIDTH * scale, H);
    const now = performance.now();
    for (const sprite of this.sprites) {
      const pose = sprite.at(ms);
      const picture = pose && this.need(pose.picture, now, true);
      if (picture?.texture) brush.quad(picture.texture, pose!.additive, this.corners(sprite, pose!, picture, left, scale), pose!);
    }
    brush.flush();
    this.lookAhead(ms, now);
    this.fetchNext();
    this.makeRoom(now);
    return canvas;
  }

  private corners({ anchor }: Sprite, pose: Pose, picture: Picture, left: number, scale: number): [number, number][] {
    const [cos, sin] = [Math.cos(pose.turn) * scale, Math.sin(pose.turn) * scale];
    const across = [0, 1].map((side) => (side - anchor[0]) * picture.width * pose.width);
    const down = [0, 1].map((side) => (side - anchor[1]) * picture.height * pose.height);
    return down.flatMap((y) => across.map((x): [number, number] => [left + pose.x * scale + x * cos - y * sin, pose.y * scale + x * sin + y * cos]));
  }

  private below(brush: Brush, background: TexImageSource | null, video: HTMLVideoElement | null): void {
    if (background && !this.board.replacesBackground) {
      if (this.background?.source !== background) {
        if (this.background) brush.drop(this.background.texture);
        this.background = { source: background, texture: brush.load(background) };
      }
      this.fill(brush, this.background.texture, background);
    }
    if (video?.videoWidth) {
      this.video = brush.load(video, this.video);
      this.fill(brush, this.video, video);
    }
  }

  /** All over the canvas; what doesn't fit is cut off. */
  private fill(brush: Brush, texture: WebGLTexture | null, source: TexImageSource): void {
    const [width, height] = sizeOf(source);
    if (!texture || !width || !height) return;
    const { width: W, height: H } = this.canvas;
    const scale = Math.max(W / width, H / height);
    const [x, y] = [(W - width * scale) / 2, (H - height * scale) / 2];
    brush.quad(texture, false, [[x, y], [W - x, y], [x, H - y], [W - x, H - y]]);
  }

  private need(name: string, at: number, now: boolean): Picture {
    let picture = this.pictures.get(name);
    if (!picture) this.pictures.set(name, (picture = { state: "wanted", texture: null, width: 0, height: 0, used: at }));
    if (picture.state === "wanted" && (now ? this.line.at(-1) !== name : !this.line.includes(name))) {
      this.line = this.line.filter((other) => other !== name);
      this.line.splice(now ? this.line.length : 0, 0, name);
    }
    picture.used = at;
    return picture;
  }

  /** Four times a second, and when the song jumped. */
  private lookAhead(ms: number, now: number): void {
    if (now - this.looked.at < 250 && Math.abs(ms - this.looked.ms) < 1000) return;
    this.looked = { at: now, ms };
    for (const sprite of this.sprites) if (sprite.start <= ms + SOON && sprite.end >= ms) for (const name of sprite.pictures) this.need(name, now, false);
  }

  private fetchNext(): void {
    while (this.coming < AT_ONCE && this.line.length) {
      const name = this.line.pop()!;
      const picture = this.pictures.get(name);
      if (picture?.state === "wanted") void this.fetch(name, picture);
    }
  }

  private async fetch(name: string, picture: Picture): Promise<void> {
    const src = this.find(name);
    picture.state = "missing";
    if (!src) return;
    picture.state = "coming";
    this.coming++;
    try {
      const image = Object.assign(new Image(), { crossOrigin: "anonymous", src });
      await image.decode();
      if (!this.brush) return;
      const texture = this.brush.load(image);
      const [width, height] = sizeOf(image);
      Object.assign(picture, { state: texture ? "here" : "missing", texture, width, height });
      this.bytes += texture ? width * height * 4 : 0;
      this.arrived();
    } catch {
      picture.state = "missing";
    } finally {
      this.coming--;
      this.fetchNext();
    }
  }

  private makeRoom(now: number): void {
    if (this.bytes <= ROOM) return;
    const unused = [...this.pictures].filter(([, { state, used }]) => state === "here" && now - used > RECENT).sort(([, a], [, b]) => a.used - b.used);
    for (const [name, { texture, width, height }] of unused) {
      if (this.bytes < ROOM * 0.8) return;
      this.brush?.drop(texture);
      this.bytes -= width * height * 4;
      this.pictures.delete(name);
    }
  }

  close(): void {
    this.line = [];
    this.pictures.clear();
    const gl = this.brush?.gl;
    this.brush = null;
    // takes everything that was loaded with it
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
