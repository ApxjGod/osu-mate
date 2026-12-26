/* help.ts: what the numbers on the Skills page mean. */
import { t } from "../../lib/i18n";
import { openDialog } from "../../ui/controls";

const PARTS: Record<"standard" | "mania", [string, string][]> = {
  standard: [
    [t("Map references"), t("Each map is analysed for eleven skills. Reference maps in half-star steps align their requirements: a typical relevant demand at 5 stars corresponds to 20. A map does not need every skill equally.")],
    [t("Your skill"), t("Your best five different maps demonstrate each skill. Accuracy, misses and real slider results determine how much of a map's demand your play demonstrates. Missing demonstrations count as zero.")],
    [t("Evidence quality"), t("Very short patterns and maps with unreliable slider geometry do not provide reliable skill evidence. This scale is provisional; Accuracy uses an inferred timing estimate.")],
  ],
  mania: [
    [t("What a pass is worth"), t("Every osu!mania pass is rated with MinaCalc, Etterna's calculator: the map at the rate you played, for your accuracy as Etterna counts it. That gives a number per skillset.")],
    [t("Your skill"), t("A skillset blends your passes the way Etterna does. Your best count most, and it takes many good passes to get up there. Overall blends the seven skillsets.")],
    [t("What counts"), t("Passes only, without mods like Hold Off. A map counts with its two best rates, and rate edits count as the same map.")],
    [t("Maps that don't count"), t("osu!mate leaves out maps with parts no hand plays as written, like jacks or trills past a finger's speed (vibro), with mania-tracker's rules. If it's only a small part, it's cut out before rating. You can leave maps out yourself too, and a pass worth far more than your skill is marked.")],
    [t("Practice next"), t("Maps a little above your best plays in your weakest skillsets, at a rate that gets them there.")],
  ],
};

export function openHelp(game: keyof typeof PARTS): void {
  openDialog({ title: t("How Skills work"), name: "skill-help", html: PARTS[game].map(([what, text]) => `<h3>${what}</h3><p>${text}</p>`).join("") });
}
