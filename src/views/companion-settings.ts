/* companion-settings.ts — Settings › Companion: the small window over the game, what's in it and
 * how it behaves (lib/companion). Every change shows in the open window at once. */
import { api, asApiError } from "../lib/api";
import { companionPrefs, cornerOf, DEFAULT_COMPANION, GOAL_KINDS, type CompanionPart, type CompanionPrefs, type Corner, type GoalKind } from "../lib/companion";
import { openCompanionWindow, setCompanion } from "../lib/companion-feed";
import { t } from "../lib/i18n";
import { events, setPrefs, store } from "../lib/store";
import { attachSegIndicator, toast } from "../ui/controls";

const parts = (): [CompanionPart, string, string][] => [
  ["stats", t("Session numbers"), t("Plays, time, accuracy and new bests.")],
  ["last", t("Last play"), t("Cover, grade, stars, pp, misses and combo, and how it compares to your best.")],
  ["trend", t("Accuracy line"), t("Your accuracy over the last plays, and whether the newest five went better.")],
  ["gains", t("pp and XP"), t("About what the session adds to your pp, and your level.")],
  ["goal", t("Today's goal"), t("How far you are with the goal set below.")],
  ["daily", t("Today's challenge"), t("The daily challenge from Training.")],
  ["next", t("Play next"), t("One map at a time, with buttons to open it in osu!, keep it for later or get another.")],
  ["pool", t("Pool"), t("A collection to work through, ticked off as you pass its maps.")],
  ["recent", t("Plays before"), t("Your last few plays. Only in the full size.")],
  ["now", t("Map being played"), t("Its name at the top while you play. Only when the window stays visible then.")],
];

const row = (title: string, desc: string, control: string, attrs = ""): string => `
  <div class="setting-row"${attrs}>
    <div class="setting-text"><div class="setting-title">${title}</div>${desc ? `<div class="setting-desc">${desc}</div>` : ""}</div>
    ${control}
  </div>`;
const toggle = (key: string, label: string, on: boolean): string => `<input type="checkbox" role="switch" data-cmp="${key}" aria-label="${label}" ${on ? "checked" : ""} />`;
const seg = (key: string, now: string, options: [string, string][]): string =>
  `<div class="seg-pill" data-cmp-seg="${key}">${options.map(([v, label]) => `<button type="button" data-cv="${v}" class="${v === now ? "active" : ""}">${label}</button>`).join("")}</div>`;
const range = (key: string, label: string, min: number, max: number, v: number): string => `
  <div class="setting-range">
    <input type="range" data-cmp-range="${key}" min="${min}" max="${max}" step="5" value="${v}" style="--pct:${((v - min) / (max - min)) * 100}%" aria-label="${label}" />
    <b class="num">${v}%</b>
  </div>`;
const number = (key: string, label: string, v: number, min: number, max: number, step: number): string =>
  `<input class="input cmp-set-num num" type="number" data-cmp-num="${key}" min="${min}" max="${max}" step="${step}" value="${v}" aria-label="${label}" />`;

