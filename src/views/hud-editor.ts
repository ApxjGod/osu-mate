/* hud-editor.ts: where the live overlay for OBS is arranged. In the middle is the overlay itself (src/obs, in a
 * frame, with a try that's made up), and over it a box for each part to pull at. A screenshot from osu! can go
 * behind, to see what the skin has where. OBS shows every change at once. */
import { thumbUrl } from "../lib/api";
import { esc } from "../lib/format";
import { DEFAULT_HUD, type Grip, guides, type Held, HUD_PARTS, type HudLayout, type HudPart, type HudPartId, hudPrefs, mirrored, placeAt, pulled, type Rect, shapeOf, SIZE_MAX, SIZE_MIN } from "../lib/hud-layout";
import { t } from "../lib/i18n";
import { setPrefs, store } from "../lib/store";
import type { Moment } from "../obs/arranged";
import { closeAnimated, toast, updateRange } from "../ui/controls";
import { icon } from "../ui/icons";
import { obsConfig } from "./stream/feed";
import { demoParts } from "./stream/sample";

const SCREENSHOT = "osu-mate.hudShot";
const [SHOT_WIDTH, SHOT_HEIGHT] = [1280, 720];
/** px from which a part jumps to a line */
const REACH = 7;
/** ms between two changes that are saved, while something's pulled */
const SAVE_EVERY = 90;
const UNDO = 60;

/** Each part's name, and what it's for. */
const ABOUT: Record<HudPartId, [name: string, about: string]> = {
  bar: [t("Progress"), t("How far the map is. Dots show where your other tries ended, the flag where most of them did.")],
  title: [t("Title"), t("The map, its difficulty, and which try this is.")],
  stars: [t("Stars"), t("How hard it is at this speed, and the mods.")],
  combo: [t("Combo"), t("Falls when you lose it, and turns into your rank at the end.")],
  hp: [t("Health"), t("Gets red when there's little left. What you just lost stays a moment, paler.")],
  acc: [t("Accuracy"), t("With how much more or less it is than in your best play.")],
  pp: ["pp", t("What the play is worth so far, and what your best one is.")],
  lines: [t("How it went"), t("Only at the end: a first pass, a new best, or the same place again.")],
  judges: [t("Judgements"), t("How many of each so far, and what share of all that is.")],
  keys: [t("Keys"), t("The keys you hold, with a trail for each press. Reading the keys has to be on in Stream & OBS.")],
  heart: [t("Heart rate"), t("Your pulse while you play. Needs a heart rate monitor, which you connect in Settings, While you play.")],
  rest: [t("Heart rate, not playing"), t("The same for song select and the menus, in a place of its own.")],
  vis: [t("Visualizer"), t("Lights that go with the song and with how you play.")],
};
const MOMENTS: Record<Moment, string> = { play: t("Playing"), break: t("Combo break"), low: t("Low health"), pass: t("Pass"), fail: t("Fail") };
const GRIPS = { line: ["w", "e"], words: ["nw", "ne", "sw", "se"], area: ["nw", "ne", "sw", "se"] } as const;
const ARROWS: Record<string, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const windowHtml = (): string => `
  <div class="modal-panel arrange" role="dialog" aria-modal="true" aria-label="${t("Live overlay")}">
    <header>
      <div><h2>${t("Live overlay")}</h2><p>${t("Move everything to where your skin has nothing. OBS changes along with it.")}</p></div>
      <button class="icon-btn" type="button" data-do="undo" data-tip="${t("Undo")}" aria-label="${t("Undo")}">${icon("refresh", "undo")}</button>
      <button class="btn btn-ghost" type="button" data-do="mirror">${t("Mirror")}</button>
      <button class="btn btn-ghost" type="button" data-do="reset">${t("Start over")}</button>
      <button class="btn btn-primary" type="button" data-do="close">${t("Done")}</button>
    </header>
    <div class="arrange-room"><div class="arrange-screen">
      <div class="arrange-behind"></div>
      <iframe src="obs.html?view=hud&edit=1" title="${t("Live overlay")}" tabindex="-1"></iframe>
      <div class="arrange-boxes">
        ${HUD_PARTS.map(({ id, shape }) => `<div class="part-box" data-part="${id}" hidden><b>${esc(ABOUT[id][0])}</b>${GRIPS[shape].map((grip) => `<i data-grip="${grip}"></i>`).join("")}</div>`).join("")}
        <i class="line-x" hidden></i><i class="line-y" hidden></i>
      </div>
    </div></div>
    <aside></aside>
    <footer>
      <button class="icon-btn" type="button" data-do="run"></button>
      <div class="seg-pill">${Object.entries(MOMENTS).map(([moment, name]) => `<button type="button" data-moment="${moment}">${name}</button>`).join("")}</div>
      <span></span>
      <label class="chip-toggle"><input type="checkbox" data-plates>${t("Dark plates")}</label>
      <button class="btn btn-sm" type="button" data-do="shot" data-tip="${t("Take one in osu! and paste it with Ctrl+V, or pick the file. It stays on this PC.")}">${icon("folder")}${t("Screenshot behind it")}</button>
      <button class="icon-btn" type="button" data-do="noshot" aria-label="${t("Remove")}" data-tip="${t("Remove")}">${icon("x")}</button>
      <input type="file" accept="image/*" hidden>
    </footer>
  </div>`;

