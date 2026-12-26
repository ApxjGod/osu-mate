/* skin-tryout.ts: a community skin on the playfield, in each ruleset it has: autoplay through a random map from the
 * library, drawn and sounding in the skin's own pieces (src-tauri/src/skin_preview.rs, skin_pieces.rs). The song goes
 * on while you step from skin to skin. What was playing before comes back when it closes. */
import { api, asApiError, skinPieceUrl, skinPreviewUrl, thumbUrl, type SkinPieces, type SkinPreview } from "../lib/api";
import { skinCollection, toggleSkinCollection } from "../lib/browse-memory";
import { loadChart } from "../lib/charts";
import { displayArtist, displayTitle, duration, esc, num, srChip } from "../lib/format";
import { hitsounds } from "../lib/hitsounds";
import { t, tn } from "../lib/i18n";
import { loadPieces, loadPreviewSkin, loadSkinList, NO_SKINS, previewSounds, type LoadedSkin } from "../lib/skin/skins";
import { SongClock } from "../lib/song-clock";
import { store } from "../lib/store";
import type { ChartData, SkinList } from "../lib/types";
import { player } from "../player";
import { closeAnimated, toast } from "../ui/controls";
import { demoChart, MANIA } from "../ui/demo-chart";
import { type Field, openField } from "../ui/fields";
import { icon } from "../ui/icons";
import { getSkin, isElsewhere, isFile, openPage, pickSkinFile, skinButton, skinPage, skinSite } from "../ui/skin-get";

export interface CommunitySkin {
  slug: string;
  name: string;
  creator: string;
  preview?: string;
  uses?: number;
  downloads?: number;
  modes?: string[];
  /** false: the site has none of its pieces */
  playable?: boolean;
}

/** what a map to try a skin on should be like; anything else only when there's none */
const LENGTH = [45_000, 360_000];
const STARS = [2.5, 6.5];

/** the rulesets by osu!'s number, as skins say them and as they're called */
const MODES = [["standard", "osu!"], ["taiko", "taiko"], ["catch", "catch"], ["mania", "mania"]] as const;

/** What a skin has for a ruleset: the site's own bundle, which is only for osu!, or files out of the skin. */
type Got = { bundle: SkinPreview } | { pieces: SkinPieces } | null;
async function fetchSkin(s: CommunitySkin, mode: number): Promise<Got> {
  if (isElsewhere(s.slug)) return null;
  if (!mode && !isFile(s.slug) && s.playable !== false) {
    const bundle = await api.skinPreview(s.slug).catch((e) => {
      if (asApiError(e).code !== "skin-preview") throw e;
      return null;
    });
    if (bundle) return { bundle };
  }
  const pieces = await api.skinPieces(s.slug, mode, null, false);
  return pieces.found ? { pieces } : null;
}

/** asked for ahead, so stepping to the next skin doesn't wait */
const ahead = new Map<string, Promise<Got>>();
function skinFor(s: CommunitySkin, mode: number): Promise<Got> {
  const key = `${mode}|${s.slug}`;
  let p = ahead.get(key);
  if (!p) {
    p = fetchSkin(s, mode);
    p.catch(() => ahead.delete(key));
    ahead.set(key, p);
  }
  return p;
}

/** Up to this many of a skin's pictures for a ruleset, of animations only the first. */
const SHOWN = 16;
function shownPieces({ key, files }: SkinPieces): [name: string, url: string][] {
  const pictures = files.filter(([name]) => /\.(png|jpe?g)$/i.test(name) && !/-[1-9]\d*(@2x)?\.\w+$/.test(name) && !/stage|glow|bar-/i.test(name));
  return pictures.slice(0, SHOWN).map(([name, file]) => [name, skinPieceUrl(key, file)]);
}

/** Many skins leave a piece out by making it see-through: nothing to show then. */
function seen(img: HTMLImageElement): boolean {
  const c = document.createElement("canvas");
  c.width = c.height = 24;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 24, 24);
  const px = ctx.getImageData(0, 0, 24, 24).data;
  for (let i = 3; i < px.length; i += 4) if (px[i] > 10) return true;
  return false;
}

