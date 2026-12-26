/* eq.ts: the song on its way to the speakers. It goes through two analysers, so the visualizer can see it,
 * and only then gets as loud as it should be. Other sounds that belong to it, like hitsounds, use the same
 * way and the same clock.
 *
 * The browser wants a click before it plays anything this way, so it's all set up when it's first needed. */
import { player } from "../player";

interface Way {
  ctx: AudioContext;
  /** hears low notes well (85 ms at once) */
  long: AnalyserNode;
  /** is quick (43 ms) */
  short: AnalyserNode;
}
let way: Way | undefined;

function lay(): Way {
  const ctx = new AudioContext();
  const analyser = (fftSize: number): AnalyserNode => new AnalyserNode(ctx, { fftSize, smoothingTimeConstant: 0 });
  const [long, short, volume] = [analyser(4096), analyser(2048), new GainNode(ctx)];
  ctx.createMediaElementSource(player.audio).connect(long).connect(short).connect(volume).connect(ctx.destination);
  player.useGain(volume);
  return { ctx, long, short };
}

/** Has the song go that way from now on. False if the browser can't do that. */
export function startAnalyser(): boolean {
  try {
    way ??= lay();
  } catch (error) {
    console.warn("[eq]", error);
    return false;
  }
  if (way.ctx.state === "suspended") void way.ctx.resume();
  return true;
}

export const audioContext = (): AudioContext | null => (startAnalyser() ? way!.ctx : null);
/** Null as long as the song doesn't go through them. */
export const analysers = (): Way | null => (way?.ctx.state === "running" ? way : null);
/** Seconds until a sound that's played now is heard. */
export const outputLatency = (): number => (way?.ctx.outputLatency || 0) + (way?.ctx.baseLatency || 0);
