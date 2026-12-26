/* obs.ts: what osu!mate does in OBS (docs/OBS.md): it changes the scene with what osu! shows, and saves OBS's
 * replay buffer after a play that was worth it. What's going on in osu! comes from tosu. */
import { invoke } from "@tauri-apps/api/core";
import { api, asApiError } from "../../lib/api";
import type { Attempt } from "../../lib/attempts";
import { t } from "../../lib/i18n";
import { better } from "../../lib/obs-parts";
import { clipName, clipReason, type ClipReason, SceneRules, sceneOf } from "../../lib/obs-rules";
import { ObsSocket } from "../../lib/obs-ws";
import { Emitter, events, store } from "../../lib/store";
import { STATE } from "../../lib/tosu";
import { follow } from "../../lib/tosu-follow";
import { toast } from "../../ui/controls";
import { clipSaved, rowOf } from "./feed";

/** OBS's own port, if none is given */
const PORT = 4455;
/** ms the clip goes on after the play's end */
const AFTERWARDS = 3000;
/** ms between looks at what osu! shows; once it is closed nothing else would tell */
const LOOK = 250;

export const obs = new ObsSocket(() => invoke<string | null>("obs_password_get").catch(() => null));
export const obsEvents = new Emitter<{ scenes: string[]; scene: string | null; replay: boolean }>();

/** What OBS has and does. */
const there = { scenes: [] as string[], scene: null as string | null, replay: false, recording: false };
export const obsScenes = (): string[] => there.scenes;
export const replayBufferOn = (): boolean => there.replay;

const wanted = () => store.prefs.obs;
const failed = (error: unknown, before = ""): void => void toast(`${before} ${asApiError(error).message}`.trim(), { kind: "danger" });

// ── what OBS has ──

const isActive = (what: "ReplayBuffer" | "Record"): Promise<boolean> =>
  obs.request<{ outputActive?: boolean }>(`Get${what}Status`).then(({ outputActive }) => outputActive === true, () => false);

function has(news: Partial<typeof there>): void {
  Object.assign(there, news);
  if (news.scenes) obsEvents.emit("scenes", there.scenes);
  if (news.scene !== undefined) obsEvents.emit("scene", there.scene);
  if (news.replay !== undefined) obsEvents.emit("replay", there.replay);
}

async function look(): Promise<void> {
  interface List { currentProgramSceneName?: string; scenes?: { sceneName: string; sceneIndex: number }[] }
  const [list, replay, recording] = await Promise.all([obs.request<List>("GetSceneList").catch(() => null), isActive("ReplayBuffer"), isActive("Record")]);
  // the lowest one has the first number
  const scenes = list?.scenes?.sort((a, b) => b.sceneIndex - a.sceneIndex).map(({ sceneName }) => sceneName);
  has({ replay, recording, ...(list && { scenes: scenes ?? [], scene: list.currentProgramSceneName ?? null }) });
}

type Said = Record<string, unknown>;
const HEARD: Record<string, (data: Said) => void> = {
  CurrentProgramSceneChanged: ({ sceneName }) => has({ scene: typeof sceneName === "string" ? sceneName : null }),
  SceneListChanged: () => void look(),
  SceneCreated: () => void look(),
  SceneRemoved: () => void look(),
  SceneNameChanged: () => void look(),
  ReplayBufferStateChanged: ({ outputActive }) => has({ replay: outputActive === true }),
  RecordStateChanged: ({ outputActive }) => has({ recording: outputActive === true }),
  ReplayBufferSaved: ({ savedReplayPath }) => void saved(typeof savedReplayPath === "string" ? savedReplayPath : ""),
};

// ── scenes ──

const rules = new SceneRules();
function changeScene(): void {
  const scenes = wanted()?.scenes;
  if (!scenes?.on || !obs.on || !store.prefs.followOsu) return;
  const sceneName = rules.decide(sceneOf(follow.latest), performance.now(), there.scene, scenes);
  if (sceneName) obs.request("SetCurrentProgramScene", { sceneName }).catch((error) => console.warn("[obs] scene", asApiError(error).message));
}

// ── clips ──

type Occasion = ClipReason | "test";
const OCCASIONS: Record<Occasion, string> = { fc: t("Full combo"), best: t("New best"), close: t("Close pass"), test: t("Test") };

/** the least health of the try that's on, of 1 */
let lowest = { md5: "", hits: 0, health: 1 };
/** the name for the next clip OBS saves */
let name: string | null = null;
let clipped = 0;

