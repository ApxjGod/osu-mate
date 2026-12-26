/* help.ts: what the numbers on the Skills page mean. */
import { t } from "../../lib/i18n";
import { openDialog } from "../../ui/controls";

const PARTS: Record<"standard" | "mania", [string, string][]> = {
  standard: [
    [t("Map references"), t("osu!mate works out how much a map asks of each of the eleven skills. The scale comes from many reference maps: 20 is what's typical for 5 stars, if the map is about that skill at all.")],
    [t("Your skill"), t("For each skill your five best maps count. The better your accuracy, the fewer misses and the more slider parts you hit, the more of what the map asks for is yours. If you have fewer than five, the rest is zero.")],
    [t("Evidence quality"), t("A map only counts for a skill if there's enough of it in the map. How early or late your hits were isn't known, so Accuracy is an estimate. The scale can still change.")],
  ],
  mania: [
    [t("What a pass is worth"), t("MinaCalc from Etterna rates each osu!mania pass, by the map, its rate and what your accuracy would be in Etterna. Every skillset gets its own number.")],
    [t("Your skill"), t("As in Etterna, a skillset is made of many passes, where the best ones matter most. A single good one isn't enough. Overall is made of all seven skillsets.")],
    [t("What counts"), t("Fails don't count, and neither do passes with mods like Hold Off. Of every map the two best rates count, whether you used a mod or a rate edit.")],
    [t("Maps that don't count"), t("Vibro doesn't count: jacks and trills that are faster than any finger, which people don't really play. osu!mate finds them with the rules of mania-tracker and cuts them out, or leaves out the whole map if there's a lot. You can leave out maps, too, and passes far above your skill get a mark.")],
    [t("Practice next"), t("Maps a little above your best plays in your weakest skillsets, at a rate that gets them there.")],
  ],
};

export function openHelp(game: keyof typeof PARTS): void {
  openDialog({ title: t("How Skills work"), name: "skill-help", html: PARTS[game].map(([what, text]) => `<h3>${what}</h3><p>${text}</p>`).join("") });
}