/** the pieces shown under the playfield, as a skin names them */
const PIECES = ["hitcircle", "hitcircleoverlay", "approachcircle", "default-1", "default-2", "default-3", "sliderb", "sliderb0", "sliderfollowcircle", "reversearrow", "cursor", "cursortrail", "hit300", "hit100", "hit50", "hit0"];

/** A difficulty to try a skin on, not the one playing if there's another. `keys`: for osu!mania. */
export function randomMap(mode = 0, keys?: number): number | null {
  const snap = store.snap;
  if (!snap) return null;
  const all = snap.maps.flatMap((m, i) => (m.mode === mode && (!keys || mode !== MANIA || m.cs === keys) && !m.hidden && (m.audio ?? snap.sets[m.set].audio) && i !== player.now?.map ? [i] : []));
  const good = all.filter((i) => {
    const m = snap.maps[i];
    return m.length >= LENGTH[0] && m.length <= LENGTH[1] && m.sr >= STARS[0] && m.sr <= STARS[1];
  });
  const from = good.length ? good : all;
  if (from.length) return from[Math.floor(Math.random() * from.length)];
  const now = player.now?.map;
  const same = now !== undefined && snap.maps[now].mode === mode && (!keys || mode !== MANIA || snap.maps[now].cs === keys);
  return same ? now : null;
}

/** Any song at all, for made-up notes. */
function anySong(): number | null {
  const snap = store.snap;
  const all = snap?.maps.flatMap((m, i) => (!m.hidden && (m.audio ?? snap.sets[m.set].audio) && m.length >= LENGTH[0] && m.length <= LENGTH[1] ? [i] : [])) ?? [];
  return all.length ? all[Math.floor(Math.random() * all.length)] : null;
}

let open: SkinTryout | null = null;

/** Opens the skin at `at`, in that ruleset or, with null, the first it has; the arrows step through `skins`. `changed` runs when one is saved or shown. */
export function openSkinTryout(skins: CommunitySkin[], at: number, mode: number | null, changed: (s: CommunitySkin) => void): void {
  open?.close(true);
  open = new SkinTryout(skins, at, mode, changed);
}

/** Has the player pick a skin file and opens it. */
export async function trySkinFile(): Promise<void> {
  const skin = await pickSkinFile();
  if (skin) openSkinTryout([skin], 0, null, () => {});
}

class SkinTryout {
  private readonly el = document.createElement("div");
  private readonly before = player.session();
  private readonly focused = document.activeElement as HTMLElement | null;
  private readonly clock = new SongClock();
  private readonly offs: (() => void)[] = [];
  private list: SkinList = NO_SKINS;
  /** the skin's pieces; null: it has none (the picture shows instead) */
  private skin: LoadedSkin | null = null;
  private data: ChartData | null = null;
  private mapIdx = -1;
  private field: Field | null = null;
  private mode = 0;
  /** what the osu!mania skin is made for */
  private keys = 4;
  /** there's nothing to play: only a picture, and no song */
  private still = false;
  /** a song was started in here, not what the player had on */
  private started = false;
  /** a map has to be found for the ruleset */
  private needsMap = true;
  /** the song waits, as there was only a picture */
  private waits = false;
  /** the library has no map for it: made-up notes on a song's beat */
  private demo = false;
  private raf = 0;
  private skinJob = 0;
  private fieldJob = 0;
  private closed = false;

