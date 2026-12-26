/* challenge-friend.ts — your best on a map as a link a friend can paste into osu!mate, kept on that
 * friend's page. Apart from the Friends page, since every map's menu has it. */
import { challengeLink, ownerOf } from "../lib/challenge";
import { pct } from "../lib/format";
import { historyNow, mapIndexOf } from "../lib/history";
import { keep, kept, type KeptChallenge } from "../lib/kept";
import { store } from "../lib/store";
import { openMenu, toast } from "../ui/controls";
import { t } from "../lib/i18n";

export const plainMods = (mods: readonly string[]): string[] => mods.filter((m) => m !== "CL" && m.length === 2);

/** Adds one, unless that friend's list has it. */
export function putChallenge(c: KeptChallenge): boolean {
  const list = kept("challenges");
  const friends = kept("friends");
  const owner = ownerOf(c, friends);
  const same = (x: KeptChallenge) => x.beatmap === c.beatmap && x.acc === c.acc && !x.sent === !c.sent && x.mods.join() === c.mods.join();
  if (list.some((x) => same(x) && ownerOf(x, friends) === owner && (owner !== null || x.from === c.from))) return false;
  keep("challenges", [c, ...list].slice(0, 300));
  return true;
}

/** Asks which friend it's for (`at`: where the menu goes), then copies the link. */
export function challengeFriend(mapId: string, at: Element | { x: number; y: number }): void {
  const map = store.snap?.maps[mapIndexOf(mapId) ?? -1];
  const best = historyNow()?.plays.filter((p) => p.map === mapId && !p.failed).sort((a, b) => b.acc - a.acc)[0];
  if (!map?.onlineId || !best) return void toast(t("Pass this map first, then you can send your score as a challenge."));
  const mods = plainMods(best.mods ?? []);
  const from = historyNow()?.player?.name ?? "";
  const beatmap = map.onlineId;
  const send = (friend?: { id: number; name: string }) => {
    if (friend) putChallenge({ from, friend: friend.id, sent: true, map: mapId, beatmap, title: `${store.snap!.sets[map.set].title} [${map.version}]`, mods, acc: Math.floor(best.acc * 10_000 + 1e-6) / 10_000, at: Date.now() });
    const what = { acc: pct(best.acc), mods: mods.length ? ` ${mods.join("")}` : "" };
    void navigator.clipboard.writeText(challengeLink({ beatmap, acc: best.acc, mods, from })).then(
      () => toast(friend ? t("It's on {name}'s page now, and the link to send is copied ({acc}{mods})", { ...what, name: friend.name }) : t("Challenge link copied ({acc}{mods})", what), { kind: "success", timeout: 5000 }),
      () => toast(t("Couldn't access the clipboard"), { kind: "danger" }),
    );
  };
  const friends = kept("friends");
  if (!friends.length) return send();
  openMenu(at, [
    { group: t("Who is it for?") },
    ...friends.map((f) => ({ label: f.name, icon: "user" as const, action: () => send(f) })),
    "sep",
    { label: t("Only copy the link"), icon: "link", action: () => send() },
  ]);
}
