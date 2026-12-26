/* index.ts: the live overlay (/obs/hud), which lies over the game. Each part is where it was put in the app
 * (views/hud-editor.ts, lib/hud-layout.ts). They come in when the map really begins, not while it's loaded, and
 * those that osu! has on its results as well go there. Behind them are the lights of the visualizer. */
import { HUD_PARTS, type HudPartId, hudPrefs } from "../../lib/hud-layout";
import { DEFAULT_PREFS } from "../../lib/store";
import { STATE, type TosuNow } from "../../lib/tosu";
import type { FeelFrame } from "../../lib/vis/feel";
import { injectIconSprite } from "../../ui/icons";
import type { Place, Strip } from "../../views/vis/scene";
import { arranging, heard, parts } from "../link";
import { inMap, live } from "../live";
import { colourFrom } from "../shared";
import { eachFrame, visualizerOn } from "../stage";
import { keys } from "./keys";
import { accuracy, combo, health, judgements, ppNow } from "./numbers";
import type { End, MakePiece, Play } from "./piece";
import { progressLine } from "./progress";
import { pulse } from "./pulse";
import { endLines, stars, title } from "./words";

const MAKE: Record<HudPartId, MakePiece> = {
  bar: progressLine, title, stars, combo, hp: health, acc: accuracy, pp: ppNow, lines: endLines, judges: judgements, keys, heart: pulse, rest: pulse,
  // drawn on the canvas behind all of them
  vis: () => ({}),
};
/** seconds after a pass until the words come, if osu! doesn't show any results */
const WAIT = 2.5;

type Phase = "off" | "select" | "play" | "end";
function phaseNow({ state }: TosuNow, feel: FeelFrame | null, end: End | null): Phase {
  // while it says "failed", osu! still counts as playing
  if (end?.kind === "fail" && state === STATE.play) return "end";
  if (feel?.phase === "end" && inMap(state)) return "end";
  return state === STATE.play && live.begun && (feel?.phase === "play" || feel?.phase === "hold") ? "play" : "select";
}

export function start(root: HTMLElement): void {
  injectIconSprite();
  root.innerHTML = `<canvas class="lights"></canvas><div class="hud" data-phase="off">${HUD_PARTS.map(({ id }) => `<section data-part="${id}"><div></div></section>`).join("")}</div>`;
  const canvas = root.querySelector("canvas")!;
  const hud = root.querySelector<HTMLElement>(".hud")!;
  const place = (id: HudPartId): HTMLElement => hud.querySelector(`[data-part="${id}"]`)!;
  const pieces = HUD_PARTS.map(({ id }) => MAKE[id](place(id).firstElementChild as HTMLElement));

  let { layout, plates } = hudPrefs(parts.config?.hud);
  function putThere(): void {
    ({ layout, plates } = hudPrefs(parts.config?.hud));
    hud.classList.toggle("plates", plates);
    for (const { id } of HUD_PARTS) {
      const { on, ax, ay, ...numbers } = layout[id];
      const el = place(id);
      el.hidden = !on;
      el.dataset.across = ["left", "middle", "right"][ax * 2];
      el.dataset.down = ay === 1 ? "bottom" : "top";
      for (const [name, value] of Object.entries({ ...numbers, ax, ay })) el.style.setProperty(`--${name}`, `${value}`);
    }
  }
  putThere();
  heard.on("config", putThere);

  /** Where the lights go: up from the ground, or down from the top if that's closer. */
  function strip(): Strip | null {
    const { on, x, y, ax, ay, w, h } = layout.vis;
    if (!on) return null;
    const [W, H] = [canvas.clientWidth, canvas.clientHeight];
    const top = y - ay * h;
    return { x: (x - ax * w) * W, y: top * H, w: w * W, h: h * H, flip: top + h / 2 < 0.5 };
  }
  let feel: FeelFrame | null = null;
  const lights = visualizerOn(canvas, {
    place: (): Partial<Place> => ({ over: true, whole: false, lights: layout.vis.on, strip: strip() }),
    prefs: () => ({ ...DEFAULT_PREFS.visualizer, ...parts.config?.vis, style: "stage", react: true, title: false, stats: false, video: false, storyboard: false }),
    feel: () => feel,
  });

  // ── this try ──
  let end: End | null = null;
  let [tries, best]: [Play["tries"], Play["best"]] = [null, null];
  let cover: string | null | undefined;

  function begin(): void {
    [end, tries, best] = [null, null, null];
    hud.dataset.end = "";
    for (const piece of pieces) piece.begin?.();
  }
  function takeEvents(now: TosuNow): void {
    for (const event of feel?.events ?? []) {
      if (event.kind === "start") begin();
      if (event.kind === "fc" || event.kind === "pass" || event.kind === "fail") {
        end = { kind: event.kind, at: (live.song()?.pos ?? 0) * 1000, score: now.play.score, pp: now.play.pp, final: event.kind === "fail" };
        hud.dataset.end = event.kind;
      }
      for (const piece of pieces) piece.event?.(event, feel!);
    }
  }
  /** The tries before this one. They may come late, as the last one is written down first, but once it's over the
   * newest is this very one. */
  function remember({ md5 }: TosuNow, map: Play["map"]): void {
    if (parts.tries?.md5 === md5 && parts.tries.count >= (tries?.count ?? 0)) {
      tries = parts.tries;
      best = map?.best ?? tries.best;
    } else best ??= map?.best ?? null;
  }

  eachFrame((dt, ms) => {
    const { now } = live;
    feel = live.feel.frame(dt, ms / 1000);
    if (now) takeEvents(now);
    const phase = now ? phaseNow(now, feel, end) : "off";
    if (phase !== hud.dataset.phase) {
      if (phase === "play" && hud.dataset.phase !== "end") begin();
      if (phase === "select" || phase === "off") [end, hud.dataset.end] = [null, ""];
      hud.dataset.phase = phase;
    }
    hud.classList.toggle("results", phase === "end" && now?.state === STATE.resultScreen);
    canvas.classList.toggle("out", !arranging && phase !== "play" && phase !== "end");
    lights(dt);
    if (!now || !feel || (phase !== "play" && phase !== "end")) return;

    const map = parts.map?.md5 === now.md5 ? parts.map : null;
    if (phase === "play") remember(now, map);
    if (cover !== (map?.bg ?? null)) void colourFrom((cover = map?.bg ?? null));
    if (end && !end.final && (now.results || (feel.end?.t ?? 0) > WAIT)) {
      end = { ...end, score: now.results?.score || end.score, pp: now.results?.pp ?? end.pp, final: true };
    }
    hud.style.setProperty("--danger-now", feel.danger.toFixed(3));
    const play: Play = { now, feel, map, tries, best, end, dt, at: (live.song()?.pos ?? 0) * 1000, progress: live.progress() };
    for (const piece of pieces) piece.draw?.(play);
  });
}
