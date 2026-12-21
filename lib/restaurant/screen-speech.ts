/**
 * CG-36 (D-467): the customers' order board says "Order 42 is ready" aloud, in the screen's language, through the
 * browser's own speech (no voice service, nothing sent anywhere). Client code only.
 *
 * A browser speaks with the voices its device has. One for the screen's language is chosen; when the device has voices
 * but none for that language, the board stays silent rather than read the words in another language's voice. The
 * voices arrive late in some browsers: until they are known, the language alone is set and the browser chooses.
 */

export type VoiceAnswer = { kind: "unsupported" } | { kind: "unknown" } | { kind: "missing" } | { kind: "found"; voice: SpeechSynthesisVoice };

function speech(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function" ? window.speechSynthesis : null;
}

/** The device's voice for `locale` ("am", "en"): its own language first (am-ET), then any of it. */
export function voiceFor(locale: string): VoiceAnswer {
  const synth = speech();
  if (!synth) return { kind: "unsupported" };
  const voices = synth.getVoices();
  if (voices.length === 0) return { kind: "unknown" };
  const wanted = locale.toLowerCase();
  const match = voices.find((voice) => voice.lang.toLowerCase().replace("_", "-") === wanted) ?? voices.find((voice) => voice.lang.toLowerCase().replace("_", "-").split("-")[0] === wanted.split("-")[0]);
  return match ? { kind: "found", voice: match } : { kind: "missing" };
}

/** Says `text` in `locale`, after anything already being said; answers whether it was asked to. */
export function speakInLanguage(text: string, locale: string): boolean {
  const synth = speech();
  if (!synth) return false;
  const answer = voiceFor(locale);
  if (answer.kind === "missing") return false;
  try {
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = answer.kind === "found" ? answer.voice.lang : locale;
    if (answer.kind === "found") utterance.voice = answer.voice;
    utterance.rate = 0.95;
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/** Calls `listener` when the device's voices become known (some browsers load them after the page). */
export function onVoicesChanged(listener: () => void): () => void {
  const synth = speech();
  if (!synth?.addEventListener) return () => undefined;
  synth.addEventListener("voiceschanged", listener);
  return () => synth.removeEventListener("voiceschanged", listener);
}
