/* challenge-friend.ts — your best on a map as a link a friend can paste into osu!mate. Apart from the
 * Friends page, since every map's menu has it. */
import { challengeLink } from "../lib/challenge";
import { pct } from "../lib/format";
import { historyNow, mapIndexOf } from "../lib/history";
import { store } from "../lib/store";
import { toast } from "../ui/controls";
import { t } from "../lib/i18n";

export function challengeFriend(mapId: string): void {
  const map = store.snap?.maps[mapIndexOf(mapId) ?? -1];
  const best = historyNow()?.plays.filter((p) => p.map === mapId && !p.failed).sort((a, b) => b.acc - a.acc)[0];
  if (!map?.onlineId || !best) return void toast(t("Pass this map first, then you can send your score as a challenge."));
  const mods = (best.mods ?? []).filter((m) => m !== "CL" && m.length === 2);
  const link = challengeLink({ beatmap: map.onlineId, acc: best.acc, mods, from: historyNow()?.player?.name ?? "" });
  void navigator.clipboard.writeText(link).then(() => toast(t("Challenge link copied ({acc}{mods})", { acc: pct(best.acc), mods: mods.length ? ` ${mods.join("")}` : "" }), { kind: "success" }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
}
