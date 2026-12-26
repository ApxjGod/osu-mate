/* silence.ts: many songs begin with nothing at all. This finds where the sound starts. */

/** anything quieter isn't heard: −50 dB */
const QUIET = 0.003;
/** seconds: less than this isn't worth skipping, and a little before the sound is left as it is */
const WORTH = 0.3;
const BEFORE = 0.06;
/** about 15 seconds of an ordinary MP3 */
const LOOK_AT = 384 * 1024;

/** Seconds of silence that can be skipped. */
export function soundStart(channels: readonly Float32Array[], rate: number): number {
  const firsts = channels.map((samples) => samples.findIndex((sample) => Math.abs(sample) > QUIET)).filter((first) => first >= 0);
  const silent = firsts.length ? Math.min(...firsts) / rate : 0;
  return silent < WORTH ? 0 : silent - BEFORE;
}

const known = new Map<string, Promise<number>>();

/** The same for a file; 0 if it can't be read. */
export function leadingSilence(url: string): Promise<number> {
  const found = known.get(url) ?? listen(url).catch(() => 0);
  known.set(url, found);
  return found;
}

async function listen(url: string): Promise<number> {
  const response = await fetch(url, { headers: { Range: `bytes=0-${LOOK_AT - 1}` } });
  if (!response.ok) return 0;
  const sound = await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(await response.arrayBuffer());
  return soundStart(Array.from({ length: sound.numberOfChannels }, (_, channel) => sound.getChannelData(channel)), sound.sampleRate);
}
