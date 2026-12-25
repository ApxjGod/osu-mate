/* German. Keys are the English texts as the code writes them (src/lib/i18n.ts); counts as
 * "one|other". One file per part of the app, merged here.
 *
 * Words: du (never Sie); Set/Sets, Beatmap, Schwierigkeitsgrad (difficulty), Sammlung
 * (collection), Bibliothek (library), Score/Scores, Plays, Ranked/Loved/Qualifiziert/Friedhof
 * as on osu!'s German site. Keep osu!'s own names (osu!lazer, osu!stable, osu!mania …). */
import { common } from "./de/common";
import { shell } from "./de/shell";
import { settings } from "./de/settings";
import { player } from "./de/player";
import { collections } from "./de/collections";
import { menus } from "./de/menus";
import { home } from "./de/home";
import { deleting } from "./de/delete";
import { library } from "./de/library";
import { set } from "./de/set";
import { chart } from "./de/chart";
import { history } from "./de/history";
import { skills } from "./de/skills";
import { osuStandard } from "./de/osu-standard";
import { manage } from "./de/manage";
import { companion } from "./de/companion";
import { live } from "./de/live";
import { pools } from "./de/pools";
import { matches } from "./de/matches";
import { visualizer } from "./de/visualizer";
import { obs } from "./de/obs";
import { browse } from "./de/browse";
import { ppFarm } from "./de/pp-farm";
import { profile } from "./de/profile";
import { osuMate } from "./de/osu-mate";
import { training } from "./de/training";

/** what osu!mate's Rust side says, for fromRust() (apart: the code doesn't name these texts) */
export { rust } from "./de/rust";

export const de: Record<string, string> = { ...common, ...shell, ...settings, ...player, ...menus, ...collections, ...home, ...deleting, ...library, ...set, ...chart, ...history, ...skills, ...osuStandard, ...manage, ...live, ...companion, ...pools, ...matches, ...visualizer, ...obs, ...browse, ...ppFarm, ...profile, ...osuMate, ...training };
