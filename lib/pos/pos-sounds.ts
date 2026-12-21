/**
 * POS sound effects through the Web Audio API (main-app's lib/pos/pos-sounds.ts):
 * standard terminal sounds synthesised in the browser, no audio files. Settings →
 * POS → Sounds (M2) switches each on and sets the volume; its preview buttons
 * call `previewPOSSound`.
 */
import type { PosSoundKey, PosSoundSettings } from "@/lib/settings/sections/pos";

export type POSSoundType = PosSoundKey;

let audioContext: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!audioContext) audioContext = new AudioContext();
  // Resume if suspended (browsers require user interaction).
  if (audioContext.state === "suspended") void audioContext.resume();
  return audioContext;
}

function playTone(frequency: number, duration: number, volume: number, type: OscillatorType = "sine", startDelay = 0) {
  const ctx = getAudioContext();
  const oscillator = ctx.createOscillator();
  const gainNode = ctx.createGain();
  oscillator.connect(gainNode);
  gainNode.connect(ctx.destination);
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, ctx.currentTime + startDelay);
  const normalizedVolume = (volume / 100) * 0.3;
  gainNode.gain.setValueAtTime(normalizedVolume, ctx.currentTime + startDelay);
  gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startDelay + duration);
  oscillator.start(ctx.currentTime + startDelay);
  oscillator.stop(ctx.currentTime + startDelay + duration);
}

const soundPlayers: Record<POSSoundType, (volume: number) => void> = {
  addToCart: (volume) => {
    playTone(880, 0.08, volume, "sine", 0);
    playTone(1100, 0.08, volume, "sine", 0.06);
  },
  orderComplete: (volume) => {
    playTone(523, 0.15, volume, "sine", 0);
    playTone(659, 0.15, volume, "sine", 0.12);
    playTone(784, 0.15, volume, "sine", 0.24);
    playTone(1047, 0.25, volume, "sine", 0.36);
  },
  payment: (volume) => {
    playTone(660, 0.1, volume, "sine", 0);
    playTone(880, 0.15, volume, "sine", 0.1);
  },
  error: (volume) => {
    playTone(300, 0.15, volume, "square", 0);
    playTone(250, 0.2, volume, "square", 0.18);
  },
};

let currentSettings: PosSoundSettings = { enabled: true, volume: 50, addToCart: true, orderComplete: true, payment: true, error: true };

/** Configure POS sound settings; called when the till's settings load. */
export function configurePOSSounds(settings: PosSoundSettings) {
  currentSettings = { ...settings };
}

/** Play a POS sound effect if enabled in settings. */
export function playPOSSound(type: POSSoundType) {
  if (!currentSettings.enabled || !currentSettings[type] || currentSettings.volume <= 0) return;
  if (typeof window === "undefined") return;
  try {
    soundPlayers[type](currentSettings.volume);
  } catch {
    // Web Audio API not available: silently fail.
  }
}

/** Preview a sound at a specific volume (Settings → POS). */
export function previewPOSSound(type: POSSoundType, volume: number) {
  if (typeof window === "undefined") return;
  try {
    soundPlayers[type](volume);
  } catch {
    // silently fail
  }
}
