/* skin-tryout.ts — a community skin on the playfield: autoplay through a random osu! map from the
 * library, drawn and sounding in the skin's own pieces (src-tauri/src/skin_preview.rs). The song
 * goes on while you step from skin to skin. What was playing before comes back when it closes. */
import { api, asApiError, skinPreviewUrl, thumbUrl, type SkinPreview } from "../lib/api";
import { skinCollection, toggleSkinCollection } from "../lib/browse-memory";
import { loadChart } from "../lib/charts";
import { displayArtist, displayTitle, duration, esc, num, srChip } from "../lib/format";
import { hitsounds } from "../lib/hitsounds";
import { t } from "../lib/i18n";
import { loadPreviewSkin, loadSkinList, NO_SKINS, previewSounds, type LoadedSkin } from "../lib/skin/skins";
import { SongClock } from "../lib/song-clock";
import { store } from "../lib/store";
import type { ChartData, SkinList } from "../lib/types";
import { player } from "../player";
import { closeAnimated, toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { getSkin, openPage, skinButton, skinPage } from "../ui/skin-get";
import { OsuPlayfield } from "../ui/osu/playfield";
import { createOsuRenderer } from "../ui/osu/renderers";

export interface CommunitySkin {
  slug: string;
  name: string;
  creator: string;
  preview?: string;
  uses?: number;
  modes?: string[];
  /** false: the site has none of its pieces */
  playable?: boolean;
}

/** what a map to try a skin on should be like; anything else only when there's none */
const LENGTH = [45_000, 360_000];
const STARS = [2.5, 6.5];

/** pieces asked for ahead, so stepping to the next skin doesn't wait */
const ahead = new Map<string, Promise<SkinPreview>>();
function pieces(s: CommunitySkin): Promise<SkinPreview> {
  let p = ahead.get(s.slug);
  if (!p) {
    p = api.skinPreview(s.slug);
    p.catch(() => ahead.delete(s.slug));
    ahead.set(s.slug, p);
  }
  return p;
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

/** A difficulty to try a skin on, not the one playing if there's another. */
export function randomMap(): number | null {
  const snap = store.snap;
  if (!snap) return null;
  const all = snap.maps.flatMap((m, i) => (m.mode === 0 && !m.hidden && (m.audio ?? snap.sets[m.set].audio) && i !== player.now?.map ? [i] : []));
  const good = all.filter((i) => {
    const m = snap.maps[i];
    return m.length >= LENGTH[0] && m.length <= LENGTH[1] && m.sr >= STARS[0] && m.sr <= STARS[1];
  });
  const from = good.length ? good : all;
  if (from.length) return from[Math.floor(Math.random() * from.length)];
  const now = player.now?.map;
  return now !== undefined && snap.maps[now].mode === 0 ? now : null;
}

let open: SkinTryout | null = null;

/** Opens the skin at `at`; the arrows step through `skins`. `changed` runs when one is saved or shown. */
export function openSkinTryout(skins: CommunitySkin[], at: number, changed: (s: CommunitySkin) => void): void {
  open?.close(true);
  open = new SkinTryout(skins, at, changed);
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
  private field: OsuPlayfield | null = null;
  private raf = 0;
  private skinJob = 0;
  private fieldJob = 0;
  private closed = false;

  constructor(
    private readonly skins: CommunitySkin[],
    private at: number,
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
    this.nextMap();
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

  private step(by: number): void {
    this.at = (this.at + by + this.skins.length) % this.skins.length;
    this.showSkin();
  }

  private showSkin(): void {
    const s = this.current;
    const job = ++this.skinJob;
    this.$("#skin-try-name").textContent = s.name;
    this.$(".skin-try-sub").textContent = [s.creator && t("by {creator}", { creator: s.creator }), s.modes?.join(" · "), s.uses ? `${num(s.uses)} ${t("uses")}` : ""].filter(Boolean).join("  ·  ");
    this.syncSaved();
    this.$(".skin-try-get").innerHTML = skinButton(s.slug, " btn-primary");
    this.changed(s);
    this.note(t("Getting the skin…"), true);
    this.$(".skin-try-pieces").innerHTML = "";
    const load = async () => {
      this.list = await loadSkinList().catch(() => this.list);
      if (s.playable === false) return null;
      const p = await pieces(s);
      return { p, skin: await loadPreviewSkin(s, p, this.list) };
    };
    load().then(
      (got) => {
        if (job !== this.skinJob || this.closed) return;
        this.skin = got?.skin ?? null;
        if (!got) return this.showPicture();
        const own = new Map(got.p.files.map(([name, file]) => [name.replace(/(@2x)?\.\w+$/, ""), file]));
        this.$(".skin-try-pieces").innerHTML = PIECES.filter((n) => own.has(n))
          .map((n) => `<span data-tip="${n}"><img src="${skinPreviewUrl(s.slug, own.get(n)!)}" alt="${n}" crossorigin="anonymous" /></span>`)
          .join("");
        void this.build();
        for (const by of [1, -1]) {
          const near = this.skins[(this.at + by + this.skins.length) % this.skins.length];
          if (near.playable) void pieces(near).catch(() => {});
        }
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

  /** No pieces: the site's picture of it, and why it doesn't play. */
  private showPicture(why = t("This skin has no pieces to play with yet. Its page has more pictures.")): void {
    this.field = null;
    hitsounds.setActive(false);
    const img = this.current.preview;
    const c = this.$<HTMLCanvasElement>("canvas");
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    this.note(why, false, img);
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
    const mi = randomMap();
    if (mi === null) return this.note(t("Your library has no osu! maps to try it on."));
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
    if (!snap || !now) return;
    const m = snap.maps[now.map];
    if (m.mode !== 0) return this.nextMap();
    if (this.mapIdx === now.map && this.data) return;
    this.mapIdx = now.map;
    this.data = null;
    this.field = null;
    const set = snap.sets[m.set];
    const unicode = store.prefs.unicode;
    const song = this.$(".skin-try-song");
    song.querySelector("b")!.textContent = `${displayArtist(set, unicode)} — ${displayTitle(set, unicode)}`;
    song.querySelector("span")!.innerHTML = `${srChip(m.sr)} ${esc(m.version)}`;
    const bg = this.$<HTMLImageElement>(".skin-try-bg");
    const art = m.bg ?? set.bg;
    bg.hidden = !art;
    if (art) bg.src = thumbUrl(art, 1280);
    loadChart(m.id).then(
      (d) => {
        if (this.closed || this.mapIdx !== now.map) return;
        this.data = d;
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
    try {
      const renderer = await createOsuRenderer(skin, this.list, data);
      if (job !== this.fieldJob || this.closed || this.skin !== skin) return;
      if (this.field?.data === data) this.field.setRenderer(renderer);
      else this.field = new OsuPlayfield(this.$<HTMLCanvasElement>("canvas"), data, renderer);
      this.note("");
      hitsounds.setActive(true);
      await hitsounds.load(mapId, previewSounds(skin, this.list), skin.entry.id);
    } catch (e) {
      console.warn("[skin] preview", skin.entry.name, e);
      if (job === this.fieldJob && !this.closed) this.showPicture();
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
    switch (name) {
      case "prev": return this.step(-1);
      case "next": return this.step(1);
      case "play": return player.toggle();
      case "map": return this.nextMap();
      case "close": return this.close();
      case "get": return void getSkin(s, true);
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
      if (!on && player.audio.ended) this.nextMap();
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
    player.resume(this.before);
    if (now) this.el.remove();
    else closeAnimated(this.el);
    this.focused?.focus?.({ preventScroll: true });
  }
}