/** Fills `host`; returns what undoes it. */
export function mountCompanion(host: HTMLElement): () => void {
  const now = (): CompanionPrefs => companionPrefs(store.prefs);

  const render = (): void => {
    const p = now();
    const pct = (v: number) => Math.round(v * 100);
    const kind = GOAL_KINDS[p.goal.kind];
    host.innerHTML = `
      ${row(t("Companion window"), t("A small window on top of the game. It shows over osu!lazer in borderless or windowed mode, not in fullscreen."), toggle("open", t("Companion window"), store.prefs.companion))}
      <div class="label-caps settings-sub">${t("What it shows")}</div>
      ${row(t("Size"), t("Small is a single line. Full adds hit counts and your last few plays."), seg("size", p.size, [["mini", t("Small")], ["normal", t("Normal")], ["full", t("Full")]]))}
      ${parts().map(([id, title, desc]) => row(title, desc, toggle(`part:${id}`, title, p.parts[id]), ` data-part${p.size === "mini" ? " data-off" : ""}`)).join("")}
      <div class="label-caps settings-sub">${t("Goal and suggestions")}</div>
      ${row(t("Goal for a day"), t("Maps passed, minutes played or XP. It starts again at midnight."), `<div class="setting-actions">${number("goal", t("Goal for a day"), p.goal.n, kind.step, kind.max, kind.step)}${seg("goal", p.goal.kind, [["maps", t("maps")], ["minutes", t("minutes")], ["xp", "XP"]])}</div>`)}
      ${row(t("Suggest maps from"), t("Practice maps are the ones found last in Skills."), seg("next", p.next, [["level", t("Your level")], ["later", t("Play later")], ["practice", t("Practice maps")]]))}
      <div class="label-caps settings-sub">${t("While you play")}</div>
      ${row(t("Hide during a map"), t("Gone when a map starts, back when you leave it. Windows only."), toggle("hide", t("Hide during a map"), p.hide))}
      ${row(t("Click through it"), t("With the cursor over it, it fades and clicks reach the game. Hold Ctrl to click the window itself."), toggle("through", t("Click through it"), p.through))}
      ${row(t("Break reminder in the companion"), t("A quiet note after playing without a pause for this many minutes, or when your accuracy keeps dropping."), `<div class="setting-actions">${number("breakAfter", t("Minutes"), p.breakAfter, 15, 300, 5)}${toggle("breaks", t("Break reminder in the companion"), p.breaks)}</div>`)}
      <div class="label-caps settings-sub">${t("Look")}</div>
      ${row(t("Corner"), t("You can also drag it anywhere by its top. It stays there."), seg("corner", p.at ? "" : p.corner, [["tl", t("Top left")], ["tr", t("Top right")], ["bl", t("Bottom left")], ["br", t("Bottom right")]]))}
      ${row(t("Visibility"), t("Lower lets more of the game show through."), range("opacity", t("Visibility"), 30, 100, pct(p.opacity)))}
      ${row(t("Zoom"), "", range("scale", t("Zoom"), 80, 160, pct(p.scale)))}
      ${row(t("Animate new plays"), t("A play slides in, and a new best shines."), toggle("motion", t("Animate new plays"), p.motion))}
      ${row(t("Start over"), t("Everything here back to how it was at first."), `<button class="btn btn-sm" type="button" data-cmp-reset>${t("Reset")}</button>`)}`;
    host.querySelectorAll<HTMLElement>(".seg-pill").forEach((el) => attachSegIndicator(el));
  };

  const place = (corner: Corner): void => {
    setCompanion({ corner, at: null });
    const { right, bottom } = cornerOf(corner);
    void api.placeCompanion(right, bottom);
  };

  const onClick = (e: Event): void => {
    const target = e.target as Element;
    if (target.closest("[data-cmp-reset]")) {
      setCompanion(DEFAULT_COMPANION);
      place(DEFAULT_COMPANION.corner);
      return render();
    }
    const b = target.closest<HTMLElement>("[data-cv]");
    if (!b) return;
    const v = b.dataset.cv!;
    switch (b.parentElement!.dataset.cmpSeg) {
      case "size": setCompanion({ size: v as CompanionPrefs["size"] }); break;
      case "next": setCompanion({ next: v as CompanionPrefs["next"] }); break;
      case "corner": place(v as Corner); break;
      case "goal": {
        if (v === now().goal.kind) return;
        const g = GOAL_KINDS[v as GoalKind];
        setCompanion({ goal: { kind: v as GoalKind, n: g.n } });
        const input = host.querySelector<HTMLInputElement>('[data-cmp-num="goal"]')!;
        Object.assign(input, { min: g.step, max: g.max, step: g.step, value: g.n });
      }
    }
    b.parentElement!.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b));
    host.querySelectorAll("[data-part]").forEach((x) => x.toggleAttribute("data-off", now().size === "mini"));
  };

  const onChange = (e: Event): void => {
    const input = e.target as HTMLInputElement;
    const key = input.dataset.cmp;
    if (key === "open") {
      setPrefs({ companion: input.checked });
      void (input.checked ? openCompanionWindow() : api.closeCompanion()).catch((err) => toast(asApiError(err).message, { kind: "danger" }));
    } else if (key?.startsWith("part:")) setCompanion({ parts: { ...now().parts, [key.slice(5)]: input.checked } });
    else if (key) setCompanion({ [key]: input.checked } as Partial<CompanionPrefs>);
    const n = input.dataset.cmpNum;
    if (!n) return;
    const v = Math.round(Math.min(+input.max, Math.max(+input.min, Number(input.value) || +input.min)));
    input.value = String(v);
    setCompanion(n === "goal" ? { goal: { ...now().goal, n: v } } : { breakAfter: v });
  };

  const onInput = (e: Event): void => {
    const input = e.target as HTMLInputElement;
    const key = input.dataset.cmpRange;
    if (!key) return;
    input.parentElement!.querySelector("b")!.textContent = `${input.value}%`;
    setCompanion({ [key]: +input.value / 100 } as Partial<CompanionPrefs>);
  };

  host.addEventListener("click", onClick);
  host.addEventListener("change", onChange);
  host.addEventListener("input", onInput);
  render();
  // changed in the window itself (its size, where it is, closed)
  let last = JSON.stringify([now().size, now().next, now().at, store.prefs.companion]);
  return events.on("prefs", (p) => {
    if (!("companion" in p) && !("companionWindow" in p)) return;
    const key = JSON.stringify([now().size, now().next, now().at, store.prefs.companion]);
    if (key !== last && !host.contains(document.activeElement)) render();
    last = key;
  });
}
