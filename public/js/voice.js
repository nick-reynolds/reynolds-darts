// The caller. Browsers only offer the voices installed on the device, so list
// the sensible English ones best first and leave out the novelty voices.
import { settings } from './store.js';

const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Eddy|Flo|Fred|Good News|Grandma|Grandpa|Jester|Junior|Kathy|Organ|Ralph|Reed|Rocko|Sandy|Shelley|Superstar|Trinoids|Whisper|Wobble|Zarvox)\b/;
const score = (v) =>
  (/premium|natural|neural/i.test(v.name) ? 40 : /enhanced|google|siri/i.test(v.name) ? 30 : 0) +
  (/en[-_]GB/i.test(v.lang) ? 12 : /en[-_](IE|AU)/i.test(v.lang) ? 6 : 0) + (/^(Daniel|Arthur|Jamie|Oliver)\b/.test(v.name) ? 3 : 0);

const synth = 'speechSynthesis' in window ? speechSynthesis : null;
export const voices = () => (synth?.getVoices() ?? [])
  .filter((v) => /^en([-_]|$)/i.test(v.lang) && !NOVELTY.test(v.name)).sort((a, b) => score(b) - score(a));
export const currentVoice = () => { const list = voices(); return list.find((v) => v.voiceURI === settings.voice) ?? list[0]; };
/** Some browsers load voices late. */
export const onVoices = (fn) => synth?.addEventListener?.('voiceschanged', fn, { once: true });

export const hush = () => synth?.cancel();
/** Say each phrase in turn, with a natural gap between them. */
export function say(...phrases) {
  if (!settings.caller || !synth) return;
  hush();
  const voice = currentVoice();
  for (const text of phrases) {
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? 'en-GB';
    synth.speak(u);
  }
}