  constructor(
    private skins: CommunitySkin[],
    private at: number,
    private readonly wanted: number | null,
    private readonly changed: (s: CommunitySkin) => void,
  ) {
    const button = (act: string, ic: Parameters<typeof icon>[0], label: string, key = "") =>
      `<button class="icon-btn" type="button" data-act="${act}" aria-label="${label}" data-tip="${label}${key ? ` (${key})` : ""}">${icon(ic)}</button>`;
    this.el.className = "modal-backdrop dialog-backdrop skin-try";
    this.el.innerHTML = `
      <section class="modal-panel skin-try-panel" role="dialog" aria-modal="true" aria-labelledby="skin-try-name" tabindex="-1">
        <header class="skin-try-head">
          <div class="skin-try-step">${button("prev", "chevron-left", t("Previous skin"), "←")}${button("next", "chevron-right", t("Next skin"), "→")}</div>
          <div class="skin-try-who"><h2 id="skin-try-name"></h2><span class="skin-try-sub"></span></div>
          <button class="icon-btn" type="button" data-act="save"></button>
          <div class="seg-pill skin-try-modes" role="tablist" aria-label="${t("Ruleset")}"></div>
          <span class="skin-try-get"></span>
          ${button("file", "folder", t("Save the file to Downloads"))}${button("page", "external", t("Open its page"))}
          ${button("close", "x", t("Close"), "Esc")}
        </header>
        <div class="skin-try-stage">
          <img class="skin-try-bg" alt="" />
          <canvas aria-label="${t("Playfield")}"></canvas>
          <div class="skin-try-note" role="status"></div>
        </div>
        <footer class="skin-try-foot">
          <button class="icon-btn skin-try-play" type="button" data-act="play" aria-label="${t("Play")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>
          <button class="btn btn-sm" type="button" data-act="map" data-tip="R">${icon("shuffle")}<span>${t("Another map")}</span></button>
          <div class="skin-try-song"><b></b><span></span></div>
          <input class="skin-try-seek" type="range" min="0" max="1" step="0.001" value="0" aria-label="${t("Position")}" />
          <span class="skin-try-time num"></span>
        </footer>
        <div class="skin-try-pieces"></div>
      </section>`;
    document.body.appendChild(this.el);
    this.el.querySelector<HTMLElement>(".skin-try-panel")!.focus({ preventScroll: true });
    this.bind();
    this.showSkin();
    const frame = () => {
      this.draw();
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  private $<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.el.querySelector<T>(sel)!;
  }

  private get current(): CommunitySkin {
    return this.skins[this.at];
  }

  // ── the skin ──────────────────────────────────────────────────────────

  /** The rulesets a skin has; all if nobody says. */
  private rulesets({ modes = [] }: CommunitySkin): number[] {
    const own = MODES.flatMap(([name], mode) => (modes.includes(name) ? [mode] : []));
    return own.length ? own : [0, 1, 2, 3];
  }

  private turnTo(mode: number): void {
    if (mode === this.mode) return;
    this.picked = mode;
    this.showSkin();
  }
  /** the ruleset one went to in here */
  private picked: number | null = null;

  private step(by: number): void {
    this.at = (this.at + by + this.skins.length) % this.skins.length;
    this.showSkin();
  }

  /** One from this PC, after the one that's shown. */
  private async openFile(): Promise<void> {
    const skin = await pickSkinFile();
    if (!skin || this.closed) return;
    this.skins = [...this.skins.slice(0, this.at + 1), skin, ...this.skins.slice(this.at + 1)];
    this.step(1);
  }

  private showSkin(): void {
    const s = this.current;
    const job = ++this.skinJob;
    const before = this.mode;
    const own = this.rulesets(s);
    const mode = (this.mode = [this.picked, this.wanted, own[0]].find((one) => one !== null && own.includes(one)) ?? 0);
    if (mode !== before) {
      // what's on the playfield isn't for this ruleset
      this.data = this.field = null;
      this.mapIdx = -1;
      this.needsMap = true;
    }
    const fromFile = isFile(s.slug);
    for (const act of ["save", "file", "page"]) this.$(`[data-act="${act}"]`).hidden = fromFile;
    // there's only its page for those
    if (isElsewhere(s.slug)) this.$('[data-act="file"]').hidden = true;
    this.$(".skin-try-step").hidden = this.skins.length < 2;
    this.$(".skin-try-modes").innerHTML = own.length > 1 && !isElsewhere(s.slug) ? own.map((one) => `<button type="button" data-ruleset="${one}" class="${one === mode ? "active" : ""}">${MODES[one][1]}</button>`).join("") : "";
    this.$("#skin-try-name").textContent = s.name;
    this.$(".skin-try-sub").textContent = [s.creator && t("by {creator}", { creator: s.creator }), s.modes?.join(" · "), s.downloads && s.downloads >= (s.uses ?? 0) ? tn(s.downloads, "{n} download", "{n} downloads") : s.uses ? `${num(s.uses)} ${t("uses")}` : ""].filter(Boolean).join("  ·  ");
    this.syncSaved();
    this.$(".skin-try-get").innerHTML = skinButton(s.slug, " btn-primary");
    if (!fromFile) this.changed(s);
    if (isElsewhere(s.slug)) return this.showPicture();
    this.note(t("Getting the skin…"), true);
    this.$(".skin-try-pieces").innerHTML = "";
    // which keys a mania skin is for isn't known yet
    if (this.needsMap && mode !== MANIA && !this.still) this.nextMap();
    const load = async () => {
      this.list = await loadSkinList().catch(() => this.list);
      const got = await skinFor(s, mode);
      if (!got) return null;
      if ("bundle" in got) return { got, skin: await loadPreviewSkin(s, got.bundle, this.list) };
      return { got, skin: got.pieces.files.length ? await loadPieces(s, got.pieces, String(mode), this.list) : null };
    };
    load().then(
      (loaded) => {
        if (job !== this.skinJob || this.closed) return;
        this.skin = loaded?.skin ?? null;
        if (!loaded) return this.showPicture();
        const { got } = loaded;
        if (!loaded.skin) return this.showPicture(t("This skin has nothing of its own for {ruleset}.", { ruleset: MODES[mode][1] }));
        const files: [string, string][] = "bundle" in got ? got.bundle.files.map(([name, file]) => [name, skinPreviewUrl(s.slug, file)]) : got.pieces.files.map(([name, file]) => [name, skinPieceUrl(got.pieces.key, file)]);
        const byName = new Map(files.map(([name, url]) => [name.replace(/(@2x)?\.\w+$/, ""), url]));
        const shown = mode && "pieces" in got ? shownPieces(got.pieces) : PIECES.flatMap((n): [string, string][] => (byName.has(n) ? [[n, byName.get(n)!]] : []));
        this.$(".skin-try-pieces").innerHTML = shown.map(([n, url]) => `<span data-tip="${esc(n)}"><img src="${url}" alt="${esc(n)}" crossorigin="anonymous" /></span>`).join("");
        const keys = "pieces" in got ? got.pieces.keys : 4;
        if (this.needsMap || (mode === MANIA && (!this.data || this.keys !== keys))) {
          this.keys = keys;
          this.nextMap();
        } else void this.build();
        const near = this.skins[(this.at + 1) % this.skins.length];
        if (this.rulesets(near).includes(mode)) void skinFor(near, mode).catch(() => {});
      },
      (e) => {
        if (job !== this.skinJob || this.closed) return;
        this.skin = null;
        const err = asApiError(e);
        if (err.code === "skin-preview") this.showPicture();
        else this.showPicture(t("Couldn't get this skin: {error}", { error: err.message }));
      },
    );
  }

  /** No pieces: the site's picture of it, and why it doesn't play. No song either, but what the player had on stays on. */
  private showPicture(why?: string): void {
    const { slug } = this.current;
    this.field = this.skin = null;
    this.$(".skin-try-pieces").innerHTML = "";
    if (this.started && !this.still) {
      this.waits = player.playing || !this.data;
      player.pause();
    }
    this.setStill(true);
    if (!this.data) this.needsMap = true;
    hitsounds.setActive(false);
    const img = this.current.preview;
    const c = this.$<HTMLCanvasElement>("canvas");
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    const site = skinSite(slug);
    const noFile = site === "osuskins.net" ? t("{site} only lets you download skins on its page, so this one can't play here yet.", { site }) : t("osu!mate can't download this skin itself, so it can't play here yet.");
    this.note(why ?? noFile, false, img);
    if (why) return;
    this.$(".skin-try-note").insertAdjacentHTML("beforeend", `<span class="skin-try-how">${esc(t("Get it on its page, then open the file here to try it."))}</span><button class="btn btn-sm" type="button" data-act="open">${icon("folder")}<span>${esc(t("Open a downloaded skin"))}</span></button>`);
  }

  private setStill(on: boolean): void {
    this.still = on;
    this.el.classList.toggle("still", on);
  }

  private note(text: string, busy = false, img?: string): void {
    const el = this.$(".skin-try-note");
    el.hidden = !text;
    el.classList.toggle("busy", busy);
    el.innerHTML = `${img ? `<img src="${esc(img)}" alt="${esc(t("Preview of {name}", { name: this.current.name }))}" />` : ""}<span>${esc(text)}</span>`;
  }

  private syncSaved(): void {
    const kept = skinCollection().some((x) => x.slug === this.current.slug);
    const b = this.$('[data-act="save"]');
    b.classList.toggle("active", kept);
    b.innerHTML = icon(kept ? "heart-fill" : "heart");
    b.dataset.tip = kept ? t("Remove from your collection") : t("Keep in your collection");
    b.setAttribute("aria-label", b.dataset.tip);
  }

  // ── the map ───────────────────────────────────────────────────────────

  private nextMap(): void {
    this.needsMap = this.waits = false;
    this.setStill(false);
    const own = randomMap(this.mode, this.keys);
    this.demo = own === null && this.mode > 0;
    const mi = own ?? (this.demo ? anySong() : null);
    // the same song again still needs its notes for the ruleset
    this.mapIdx = -1;
    if (mi === null) return this.note(t("Your library has no maps to try it on."));
    this.started = true;
    const m = store.snap!.maps[mi];
    // where the song select preview starts: usually the chorus
    const at = m.preview && m.preview > 0 && m.preview < m.length ? m.preview : m.length * 0.25;
    if (player.now?.map === mi) this.onTrack();
    player.playSet(m.set, mi, [m.set], { at: Math.max(0, at - 1500) / 1000 });
  }

  /** The player moved to a song: its chart. A song that isn't an osu! map: another one. */
  private onTrack(): void {
    const snap = store.snap;
    const now = player.now;
    if (!snap || !now || !this.started || this.still) return;
    const m = snap.maps[now.map];
    if (!this.demo && m.mode !== this.mode) return this.nextMap();
    if (this.mapIdx === now.map && this.data) return;
    this.mapIdx = now.map;
    this.data = null;
    this.field = null;
    const set = snap.sets[m.set];
    const unicode = store.prefs.unicode;
    const song = this.$(".skin-try-song");
    song.querySelector("b")!.textContent = `${displayArtist(set, unicode)} — ${displayTitle(set, unicode)}`;
    song.querySelector("span")!.innerHTML = this.demo ? esc(t("Made-up notes on the beat: your library has no map for this.")) : `${srChip(m.sr)} ${esc(m.version)}`;
    const { demo, mode, keys } = this;
    const bg = this.$<HTMLImageElement>(".skin-try-bg");
    const art = m.bg ?? set.bg;
    bg.hidden = !art;
    if (art) bg.src = thumbUrl(art, 1280);
    loadChart(m.id).then(
      (d) => {
        if (this.closed || this.mapIdx !== now.map) return;
        this.data = demo ? demoChart(mode, d.beats, m.length, keys) : d;
        void this.build();
      },
      () => !this.closed && this.mapIdx === now.map && this.nextMap(),
    );
  }

  /** The playfield, once both the skin and the chart are in. */
  private async build(): Promise<void> {
    const { skin, data } = this;
    if (!skin || !data) return;
    const job = ++this.fieldJob;
    const mapId = store.snap!.maps[this.mapIdx].id;
    const { demo } = this;
    const stale = (): boolean => job !== this.fieldJob || this.closed || this.skin !== skin;
    try {
      if (this.field?.data === data) {
        const putOn = await this.field.wear(skin, this.list);
        if (stale()) return;
        putOn();
      } else {
        const field = await openField(this.$<HTMLCanvasElement>("canvas"), data, skin, this.list);
        if (stale()) return;
        this.field = field;
      }
      this.note("");
      this.setStill(false);
      if (this.waits && !player.playing) player.toggle();
      this.waits = false;
      // made-up notes have no sounds
      hitsounds.setActive(!demo);
      if (demo) return;
      await hitsounds.load(mapId, await previewSounds(skin, this.list), skin.entry.id);
    } catch (e) {
      console.warn("[skin] preview", skin.entry.name, e);
      if (job === this.fieldJob && !this.closed) this.showPicture(t("The pieces of this skin couldn't be shown."));
    }
  }

  // ── drawing ───────────────────────────────────────────────────────────

  private seconds = -1;

  private draw(): void {
    const a = player.audio;
    const ms = this.clock.read(a.currentTime * 1000, performance.now(), a.playbackRate || 1, player.playing);
    if (this.field) this.field.draw(ms, player.rate);
    const s = Math.floor(ms / 1000);
    if (s === this.seconds) return;
    this.seconds = s;
    const total = Number.isFinite(a.duration) ? a.duration : 0;
    this.$(".skin-try-time").textContent = `${duration(ms)} / ${duration(total * 1000)}`;
    const seek = this.$<HTMLInputElement>(".skin-try-seek");
    const at = total ? a.currentTime / total : 0;
    seek.value = String(at);
    seek.style.setProperty("--pct", `${at * 100}%`);
  }

  // ── input ─────────────────────────────────────────────────────────────

  private act(name: string | undefined): void {
    const s = this.current;
    if (this.still && (name === "play" || name === "map")) return;
    switch (name) {
      case "prev": return this.step(-1);
      case "next": return this.step(1);
      case "play": return player.toggle();
      case "map": return this.nextMap();
      case "close": return this.close();
      case "get": return void getSkin(s, true);
      case "open": return void this.openFile();
      case "file": return void getSkin(s, false);
      case "page": return openPage(skinPage(s.slug));
      case "save": {
        const added = toggleSkinCollection({ slug: s.slug, name: s.name, creator: s.creator, preview: s.preview });
        this.syncSaved();
        this.changed(s);
        toast(added ? t("Added to your skin collection") : t("Removed from your skin collection"), { kind: "success" });
      }
    }
  }

  private readonly onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const onButton = (e.target as Element).closest?.("button");
    const act = { Escape: "close", ArrowLeft: "prev", ArrowRight: "next", r: "map", R: "map", " ": onButton ? undefined : "play" }[e.key];
    if (e.key === "Tab") return this.trap(e);
    // the page underneath and the player have shortcuts on the same keys
    e.stopImmediatePropagation();
    if (!act || (e.repeat && act !== "prev" && act !== "next")) return;
    e.preventDefault();
    this.act(act);
  };

