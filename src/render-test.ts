/* render-test.ts: shows how fast this computer draws (render-test.html, opened in the settings on Linux). Shapes
 * move over a canvas in each of the ways osu!mate draws, with see-through layers above and the song's sound read as
 * the visualizer does. It can try them all and write down what it found. In English: that's sent to the maker. */
import "./styles/render-test.css";
import { systemLines } from "./lib/report";

interface Setup {
  /** what draws */
  way: "2D" | "WebGL";
  /** how much of the window's width and height */
  size: 1 | 0.5;
  layers: number;
  /** the song as it is, or with its sound read for each picture */
  sound: "off" | "song" | "read";
}
const PLAIN: Setup = { way: "2D", size: 1, layers: 0, sound: "off" };
const CHOICES: { [Name in keyof Setup]: [value: Setup[Name], label: string][] } = {
  way: [["2D", "2D canvas"], ["WebGL", "WebGL"]],
  size: [[1, "Window"], [0.5, "Quarter"]],
  layers: [[0, "0"], [2, "2"], [4, "4"], [8, "8"]],
  sound: [["off", "Off"], ["song", "Song"], ["read", "Song + analyser"]],
};
const NAMES = { way: "Draws", size: "Size", layers: "Layers", sound: "Sound" };

/** The address of the song that was on, which the settings left here. */
const song = sessionStorage.getItem("osu-mate.renderTestSong");

document.body.innerHTML = `
  <main class="panel">
    <div class="rate"><b>…</b><span class="quiet">pictures a second</span></div>
    <canvas class="graph" width="268" height="40"></canvas>
    <span class="quiet note"></span>
    ${Object.entries(CHOICES).map(([name, all]) => `<div class="choice" data-name="${name}"><span class="quiet">${NAMES[name as keyof Setup]}</span>
      <div>${all.map(([value, label]) => `<button type="button" data-value="${value}">${label}</button>`).join("")}</div></div>`).join("")}
    <div class="row"><button type="button" data-do="back">Back to osu!mate</button><button class="main" type="button" data-do="all">Run all and copy report</button></div>
  </main>
  <dialog><p></p><textarea readonly spellcheck="false"></textarea><div class="row"><button type="button" data-do="close">Close</button><button class="main" type="button" data-do="copy">Copy again</button></div></dialog>`;
const find = <T extends Element>(selector: string): T => document.querySelector<T>(selector)!;
const [rate, note, graph, report] = [find<HTMLElement>(".rate b"), find<HTMLElement>(".note"), find<HTMLCanvasElement>(".graph"), find<HTMLDialogElement>("dialog")];

// ── what's drawn ──

const SHAPES = 60;
const [WIDE, HIGH] = [120, 24];
/** Where the shapes are; they go around at a quarter of a pixel each ms. */
function* shapes(time: number, { width, height }: HTMLCanvasElement): Generator<[x: number, y: number, hue: number]> {
  for (let i = 0; i < SHAPES; i++) yield [((time / 4 + i * 97) % (width + 2 * WIDE)) - WIDE, (i * 53) % height, (i * 37) % 360];
}

type Draw = (time: number) => void;
const painters: Record<Setup["way"], (canvas: HTMLCanvasElement) => Draw | null> = {
  "2D": (canvas) => {
    const c = canvas.getContext("2d");
    return c && ((time) => {
      c.fillStyle = "#101018";
      c.fillRect(0, 0, canvas.width, canvas.height);
      for (const [x, y, hue] of shapes(time, canvas)) {
        c.fillStyle = `hsl(${hue} 70% 60%)`;
        c.beginPath();
        c.roundRect(x, y, WIDE, HIGH, 8);
        c.fill();
      }
    });
  },
  WebGL: (canvas) => {
    const gl = canvas.getContext("webgl");
    const fill = (red: number, green: number, blue: number): void => {
      gl!.clearColor(red, green, blue, 1);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
    };
    return gl && ((time) => {
      fill(0.06, 0.06, 0.1);
      gl.enable(gl.SCISSOR_TEST);
      for (const [x, y, hue] of shapes(time, canvas)) {
        const from = Math.max(0, x);
        gl.scissor(from, y, Math.max(0, x + WIDE - from), HIGH);
        fill(hue / 360, 0.6, 0.8);
      }
      gl.disable(gl.SCISSOR_TEST);
    });
  },
};

// ── the song ──

/** What plays, and what's read of it for each picture. */
let sound: { read(): void; stop(): void } | null = null;

function play(how: Setup["sound"]): void {
  sound?.stop();
  sound = null;
  if (how === "off" || !song) return;
  // one that was once read by an analyser can't be played without it, so each is new
  const audio = Object.assign(new Audio(), { crossOrigin: "anonymous", loop: true, volume: 0.5, src: song });
  audio.play().catch((error: unknown) => (note.textContent = `The song can't be played: ${error}`));
  if (how === "song") {
    sound = { read() {}, stop: () => audio.pause() };
    return;
  }
  const context = new AudioContext();
  const readers = [4096, 2048].map((fftSize) => {
    const analyser = new AnalyserNode(context, { fftSize, smoothingTimeConstant: 0 });
    return { analyser, tones: new Float32Array(analyser.frequencyBinCount), wave: new Float32Array(fftSize) };
  });
  readers.reduce<AudioNode>((from, { analyser }) => from.connect(analyser), context.createMediaElementSource(audio)).connect(context.destination);
  sound = {
    read() {
      for (const { analyser, tones } of readers) analyser.getFloatFrequencyData(tones);
      readers[1].analyser.getFloatTimeDomainData(readers[1].wave);
    },
    stop() {
      audio.pause();
      void context.close();
    },
  };
}

