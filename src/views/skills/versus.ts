/* versus.ts: the bar for comparing with another player: who, how far it is, and who it is then. */
import { progressShare, progressText, recentPlayers } from "../../lib/compare";
import { esc, num, pct } from "../../lib/format";
import { t } from "../../lib/i18n";
import { icon } from "../../ui/icons";
import type { Comparing } from "./game";

/** `asking`: for a name. */
export function versusHtml(now: Comparing | null, asking: boolean): string {
  if (now?.status === "loading") {
    return `
      <div class="versus-row"><span class="versus-who"><b>${t("Comparing with {name}", { name: esc(now.name) })}</b><span class="num">${esc(progressText(now.progress))}</span></span><button class="btn btn-sm" type="button" data-do="versus-end">${t("Stop")}</button></div>
      <div class="bar"><i style="width:${(progressShare(now.progress) * 100).toFixed(1)}%"></i></div>`;
  }
  if (now?.status === "ready" && !asking) {
    const { avatar, rank, pp, accuracy } = now.player;
    const facts = [rank ? `#${num(rank)}` : t("Unranked"), pp ? `${num(Math.round(pp))}pp` : "", accuracy ? pct(accuracy) : "", ...now.facts].filter(Boolean);
    return `
      <div class="versus-row">
        <span class="versus-face${avatar ? "" : " img-missing"}">${avatar ? `<img src="${esc(avatar)}" alt="" decoding="async">` : ""}</span>
        <span class="versus-who"><b>${t("Compared with {name}", { name: esc(now.name) })}</b><span class="num">${esc(facts.join(" · "))}</span></span>
        <button class="btn btn-sm btn-ghost" type="button" data-do="versus-ask">${t("Other player")}</button>
        <button class="icon-btn sm" type="button" data-do="versus-end" data-tip="${t("End the comparison")}" aria-label="${t("End the comparison")}">${icon("x")}</button>
      </div>`;
  }
  if (!asking && now?.status !== "error") return "";
  const recent = recentPlayers();
  return `
    <form class="versus-row"><input type="text" name="who" maxlength="32" spellcheck="false" autocomplete="off" placeholder="${t("osu! player name")}" aria-label="${t("osu! player name")}" value="${esc(now?.status === "error" ? now.name : "")}">
      <button class="btn btn-sm btn-primary" type="submit">${t("Compare")}</button><button class="btn btn-sm btn-ghost" type="button" data-do="versus-end">${t("Cancel")}</button></form>
    ${now?.status === "error" ? `<p class="versus-wrong">${icon("alert")}${esc(now.error)}</p>` : ""}
    ${recent.length ? `<div class="versus-recent"><span>${t("Recent")}</span>${recent.map((name) => `<button class="chip-toggle" type="button" data-do="versus-pick" data-name="${esc(name)}">${esc(name)}</button>`).join("")}</div>` : `<p class="chart-note">${t("Their plays come from osu!. Charts you don't have are read from the mirrors.")}</p>`}`;
}
