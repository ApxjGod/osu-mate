/* main.ts: the pages for OBS (docs/OBS.md) are all this one: which it is stands in the address, as /obs/hud, or as
 * ?view=hud while developing. They speak the app's language and move as much as it does. */
import "../styles/tokens.css";
import "../styles/obs.css";
import { lang } from "../lib/i18n";
import { arrange } from "./arranged";
import { arranging, heard, listen, options } from "./link";
import { live } from "./live";

const PAGES: Record<string, () => Promise<{ start(root: HTMLElement): void }>> = {
  stage: () => import("./stage"),
  hud: () => import("./hud"),
  card: () => import("./card"),
  session: () => import("./session"),
};

heard.on("config", (config) => {
  if (!config) return;
  document.documentElement.classList.toggle("reduce-motion", config.reduceMotion);
  if (arranging) return;
  live.use(config.tosu);
  if (config.lang === lang) return;
  // texts are looked up once, so the page has to begin anew
  localStorage.setItem("osu-mate.lang", config.lang);
  location.reload();
});

const page = options.get("view") ?? /^\/obs\/(\w+)/.exec(location.pathname)?.[1] ?? "";
document.body.classList.toggle("arranging", arranging);
void PAGES[page]?.().then(({ start }) => {
  start(document.getElementById("obs")!);
  if (arranging) arrange();
  else listen();
});
