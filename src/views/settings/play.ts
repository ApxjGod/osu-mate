/* play.ts: what osu!mate does while one plays osu!: with tosu, a heart rate monitor, Discord and Windows. */
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, isLinux, isTauri } from "../../lib/api";
import { esc } from "../../lib/format";
import { heart, type HeartDevice } from "../../lib/heart";
import { t } from "../../lib/i18n";
import { store } from "../../lib/store";
import { follow } from "../../lib/tosu-follow";
import { icon } from "../../ui/icons";
import { button, failed, good, missing, type Page, path } from "./rows";

/** ms between looks at tosu and Discord, which come and go */
const LOOK = 3000;

export function playPage(page: Page): void {
  page.switch("scoreAuto", t("Show the score after a play"), t("When you pass a map in osu!lazer, osu!mate opens its score: where the accuracy went, the timing, the replay. Only while osu!mate isn't the window in front; otherwise it offers it."));
  const looks = [tosuRows(page)];
  heartRow(page);
  page.switch("breakReminder", t("Break reminder"), t("After an hour without a pause, a short message when your accuracy starts to drop."), { missing: true });
  page.switch("notifications", t("Windows notifications"), t("For finished downloads, reached goals and changes in your rank, while osu!mate isn't the window in front."));
  page.switch("tray", t("Keep running in the tray"), t("Closing the window leaves osu!mate next to the clock. Right-click the icon there to quit."));
  looks.push(discordRows(page));
  const timer = setInterval(() => looks.forEach((look) => void look()), LOOK);
  page.until(() => clearInterval(timer));
}

// ── tosu: it reads what osu! is doing ──

function tosuRows(page: Page): () => Promise<void> {
  page.switch("followOsu", t("Follow osu!"), t("With tosu (tosu.app) running next to osu!, osu!mate plays along with what osu! plays, without sound. The visualizer opens when you start a map, and a pass in osu!lazer opens its score."), { changed: () => void draw() });
  const tosu = page.row("tosu");
  const select = page.switch("followSelect", t("Song select on this screen"), t("While you pick a map in osu!, osu!mate shows it here: its patterns, dan, your best, and stars and pp at the mods you picked. Only while you're in the library, on home or on a map's page, so it doesn't pull you out of anything else."));
  const start = page.switch("tosuAutostart", t("Start tosu with osu!"), t("When osu! runs and tosu doesn't, osu!mate starts it in the background."));

  const choose = async (): Promise<void> => {
    const file = await open({ title: t("Where is tosu?"), filters: isLinux ? [] : [{ name: "tosu", extensions: ["exe"] }] });
    if (typeof file === "string") store.settings = await api.setTosuPath(file);
    await draw();
  };
  const run = async (): Promise<void> => {
    await api.startTosu();
    setTimeout(() => void draw(), 1500);
  };
  const draw = async (): Promise<void> => {
    for (const row of [tosu, select, start]) row.show(store.prefs.followOsu);
    if (!store.prefs.followOsu) return;
    const status = isTauri ? await api.tosuStatus().catch(() => null) : { running: follow.connected, path: null };
    if (!status) return;
    const running = status.running || follow.connected;
    const where = status.path ? `<br>${path(esc(status.path))}` : "";
    const about = running
      ? `${good(t("Running"))}${follow.connected ? ` · ${t("osu!mate hears it")}` : ""}${where}`
      : status.path
        ? `${t("Not running. It starts with osu! when that's on below, or start it now.")}${where}`
        : t("Not found. tosu is a free app that reads osu! while it runs, made for stream overlays. Get it from tosu.app, unzip it anywhere and pick tosu.exe here; osu!mate remembers it.");
    const controls = [button(status.path ? t("Change") : t("Pick tosu.exe"), choose, { picture: "folder" })];
    if (!running) controls.unshift(status.path ? button(t("Start"), run, { picture: "play" }) : button(t("Get tosu"), () => openUrl("https://tosu.app"), { kind: "ghost", picture: "external" }));
    tosu.set({ about, controls });
  };
  page.until(follow.bus.on("status", () => void draw()));
  void draw();
  return draw;
}

// ── the pulse ──

/** How well it's heard, from dBm. */
const strength = (rssi: number): string => (rssi >= -60 ? t("strong") : rssi >= -75 ? t("good") : t("weak"));