export function openHudEditor(): void {
  // one at a time
  if (document.querySelector(".arrange-backdrop:not(.closing)")) return;
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop arrange-backdrop";
  backdrop.innerHTML = windowHtml();
  document.body.append(backdrop);
  const find = <T extends HTMLElement>(what: string): T => backdrop.querySelector<T>(what)!;
  const [screen, frame, list, behind] = [find(".arrange-screen"), find<HTMLIFrameElement>("iframe"), find("aside"), find(".arrange-behind")];
  const file = find<HTMLInputElement>("input[type=file]");
  const page = (): Window["arranged"] => frame.contentWindow?.arranged;
  const over = new AbortController();
  const { signal } = over;

  let look = hudPrefs(store.prefs.obs?.hud);
  let chosen: HudPartId | null = null;
  let places: Partial<Record<HudPartId, Rect>> = {};
  const undo: HudLayout[] = [];

  // ── what's changed ──
  let waiting = 0;
  let saved = 0;
  function save(): void {
    clearTimeout(waiting);
    waiting = 0;
    saved = performance.now();
    setPrefs({ obs: { ...store.prefs.obs, hud: look } });
  }
  /** The frame has it at once, and the settings, which OBS goes by, a little later. */
  function change(to: Partial<typeof look>): void {
    look = { ...look, ...to };
    page()?.hear("config", { ...obsConfig(), hud: look });
    waiting ||= window.setTimeout(save, Math.max(0, SAVE_EVERY - (performance.now() - saved)));
  }
  const setPart = (id: HudPartId, part: Partial<HudPart>): void => change({ layout: { ...look.layout, [id]: { ...look.layout[id], ...part } } });
  function remember(): void {
    undo.push(look.layout);
    if (undo.length > UNDO) undo.shift();
  }
  /** One step of its own, that can be taken back. */
  function step(act: () => void): void {
    remember();
    act();
    drawList();
  }

  // ── the list ──
  function drawList(): void {
    find<HTMLButtonElement>("[data-do=undo]").disabled = !undo.length;
    list.innerHTML = HUD_PARTS.map(({ id, shape }) => {
      const { on, size } = look.layout[id];
      const [name, about] = ABOUT[id];
      const toggle = on ? t("Hide") : t("Show again");
      const percent = Math.round(size * 100);
      const more = id !== chosen ? "" : `<p>${about}</p>
        ${shape === "words" ? `<label><span>${t("Size")}</span><input type="range" min="${SIZE_MIN * 100}" max="${SIZE_MAX * 100}" step="5" value="${percent}"><b>${percent}%</b></label>` : ""}
        <button class="btn btn-sm" type="button" data-do="back">${t("Back to its place")}</button>`;
      return `<section class="${on ? "" : "off"}${id === chosen ? " chosen" : ""}" data-part="${id}">
        <button type="button" data-do="choose">${esc(name)}</button><button class="icon-btn sm" type="button" data-do="toggle" aria-pressed="${on}" aria-label="${toggle}" data-tip="${toggle}">${icon("eye")}</button>${more}</section>`;
    }).join("") + (chosen ? "" : `<p class="arrange-help">${t("Pull a part to move it, or a corner to make it larger. The arrow keys move it by a pixel. With Alt held it doesn't stick to anything.")}</p>`);
    const slider = list.querySelector<HTMLInputElement>("input");
    if (slider) updateRange(slider);
    list.querySelector(".chosen")?.scrollIntoView({ block: "nearest" });
  }
  function choose(id: HudPartId | null): void {
    if (id === chosen) return;
    chosen = id;
    drawList();
  }

  // ── what's behind ──
  let shot = localStorage.getItem(SCREENSHOT);
  let picture: string | null = null;
  function drawBehind(): void {
    const url = shot ?? (picture && thumbUrl(picture, SHOT_WIDTH));
    behind.style.backgroundImage = url ? `url("${url}")` : "";
    behind.classList.toggle("shot", !!shot);
    find("[data-do=noshot]").hidden = !shot;
  }
  async function useShot(image: Blob): Promise<void> {
    try {
      const bitmap = await createImageBitmap(image);
      const canvas = Object.assign(document.createElement("canvas"), { width: SHOT_WIDTH, height: SHOT_HEIGHT });
      const scale = Math.max(SHOT_WIDTH / bitmap.width, SHOT_HEIGHT / bitmap.height);
      const [w, h] = [bitmap.width * scale, bitmap.height * scale];
      canvas.getContext("2d")!.drawImage(bitmap, (SHOT_WIDTH - w) / 2, (SHOT_HEIGHT - h) / 2, w, h);
      shot = canvas.toDataURL("image/jpeg", 0.85);
    } catch {
      return void toast(t("That image couldn't be read."), { kind: "danger" });
    }
    drawBehind();
    try {
      localStorage.setItem(SCREENSHOT, shot);
    } catch {
      // there's no room left for it: then it's gone the next time
    }
  }

  // ── pulling ──
  let held: Held | null = null;
  const boxes = find(".arrange-boxes");
  const [lineX, lineY] = [find(".line-x"), find(".line-y")];
  const pointer = ({ clientX, clientY }: MouseEvent): { x: number; y: number } => {
    const { left, top, width, height } = screen.getBoundingClientRect();
    return { x: (clientX - left) / width, y: (clientY - top) / height };
  };
  function drawLines(x: number | null, y: number | null): void {
    lineX.hidden = x === null;
    lineY.hidden = y === null;
    lineX.style.left = `${(x ?? 0) * 100}%`;
    lineY.style.top = `${(y ?? 0) * 100}%`;
  }
  boxes.addEventListener("pointerdown", (event) => {
    if (event.button) return;
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>(".part-box")?.dataset.part as HudPartId | undefined;
    choose(id ?? null);
    const rect = id && places[id];
    if (!rect) return;
    boxes.setPointerCapture(event.pointerId);
    const others = Object.entries(places).filter(([other]) => other !== id).map(([, place]) => place);
    held = { part: look.layout[id], shape: shapeOf(id), rect, from: pointer(event), grip: (target.dataset.grip as Grip | undefined) ?? "move", lines: guides(others) };
    remember();
  });
  boxes.addEventListener("pointermove", (event) => {
    if (!held || !chosen) return;
    const { width, height } = screen.getBoundingClientRect();
    const { part, gx, gy } = pulled(held, pointer(event), event.altKey ? null : { x: REACH / width, y: REACH / height });
    drawLines(gx, gy);
    setPart(chosen, part);
  });
  boxes.addEventListener("lostpointercapture", () => {
    if (!held || !chosen) return;
    // only clicked at
    if (undo.at(-1)?.[chosen] === look.layout[chosen]) undo.pop();
    held = null;
    drawLines(null, null);
    drawList();
  });

  // ── every frame: the boxes are where the parts are ──
  const boxOf = Object.fromEntries(HUD_PARTS.map(({ id }) => [id, find(`.part-box[data-part=${id}]`)]));
  const runButton = find("[data-do=run]");
  let ready = false;
  let ran: boolean | null = null;
  function follow(): void {
    if (signal.aborted) return;
    requestAnimationFrame(follow);
    const there = page();
    if (!there) return;
    if (!ready) {
      ready = true;
      change({});
      void demoParts().then(({ map, tries }) => {
        there.hear("tries", tries);
        there.hear("map", map);
        picture = map?.bg ?? null;
        drawBehind();
      });
    }
    places = there.places();
    for (const [id, box] of Object.entries(boxOf)) {
      const place = places[id as HudPartId];
      box.hidden = !place;
      if (!place) continue;
      const { x, y, w, h } = place;
      Object.assign(box.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
      box.classList.toggle("chosen", id === chosen);
      box.classList.toggle("high", y < 0.07);
      box.classList.toggle("far", x + w / 2 > 0.6);
    }
    const { running } = there;
    if (ran === running) return;
    ran = running;
    runButton.innerHTML = icon(running ? "pause" : "play");
    runButton.setAttribute("aria-label", running ? t("Pause") : t("Play"));
  }
  follow();

  // ── buttons and keys ──
  const markMoment = (moment?: string): void => backdrop.querySelectorAll<HTMLElement>("[data-moment]").forEach((one) => one.classList.toggle("active", one.dataset.moment === moment));
  function close(): void {
    if (waiting) save();
    over.abort();
    closeAnimated(backdrop);
  }
  function takeBack(): void {
    const before = undo.pop();
    if (before) change({ layout: before });
    drawList();
  }
  const actions: Record<string, (id: HudPartId) => void> = {
    close, undo: takeBack,
    mirror: () => step(() => change({ layout: mirrored(look.layout) })),
    reset: () => step(() => change({ layout: DEFAULT_HUD })),
    back: (id) => step(() => setPart(id, DEFAULT_HUD[id])),
    toggle: (id) => step(() => setPart(id, { on: !look.layout[id].on })),
    choose: (id) => choose(id === chosen ? null : id),
    shot: () => file.click(),
    noshot() {
      shot = null;
      localStorage.removeItem(SCREENSHOT);
      drawBehind();
    },
    run() {
      if (page()?.running) return page()?.pause();
      page()?.play();
      markMoment();
    },
  };
  backdrop.addEventListener("click", ({ target }) => {
    const el = (target as HTMLElement).closest<HTMLElement>("[data-do], [data-moment]");
    if (!el) return;
    const { do: act, moment } = el.dataset;
    if (act) return actions[act](el.closest<HTMLElement>("[data-part]")?.dataset.part as HudPartId);
    page()?.show(moment as Moment);
    markMoment(moment);
  });
  list.addEventListener("pointerdown", ({ target }) => (target as HTMLElement).matches("input") && remember());
  list.addEventListener("input", ({ target }) => {
    const { value, parentElement } = target as HTMLInputElement;
    parentElement!.lastElementChild!.textContent = `${value}%`;
    setPart(chosen!, { size: Number(value) / 100 });
  });
  const plates = find<HTMLInputElement>("[data-plates]");
  plates.checked = look.plates;
  const markPlates = (): void => void plates.parentElement!.classList.toggle("active", look.plates);
  markPlates();
  plates.addEventListener("change", () => {
    change({ plates: plates.checked });
    markPlates();
  });
  file.addEventListener("change", () => {
    if (file.files?.[0]) void useShot(file.files[0]);
    file.value = "";
  });
  document.addEventListener("paste", (event) => {
    const image = [...(event.clipboardData?.files ?? [])].find(({ type }) => type.startsWith("image/"));
    if (!image) return;
    event.preventDefault();
    void useShot(image);
  }, { signal });
  document.addEventListener("keydown", (event) => {
    const { key, ctrlKey, shiftKey, target } = event;
    const place = chosen && places[chosen];
    const arrow = (target as HTMLElement).matches?.("input[type=range]") ? undefined : ARROWS[key];
    if (key === "Escape") chosen ? choose(null) : close();
    else if (ctrlKey && key.toLowerCase() === "z") takeBack();
    else if (key === "Delete" && chosen) actions.toggle(chosen);
    else if (arrow && chosen && place) {
      const far = shiftKey ? 10 : 1;
      const moved = { ...place, x: place.x + (arrow[0] * far) / 1920, y: place.y + (arrow[1] * far) / 1080 };
      const id = chosen;
      step(() => setPart(id, placeAt(look.layout[id], shapeOf(id), moved)));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }, { signal, capture: true });

  drawList();
  drawBehind();
}