function watchHealth(): void {
  const { latest } = follow;
  if (!latest || latest.state !== STATE.play) return;
  const { md5, play: { health, hits, failed: over } } = latest;
  if (health === null) return;
  // from the start again: that's another try
  if (md5 !== lowest.md5 || hits < lowest.hits) lowest = { md5, hits, health: 1 };
  lowest.hits = hits;
  if (hits && !over) lowest.health = Math.min(lowest.health, health / 100);
}

async function judge(play: Attempt): Promise<void> {
  const clips = wanted()?.clips;
  if (!clips?.on || !obs.on || play.outcome !== "pass" || play.started === clipped) return;
  const { md5, misses, started } = play;
  const leastHealth = lowest.md5 === md5 ? lowest.health : null;
  const before = (await api.attemptsForMap(md5, 500).catch((): Attempt[] => [])).filter((one) => one.started < started);
  const passes = before.filter(({ outcome }) => outcome === "pass");
  const lastPass = Math.max(0, ...passes.map((one) => one.started));
  const reason = clipReason({
    pass: true, misses, leastHealth,
    newBest: passes.length > 0 && passes.every((one) => better(play, one)),
    failsBefore: before.filter((one) => one.outcome === "fail" && one.started > lastPass).length,
  }, clips);
  if (!reason || started === clipped) return;
  clipped = started;
  await clip(md5, reason);
}

async function clip(md5: string, occasion: Occasion): Promise<void> {
  const test = occasion === "test";
  if (!there.replay) has({ replay: await isActive("ReplayBuffer") });
  if (!there.replay) {
    const start = (): void => void obs.request("StartReplayBuffer").catch(failed);
    return void toast(test ? t("The replay buffer is off in OBS.") : t("There'd be a clip of that now if OBS's replay buffer was on."), { kind: "danger", timeout: 9000, action: { label: t("Start it"), run: start } });
  }
  const { rename, marker } = wanted().clips;
  const { latest } = follow;
  const row = md5 ? await rowOf(md5) : null;
  const [title, version] = row ? [row.set.title, row.map.version] : latest && latest.md5 === md5 ? [latest.title, latest.version] : ["osu!mate", ""];
  const word = OCCASIONS[occasion];
  if (marker && there.recording && !test) {
    // OBS can only do that in some kinds of files
    obs.request("CreateRecordChapter", { chapterName: `${word}: ${title}${version && ` [${version}]`}` }).catch(() => {});
  }
  setTimeout(() => {
    name = rename ? clipName(title, version, word, new Date()) : null;
    obs.request("SaveReplayBuffer").catch((error) => {
      name = null;
      failed(error, t("The clip wasn't saved."));
    });
  }, test ? 0 : AFTERWARDS);
}

/** OBS wrote it. */
async function saved(path: string): Promise<void> {
  const called = name;
  name = null;
  const file = path && called ? await invoke<string>("rename_clip", { path, name: called }).catch(() => path) : path;
  clipSaved();
  const show = { label: t("Show in folder"), run: () => void invoke("reveal_clip", { path: file }).catch(failed) };
  toast(t("Clip saved"), { kind: "success", timeout: 7000, action: file ? show : undefined });
}

export function testClip(): void {
  if (obs.on) void clip(follow.latest?.md5 ?? "", "test");
  else toast(t("osu!mate isn't connected to OBS."), { kind: "danger" });
}

// ── the connection ──

/** OBS on this PC; the window can't reach any other. */
const address = (): string | null => (wanted()?.connect ? `ws://127.0.0.1:${wanted().port || PORT}` : null);

/** It's kept encrypted by Rust; "" for none. */
export const setObsPassword = (password: string): Promise<void> =>
  invoke<void>("obs_password_set", { password: password || null }).then(() => obs.use(address()));

export function initObsControl(): void {
  let [linked, scenes] = [null as string | null, ""];
  const settle = (): void => {
    if (linked !== address()) obs.use((linked = address()));
    const now = JSON.stringify(wanted()?.scenes);
    if (now !== scenes) rules.reset();
    scenes = now;
  };
  settle();
  events.on("prefs", settle);
  obs.bus.on("state", ({ kind }) => {
    rules.reset();
    if (kind === "on") void look();
    else has({ scenes: [], scene: null, replay: false, recording: false });
  });
  obs.bus.on("event", ({ type, data }) => HEARD[type]?.(data));
  follow.bus.on("tosu", watchHealth);
  follow.bus.on("attempt", (play) => void judge(play));
  setInterval(changeScene, LOOK);
}
