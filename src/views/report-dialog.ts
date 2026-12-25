/* report-dialog.ts — "Report a problem": what happened in the player's words, and what osu!mate adds
 * (lib/problem), all of it to read and change before it goes to GitHub or the clipboard. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { isTauri } from "../lib/api";
import { coachMode } from "../lib/coach";
import { esc, MODE_LABEL } from "../lib/format";
import { historyNow } from "../lib/history";
import { lang, t } from "../lib/i18n";
import { reportText } from "../lib/problem";
import { systemLines } from "../lib/report";
import { current } from "../lib/router";
import { store } from "../lib/store";
import { closeAnimated, toast } from "../ui/controls";

/** what fits into a link to GitHub */
const LINK_MAX = 5500;

export async function openReport(): Promise<void> {
  const p = store.prefs;
  const facts: [string, string][] = [
    ...(isTauri ? await systemLines() : []).map((l): [string, string] => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]),
    ["WebView", /Edg\/[\d.]+/.exec(navigator.userAgent)?.[0] ?? navigator.userAgent.slice(0, 120)],
    ["Page", current().name],
    ["Library", store.snap ? `${store.snap.sets.length} sets, ${store.snap.maps.length} difficulties` : "none"],
    ["Ruleset", MODE_LABEL[coachMode()]],
    ["Settings", `theme ${p.theme}, language ${lang}, online ${store.settings?.online ? "on" : "off"}${p.compact ? ", compact" : ""}`],
  ];
  const own = [historyNow()?.player?.name ?? "", store.prefs.twitch?.channel ?? "", ...(store.snap?.collections.map((c) => c.name).filter((n) => n.length > 5) ?? [])];
  const bd = document.createElement("div");
  bd.className = "modal-backdrop dialog-backdrop";
  bd.innerHTML = `<form class="modal-panel dialog report" role="dialog" aria-modal="true" aria-label="${t("Report a problem")}"><div class="dialog-title">${t("Report a problem")}</div>
    <div class="dialog-msg">${t("Nothing is sent from here. Your name, folders and addresses are taken out; read it through, then post it on GitHub, where everyone can see it.")}</div>
    <label>${t("What happened, and what did you expect?")}<textarea name="what" rows="4" maxlength="2000"></textarea></label>
    <label>${t("What osu!mate adds")}<textarea name="facts" rows="9" spellcheck="false">${esc(reportText(facts, own))}</textarea></label>
    <div class="dialog-actions"><button class="btn btn-ghost" type="button" data-act="close">${t("Close")}</button><button class="btn" type="button" data-act="copy">${t("Copy")}</button><button class="btn btn-primary" type="submit">${t("Open on GitHub")}</button></div></form>`;
  const form = bd.querySelector("form")!;
  const area = (n: string) => form.querySelector<HTMLTextAreaElement>(`[name=${n}]`)!.value.trim();
  const text = () => `${area("what")}\n\n---\n${area("facts")}`.trim();
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    closeAnimated(bd);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  const copy = () => navigator.clipboard.writeText(text()).then(() => toast(t("Report copied"), { kind: "success" }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
  bd.addEventListener("click", (e) => {
    const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "close" || e.target === bd) close();
    else if (act === "copy") void copy();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = (body: string) => `https://github.com/ApxjGod/osu-mate/issues/new?title=${encodeURIComponent(area("what").split("\n")[0].slice(0, 80))}&body=${encodeURIComponent(body)}`;
    let link = url(text());
    if (link.length > LINK_MAX) {
      // too long for a link: the clipboard has it
      void copy();
      link = url(t("(paste the report here)"));
    }
    void openUrl(link).then(close, (err) => toast(String(err), { kind: "danger" }));
  });
  document.body.appendChild(bd);
  form.querySelector("textarea")!.focus();
}
