/* session.ts: the session card (/obs/session), for a break or the end of a stream: how long it was, how it went,
 * every try as a bar as high as it got, the best plays and the map that wouldn't work. It builds itself up when the
 * scene it's in comes on.
 *
 * In the address: `bg=cover` for the best play's picture behind it, out of focus. */
import { esc, pct } from "../lib/format";
import { lang, t, tn } from "../lib/i18n";
import type { ObsSession, ObsSessionPlay } from "../lib/obs-parts";
import { injectIconSprite } from "../ui/icons";
import { Digits } from "./digits";
import { artUrl, heard, options, parts } from "./link";
import { colourFrom, news, rankNamed } from "./shared";

const COUNTS = { tries: t("Tries"), passes: t("Passes"), fails: t("Fails"), left: t("Left early"), clips: t("Clips") };
type Count = keyof typeof COUNTS;
const MINUTE = 60_000;

export function lengthOf(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  const m = minutes % 60;
  return minutes < 60 ? t("{m} min", { m }) : t("{h} h {m} min", { h: (minutes - m) / 60, m });
}

const cover = (bg: string | null): string => (bg ? `<img alt="" src="${artUrl(bg, 640)}">` : "");

function playHtml({ title, version, bg, rank, accuracy, pp, best, fc }: ObsSessionPlay, i: number): string {
  const grade = rankNamed(rank);
  const marks = [best && `<mark class="new">${t("New best")}</mark>`, fc && "<mark>FC</mark>"].filter(Boolean).join("");
  return `<article style="--i:${i}">${cover(bg)}<div><p>${marks}</p><h3>${esc(title)}</h3><span>${esc(version)}</span></div>
    <footer>${grade ? `<b style="color:${grade.color}">${grade.label}</b>` : ""}${pct(accuracy)}${pp === null ? "" : `<em>${Math.round(pp)} pp</em>`}</footer></article>`;
}

function costlyHtml({ title, version, bg, tries, fails, minutes, passed }: NonNullable<ObsSession["costly"]>): string {
  return `<article class="costly" style="--i:3">${cover(bg)}<div><p><mark class="${passed ? "new" : ""}">${passed ? t("Passed in the end") : t("Not passed yet")}</mark></p><h3>${esc(title)}</h3><span>${esc(version)}</span></div>
    <footer>${[tn(tries, "{n} try", "{n} tries"), tn(fails, "{n} fail", "{n} fails"), lengthOf(minutes * MINUTE)].map((words) => `<span>${words}</span>`).join("")}</footer></article>`;
}

/** A bar for each try, with a gap where another map begins. */
const barsHtml = ({ line }: ObsSession): string => line.map(({ outcome, got, md5 }, i) =>
  `<i class="${outcome}${i && line[i - 1].md5 !== md5 ? " other" : ""}" style="--got:${Math.max(0.05, Math.min(1, got)).toFixed(3)}"></i>`).join("");

export function start(root: HTMLElement): void {
  injectIconSprite();
  root.innerHTML = `${options.get("bg") === "cover" ? `<div class="behind"></div>` : ""}
    <main class="session">
      <header><p>${t("This session")}</p><h1 data-is="length"></h1><span data-is="since"></span></header>
      <div class="ring" data-is="ring"><b data-is="rate"></b><span>${t("Passes")}</span></div>
      <ul>${Object.entries(COUNTS).map(([name, label], i) => `<li data-count="${name}" style="--i:${i}"><b></b><span>${label}</span></li>`).join("")}</ul>
      <div class="tries" data-is="tries"></div>
      <section class="best"><h2>${t("Best plays")}</h2><div data-is="best"></div></section>
      <section class="cost"><h2>${t("Cost the most")}</h2><div data-is="costly"></div></section>
      <p class="nothing">${t("Nothing played yet")}</p>
    </main>`;
  const card = root.querySelector<HTMLElement>(".session")!;
  const is = (name: string): HTMLElement => card.querySelector(`[data-is="${name}"]`)!;
  const counters = (Object.keys(COUNTS) as Count[]).map((name) => {
    const li = card.querySelector<HTMLElement>(`[data-count="${name}"]`)!;
    const digits = new Digits();
    li.firstElementChild!.append(digits.el);
    return { name, li, digits };
  });
  const others = news();

  const clock = (): void => void (is("length").textContent = parts.session ? lengthOf(Date.now() - parts.session.start) : "");
  function show(session: ObsSession | null): void {
    clock();
    card.classList.toggle("empty", !session?.tries);
    if (!session) return;
    is("since").textContent = t("since {time}", { time: new Date(session.start).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" }) });
    const rate = session.tries ? session.passes / session.tries : 0;
    is("rate").textContent = pct(rate, 0);
    is("ring").style.setProperty("--rate", rate.toFixed(3));
    for (const { name, li, digits } of counters) {
      digits.show(session[name]);
      li.hidden = name === "clips" && !session.clips;
    }
    is("tries").innerHTML = barsHtml(session);
    // the pictures would load again each time
    const { top, costly } = session;
    if (!others(JSON.stringify([top, costly]))) return;
    is("best").innerHTML = top.map(playHtml).join("") || `<p class="none">${t("No pass yet")}</p>`;
    is("costly").innerHTML = costly ? costlyHtml(costly) : "";
    card.classList.toggle("easy", !costly);
    const picture = top[0]?.bg ?? costly?.bg ?? null;
    void colourFrom(picture);
    root.querySelector<HTMLElement>(".behind")?.style.setProperty("background-image", picture ? `url("${artUrl(picture, 640)}")` : "none");
  }

  function build(): void {
    card.classList.remove("in");
    for (const { digits } of counters) digits.show(0, false);
    void card.offsetWidth;
    card.classList.add("in");
    counters.forEach(({ name, digits }, i) => setTimeout(() => digits.show(parts.session?.[name] ?? 0), 450 + 90 * i));
  }
  heard.on("session", show);
  heard.on("cue", (cue) => cue?.kind === "session" && build());
  // OBS says so when the scene is on
  addEventListener("obsSourceActiveChanged", (event) => (event as CustomEvent<{ active: boolean }>).detail.active && build());
  setInterval(clock, MINUTE / 2);
  show(parts.session);
  setTimeout(build, 300);
}
