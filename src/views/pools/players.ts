/* players.ts: the Players tab: how everybody did in this pool's matches by kind of slot, and what they pick and ban. */
import { esc, pct } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { choices, matchesOf, strengths } from "../../lib/matches";
import type { Pool } from "../../lib/pools";
import { codeTag, emptyHtml, stateIn } from "./words";

/** A row for everybody and a column for every kind of slot; `cell` shows one, `total` all of them together. */
function table<Value extends object>(kinds: string[], rows: [string, Map<string, Value>][], none: Value, cell: (value: Value) => string, className: string): string {
  const total = (by: Map<string, Value>): Value => {
    const all = { ...none } as Record<string, number>;
    for (const value of by.values()) for (const [what, count] of Object.entries(value)) all[what] += count as number;
    return all as Value;
  };
  const td = (value: Value | undefined, more = ""): string => `<td class="${value ? more : "ps-none"}">${value ? cell(value) : "–"}</td>`;
  return `
    <div class="player-strengths ${className}"><table>
      <thead><tr><th></th>${kinds.map((kind) => `<th>${codeTag(kind)}</th>`).join("")}<th>${t("All")}</th></tr></thead>
      <tbody>${rows.map(([name, by]) => `<tr><th scope="row">${esc(name)}</th>${kinds.map((kind) => td(by.get(kind))).join("")}${td(total(by), "ps-all")}</tr>`).join("")}</tbody>
    </table></div>`;
}

export function playersHtml(pool: Pool): string {
  const played = matchesOf(pool.id).map((match) => ({ match, pool, state: stateIn(pool, match) }));
  const did = strengths(played);
  const chose = choices(played);
  if (!did.size && !chose.size) return emptyHtml("user", t("Nobody has played yet"), t("Once there are games in this pool's matches, it shows here who wins which kind of slot."));
  const kinds = pool.categories.map(({ code }) => code);
  const games = (by: Map<string, { played: number }>): number => [...by.values()].reduce((sum, one) => sum + one.played, 0);
  const byName = (a: [string, unknown], b: [string, unknown]): number => a[0].localeCompare(b[0]);
  const section = (title: string, about: string, content: string): string => `<section class="section"><h2 class="section-title">${title}</h2><p class="chart-note">${about}</p>${content}</section>`;
  return [
    did.size ? section(t("Wins"), t("Maps won out of those played, and the average accuracy."), table(kinds, [...did].sort((a, b) => games(b[1]) - games(a[1]) || byName(a, b)), { played: 0, won: 0, acc: 0 },
      ({ played: all, won, acc }) => `<b class="num" style="--w:${won / all}">${won}/${all}</b><small class="num">${pct(acc / all)}</small>`, "")) : "",
    chose.size ? section(t("Picks and bans"), t("What everybody likes to play, and what they'd rather not meet."), table(kinds, [...chose].sort(byName), { picks: 0, bans: 0 },
      ({ picks, bans }) => `${picks ? `<b class="num">${tn(picks, "{n} pick", "{n} picks")}</b>` : ""}${bans ? `<small class="num">${tn(bans, "{n} ban", "{n} bans")}</small>` : ""}`, "player-choices")) : "",
  ].join("");
}
