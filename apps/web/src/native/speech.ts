import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeApp } from './platform';

// One voice for Gaffer, wherever Chabuka is open. Browsers have speechSynthesis; the WebView inside the Android app does
// not, so there it is the phone's own text-to-speech through the ChabukaSpeech plugin. App versions from before that
// plugin have no voice at all: Gaffer still listens, and answers in writing.

interface SpeechPlugin {
  speak(opts: { text: string; rate: number; pitch: number }): Promise<void>;
  cancel(): Promise<void>;
}

const Speech = registerPlugin<SpeechPlugin>('ChabukaSpeech');

/** Set when the phone turns out to have no voice installed. */
let phoneIsMute = false;
let preferred: SpeechSynthesisVoice | null | undefined;

const nativeVoice = (): boolean => !phoneIsMute && isNativeApp() && Capacitor.isPluginAvailable('ChabukaSpeech');
const browserVoice = (): SpeechSynthesis | undefined => (typeof window === 'undefined' ? undefined : window.speechSynthesis);

export const canSpeak = (): boolean => nativeVoice() || !!browserVoice();

/** Says one piece. Resolves when it has been said, was cut off, or could not be said. */
export function sayAloud(text: string, how: { rate?: number; pitch?: number } = {}): Promise<void> {
  const rate = how.rate ?? 1;
  const pitch = how.pitch ?? 1;
  if (nativeVoice()) {
    return Speech.speak({ text, rate, pitch }).catch(() => {
      phoneIsMute = true;
    });
  }
  const synth = browserVoice();
  if (!synth) return Promise.resolve();
  if (!preferred) {
    const voices = synth.getVoices();
    preferred =
      voices.find((v) => v.lang.toLowerCase().startsWith('en') && /natural|online|google/i.test(v.name)) ??
      voices.find((v) => v.lang.toLowerCase().startsWith('en')) ??
      null;
  }
  const utter = new SpeechSynthesisUtterance(text);
  if (preferred) utter.voice = preferred;
  utter.rate = rate;
  utter.pitch = pitch;
  return new Promise((resolve) => {
    utter.onend = () => resolve();
    utter.onerror = () => resolve();
    synth.speak(utter);
  });
}

export function hush(): void {
  if (nativeVoice()) void Speech.cancel().catch(() => undefined);
  browserVoice()?.cancel();
}