// ── drawing it ──

let now: Setup = { ...PLAIN };
let stage: HTMLCanvasElement | null = null;
let next = 0;
/** pictures so far */
let drawn = 0;
const rates: number[] = [];

function start(setup: Setup): void {
  cancelAnimationFrame(next);
  if (setup.sound !== now.sound) play(setup.sound);
  now = setup;
  for (const old of document.querySelectorAll(".stage, .layer")) old.remove();
  for (const button of document.querySelectorAll<HTMLElement>("[data-value]")) {
    const name = button.closest<HTMLElement>("[data-name]")!.dataset.name as keyof Setup;
    button.ariaPressed = String(String(now[name]) === button.dataset.value);
  }

  stage = document.createElement("canvas");
  stage.className = "stage";
  const [width, height] = [innerWidth * now.size, innerHeight * now.size];
  Object.assign(stage.style, { width: `${width}px`, height: `${height}px` });
  Object.assign(stage, { width: Math.round(width * devicePixelRatio), height: Math.round(height * devicePixelRatio) });
  const layers = Array.from({ length: now.layers }, (_, i) => {
    const layer = document.createElement("div");
    layer.className = "layer";
    layer.style.background = `linear-gradient(${i * 45}deg, hsl(${i * 40} 60% 50% / .06), transparent 70%)`;
    return layer;
  });
  document.body.prepend(stage, ...layers);

  const draw = painters[now.way](stage);
  note.textContent = draw ? `${stage.width}×${stage.height}` : `${now.way} doesn't work here`;
  if (!draw) return;
  const picture = (time: number): void => {
    next = requestAnimationFrame(picture);
    sound?.read();
    draw(time);
    drawn++;
  };
  next = requestAnimationFrame(picture);
}

/** Pictures a second from now on, when it's called again. */
function measure(): () => number {
  const [before, since] = [drawn, performance.now()];
  return () => Math.round(((drawn - before) * 1000) / (performance.now() - since));
}
let second = measure();
setInterval(() => {
  const last = second();
  second = measure();
  rate.textContent = String(last);
  rates.push(last);
  const c = graph.getContext("2d")!;
  const [shown, most] = [rates.slice(-45), Math.max(60, ...rates.slice(-45))];
  c.clearRect(0, 0, graph.width, graph.height);
  c.fillStyle = "#8b7cff";
  shown.forEach((value, i) => c.fillRect(i * 6, graph.height, 4, (-value / most) * graph.height));
}, 1000);

// ── all of them ──

const TESTS: [name: string, setup: Partial<Setup>][] = [
  ["2D canvas", {}],
  ["WebGL", { way: "WebGL" }],
  ["2D canvas, a quarter of the window", { size: 0.5 }],
  ["2D canvas, 2 layers", { layers: 2 }],
  ["2D canvas, 4 layers", { layers: 4 }],
  ["2D canvas, song", { sound: "song" }],
  ["2D canvas, song and analyser", { sound: "read" }],
];
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function runAll(): Promise<void> {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".panel button");
  for (const button of buttons) button.disabled = true;
  const lines: string[] = [];
  const tests = TESTS.filter(([, { sound = "off" }]) => song || sound === "off");
  for (const [i, [name, setup]] of tests.entries()) {
    start({ ...PLAIN, ...setup });
    note.textContent = `${i + 1} of ${tests.length}: ${name}`;
    // the beginning is always slower
    await wait(700);
    const result = measure();
    await wait(3000);
    lines.push(`${name}: ${result()} fps`);
  }
  start({ ...PLAIN });
  for (const button of buttons) button.disabled = false;
  find<HTMLTextAreaElement>("textarea").value = ["osu!mate render test report", ...(await systemLines()), ...(song ? [] : ["(no song was on, so nothing with sound)"]), "", ...lines].join("\n");
  report.showModal();
  await copy();
}

async function copy(): Promise<void> {
  const text = find<HTMLTextAreaElement>("textarea");
  const copied = await navigator.clipboard.writeText(text.value).then(() => true, () => {
    text.select();
    return document.execCommand("copy");
  });
  find("dialog p").textContent = copied ? "The report is copied. Paste it where you send it." : "Copy this and paste it where you send it.";
}

document.addEventListener("click", ({ target }) => {
  const button = (target as Element).closest<HTMLElement>("button");
  const name = button?.closest<HTMLElement>("[data-name]")?.dataset.name as keyof Setup | undefined;
  if (name) {
    const [value] = CHOICES[name].find(([one]) => String(one) === button!.dataset.value)!;
    if (name === "sound" && value !== "off" && !song) note.textContent = "Play a song in osu!mate first, then open this again";
    else start({ ...now, [name]: value });
  }
  switch (button?.dataset.do) {
    case "back": return location.assign("/");
    case "all": return void runAll();
    case "copy": return void copy();
    case "close": return report.close();
  }
});
addEventListener("resize", () => start(now));
start(now);