function pulse(): string {
  if (heart.bpm !== null) return `${icon("heart-fill")}<b class="num">${heart.bpm}</b> bpm`;
  return heart.last?.contact === false ? t("Not touching skin") : t("No pulse yet");
}

function heartRow(page: Page): void {
  const row = page.row(t("Heart rate monitor"));
  const below = document.createElement("div");
  row.text.append(below);
  /** what a search found; null: there was none, or one was chosen */
  let found: HeartDevice[] | null = null;
  let problem = "";
  let searching = false;

  const search = async (): Promise<void> => {
    searching = true;
    problem = "";
    draw();
    try {
      found = await api.heartScan();
    } catch (error) {
      found = null;
      problem = asApiError(error).message;
    }
    searching = false;
    draw();
  };
  const use = (device: HeartDevice): void => {
    found = null;
    void heart.use(device).catch(failed);
    draw();
  };
  const forget = async (): Promise<void> => {
    found = null;
    await heart.forget().catch(() => {});
    draw();
  };

  const about = (): string => {
    const { state, name: called, battery, message } = heart.status;
    const chosen = store.prefs.heart;
    const name = esc(called ?? chosen?.name ?? "");
    if (!chosen?.id) return t("A Bluetooth chest strap or watch that shares your pulse, like Moofit's, Polar's or Garmin's. osu!mate keeps your pulse with every try at a map and shows it after the play and in History. The live overlay can show it too.");
    if (state === "on") return [good(t("Connected")), name, `<span class="heart-now">${pulse()}</span>`, battery !== null && t("Battery {n} %", { n: battery })].filter(Boolean).join(" · ");
    if (state === "lost") return `${t("{name} isn't there right now. osu!mate keeps trying.", { name })}${message ? `<br>${path(esc(message))}` : ""}`;
    return t("Connecting to {name}…", { name });
  };
  const list = (): HTMLElement[] => {
    if (!problem && found?.length) {
      return found.map((device) => {
        const one = button(`${esc(device.name)}${device.rssi === null ? "" : ` <small>${strength(device.rssi)}</small>`}`, () => use(device), { picture: "heart" });
        one.classList.add("heart-device");
        return one;
      });
    }
    if (!problem && !found) return [];
    const note = document.createElement("p");
    note.innerHTML = problem ? missing(esc(problem)) : t("Nothing found. Is it on and worn? A strap shares its pulse with one app at a time, so close its own app on your phone first.");
    return [note];
  };
  const draw = (): void => {
    const chosen = !!store.prefs.heart?.id;
    row.set({
      about: about(),
      controls: [
        button(searching ? t("Searching…") : chosen ? t("Another device") : t("Search"), search, { picture: "search", off: searching }),
        ...(chosen ? [button(t("Remove"), forget, { kind: "ghost" })] : []),
      ],
    });
    below.className = "heart-found";
    below.replaceChildren(...list());
  };
  page.until(heart.bus.on("status", draw));
  page.until(heart.bus.on("reading", () => {
    const now = row.el.querySelector(".heart-now");
    if (now) now.innerHTML = pulse();
  }));
  draw();
}

// ── Discord ──

function discordRows(page: Page): () => Promise<void> {
  const about = t("Needs Discord desktop and tosu (tosu.app) running for osu! activity; Follow osu! can stay off. Shows your map with its cover, accuracy, combo, pp and timer as you play, plus chart patterns, dan and links. Without osu!, it shows osu!mate's music. Turn off osu!'s own Discord status to avoid duplicates.");
  const row = page.switch("discord", t("Discord status"), about, { changed: () => void draw() });
  const beat = page.switch("discordPulse", t("Pulse in Discord"), t("Your pulse in the status too, while a heart rate monitor is connected."));
  const draw = async (): Promise<void> => {
    beat.show(store.prefs.discord);
    const status = !store.prefs.discord ? null : isTauri ? await api.discordStatus().catch(() => null) : { configured: true, connected: false };
    const now = !status ? "" : !status.configured ? t("Not in this build yet.") : status.connected ? good(t("Discord hears it")) : t("Discord isn't open (or nothing is shown yet).");
    row.set({ about: now ? `${about}<br>${now}` : about });
  };
  void draw();
  return draw;
}