  private trap(e: KeyboardEvent): void {
    const all = [...this.el.querySelectorAll<HTMLElement>("button, input")].filter((b) => b.offsetParent);
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey ? i > 0 : i >= 0 && i < all.length - 1) return;
    e.preventDefault();
    all[e.shiftKey ? all.length - 1 : 0].focus();
  }

  private bind(): void {
    window.addEventListener("keydown", this.onKey, true);
    this.offs.push(() => window.removeEventListener("keydown", this.onKey, true));
    this.el.addEventListener("click", (e) => {
      if (e.target === this.el) return this.close();
      if ((e.target as Element).closest("[data-skin-get]")) return this.act("get");
      const ruleset = (e.target as Element).closest<HTMLElement>("[data-ruleset]")?.dataset.ruleset;
      if (ruleset !== undefined) return this.turnTo(Number(ruleset));
      this.act((e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act);
    });
    this.$(".skin-try-pieces").addEventListener("load", (e) => {
      const img = e.target as HTMLImageElement;
      if (!seen(img)) img.parentElement!.remove();
    }, true);
    this.$(".skin-try-seek").addEventListener("input", (e) => {
      player.seek(+(e.target as HTMLInputElement).value);
      this.seconds = -1;
    });
    const playing = () => this.el.classList.toggle("playing", player.playing);
    playing();
    this.offs.push(player.bus.on("track", () => this.onTrack()), player.bus.on("state", (on) => {
      playing();
      // the song is over: the next map
      if (!on && player.audio.ended && this.started && !this.still) this.nextMap();
    }));
  }

  close(now = false): void {
    if (this.closed) return;
    this.closed = true;
    open = null;
    cancelAnimationFrame(this.raf);
    this.offs.forEach((f) => f());
    hitsounds.setActive(false);
    hitsounds.clear();
    if (this.started) player.resume(this.before);
    if (now) this.el.remove();
    else closeAnimated(this.el);
    this.focused?.focus?.({ preventScroll: true });
  }
}
