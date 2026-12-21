/**
 * CG-36 (D-467): the chimes of the restaurant's screens (the kitchen display, the customers' order board), made in the
 * browser with the Web Audio API as the till's sounds are (lib/pos/pos-sounds.ts): a few short tones each, no audio
 * file shipped. Client code only.
 *
 * A browser lets a page make sound only once a person has touched it: until then its audio context stays suspended.
 * The screens say "Turn sound on" while it is (`screenSoundState` is `locked`), and the first tap anywhere, or that
 * button, starts it (`unlockScreenSound`). A browser without Web Audio is `unsupported`: the screens stay silent.
 */

export type ScreenChime = "ticket" | "urgent" | "overdue" | "ready";
export type ScreenSoundState = "unsupported" | "locked" | "on";

interface Tone {
  frequency: number;
  /** Seconds. */
  duration: number;
  type: OscillatorType;
  /** Seconds after the chime starts. */
  at: number;
  /** Peak gain, 0 to 1. */
  gain: number;
}

const CHIMES: Readonly<Record<ScreenChime, readonly Tone[]>> = {
  // A new ticket: two notes up.
  ticket: [
    { frequency: 659, duration: 0.14, type: "sine", at: 0, gain: 0.28 },
    { frequency: 880, duration: 0.22, type: "sine", at: 0.13, gain: 0.28 },
  ],
  // A rush or a re-fire: three quick high notes, the last higher.
  urgent: [
    { frequency: 988, duration: 0.09, type: "triangle", at: 0, gain: 0.3 },
    { frequency: 988, duration: 0.09, type: "triangle", at: 0.13, gain: 0.3 },
    { frequency: 1319, duration: 0.18, type: "triangle", at: 0.26, gain: 0.3 },
  ],
  // A ticket turned overdue: two low notes down, rougher, so it is not taken for a new ticket.
  overdue: [
    { frequency: 523, duration: 0.24, type: "square", at: 0, gain: 0.12 },
    { frequency: 392, duration: 0.34, type: "square", at: 0.26, gain: 0.12 },
  ],
  // An order ready, on the customers' board: a bell, high then low.
  ready: [
    { frequency: 1047, duration: 0.4, type: "sine", at: 0, gain: 0.3 },
    { frequency: 784, duration: 0.6, type: "sine", at: 0.32, gain: 0.3 },
  ],
};

type AudioContextConstructor = new () => AudioContext;

let context: AudioContext | null = null;
const listeners = new Set<() => void>();

function constructorOf(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as { AudioContext?: AudioContextConstructor; webkitAudioContext?: AudioContextConstructor };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** The page's one audio context, made on first need (it may start running at once, or wait for a tap). */
function contextOf(): AudioContext | null {
  if (context) return context;
  const Constructor = constructorOf();
  if (!Constructor) return null;
  try {
    context = new Constructor();
  } catch {
    return null;
  }
  context.addEventListener?.("statechange", changed);
  return context;
}

/** Whether this page can make sound now. */
export function screenSoundState(): ScreenSoundState {
  if (!constructorOf()) return "unsupported";
  return context?.state === "running" ? "on" : "locked";
}

export function subscribeScreenSound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Makes the audio context now: a page a person already touched starts sound at once. */
export function prepareScreenSound(): void {
  if (contextOf()) changed();
}

/** Starts sound from a person's tap (the browser's rule); answers whether it is on. */
export async function unlockScreenSound(): Promise<boolean> {
  const audio = contextOf();
  if (!audio) return false;
  if (audio.state !== "running") {
    try {
      await audio.resume();
    } catch {
      // Still locked: the screen keeps offering "Turn sound on".
    }
  }
  changed();
  return audio.state === "running";
}

/** Plays a chime when sound is on; answers whether it played. `volume` scales it (0 to 1). */
export function playScreenChime(kind: ScreenChime, volume = 1): boolean {
  const audio = context;
  if (!audio || audio.state !== "running") return false;
  try {
    const start = audio.currentTime;
    for (const tone of CHIMES[kind]) {
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.type = tone.type;
      oscillator.frequency.setValueAtTime(tone.frequency, start + tone.at);
      gain.gain.setValueAtTime(Math.max(0.0001, tone.gain * Math.min(1, Math.max(0, volume))), start + tone.at);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.at + tone.duration);
      oscillator.start(start + tone.at);
      oscillator.stop(start + tone.at + tone.duration);
    }
    return true;
  } catch {
    return false;
  }
}

/** Closes the page's audio context (a screen leaving for good; a test starting afresh). */
export function closeScreenSound(): void {
  const audio = context;
  context = null;
  if (audio) {
    audio.removeEventListener?.("statechange", changed);
    void audio.close?.().catch(() => undefined);
  }
  changed();
}
