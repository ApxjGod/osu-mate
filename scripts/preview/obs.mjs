// OBS's websocket (version 5), as far as osu!mate uses it (views/obs-control.ts), to try scenes and clips without
// OBS:
//   node scripts/preview/obs.mjs [port] [--password <word>] [--no-replay]
// Everything it's asked is printed.
import { createHash, randomBytes } from "node:crypto";
import { serve } from "./socket.mjs";

const options = process.argv.slice(2);
const port = Number(options[0]) || 4455;
const password = options.includes("--password") ? options[options.indexOf("--password") + 1] : null;

const scenes = ["Song select", "Gameplay", "Results", "Just chatting", "BRB"];
let scene = "Just chatting";
let replay = !options.includes("--no-replay");
let clips = 0;

const known = new Set();
const tell = (eventType, eventData) => setTimeout(() => known.forEach((client) => client.send({ op: 5, d: { eventType, eventIntent: 0, eventData } })), 100);
const wrong = (code, comment) => {
  throw { code, comment };
};

const requests = {
  GetVersion: () => ({ obsVersion: "31.0.0", obsWebSocketVersion: "5.5.0", rpcVersion: 1 }),
  GetSceneList: () => ({ currentProgramSceneName: scene, currentPreviewSceneName: null, scenes: scenes.toReversed().map((sceneName, sceneIndex) => ({ sceneName, sceneIndex })) }),
  SetCurrentProgramScene({ sceneName }) {
    if (!scenes.includes(sceneName)) wrong(600, "There's no such scene.");
    scene = sceneName;
    tell("CurrentProgramSceneChanged", { sceneName });
  },
  GetReplayBufferStatus: () => ({ outputActive: replay }),
  StartReplayBuffer() {
    replay = true;
    tell("ReplayBufferStateChanged", { outputActive: true, outputState: "OBS_WEBSOCKET_OUTPUT_STARTED" });
  },
  SaveReplayBuffer() {
    if (!replay) wrong(501, "The replay buffer isn't on.");
    tell("ReplayBufferSaved", { savedReplayPath: `C:/Videos/Replay ${++clips}.mkv` });
  },
  GetRecordStatus: () => ({ outputActive: false }),
  CreateRecordChapter: () => {},
};

function answer(type, data = {}) {
  try {
    const responseData = (requests[type] ?? (() => wrong(204, `${type} isn't known here.`)))(data) ?? {};
    return { requestStatus: { result: true, code: 100 }, responseData };
  } catch ({ code = 500, comment }) {
    return { requestStatus: { result: false, code, comment } };
  }
}

const hash = (text) => createHash("sha256").update(text).digest("base64");

serve(port, "", (client) => {
  const [salt, challenge] = [randomBytes(32).toString("base64"), randomBytes(32).toString("base64")];
  client.send({ op: 0, d: { obsWebSocketVersion: "5.5.0", rpcVersion: 1, ...(password && { authentication: { challenge, salt } }) } });
  return ({ op, d }) => {
    if (op === 1) {
      if (password && d.authentication !== hash(hash(password + salt) + challenge)) return client.close(4009, "Authentication failed.");
      known.add(client);
      client.send({ op: 2, d: { negotiatedRpcVersion: 1 } });
    } else if (op === 6) {
      const { requestType, requestId, requestData } = d;
      const said = answer(requestType, requestData);
      console.log(requestType, requestData ?? "", said.requestStatus.comment ?? "");
      client.send({ op: 7, d: { requestType, requestId, ...said } });
    }
  };
});
