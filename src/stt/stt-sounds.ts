// Short synthesized dictation cues; no audio files ship with the app.
// Start rises a fifth, stop mirrors it, done resolves up to the octave.
export type DictationCue = "start" | "stop" | "done";

// [frequency Hz, offset s, decay s] per note.
const CUES: Record<DictationCue, [number, number, number][]> = {
  start: [
    [659.25, 0, 0.2],
    [987.77, 0.075, 0.3],
  ],
  stop: [
    [987.77, 0, 0.2],
    [659.25, 0.075, 0.3],
  ],
  done: [
    [987.77, 0, 0.22],
    [1318.51, 0.09, 0.55],
  ],
};
// [frequency ratio, level, share of the decay]: a quiet, fast-fading octave
// partial gives the sine a soft glass/mallet tone.
const PARTIALS = [
  [1, 1, 1],
  [2, 0.12, 1 / 3],
] as const;
const VOLUME = 0.14;
// A fast transcription must not blur its "done" into the "stop" cue.
const MIN_GAP = 0.3;

let context: AudioContext | undefined;
let lastStart = 0;

/** Call from the user's gesture: WebKit only lets such a call start audio. */
export function primeDictationSounds() {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume();
  } catch {
    context = undefined;
  }
}

export function playDictationSound(cue: DictationCue) {
  if (!context) return;
  const at = Math.max(context.currentTime + 0.01, lastStart + MIN_GAP);
  lastStart = at;
  for (const [frequency, offset, decay] of CUES[cue])
    for (const [ratio, level, share] of PARTIALS) {
      const start = at + offset;
      const end = start + decay * share;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency * ratio;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(VOLUME * level, start + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(start);
      oscillator.stop(end + 0.02);
    }
}
