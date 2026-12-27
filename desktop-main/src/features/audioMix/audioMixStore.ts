import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type AudioMixMode = "off" | "crossfade" | "smooth" | "auto" | "ai";

export type TransitionEffect = "auto" | "bass" | "echo" | "none";

export interface AudioMixState {
  mode: AudioMixMode;
  effect: TransitionEffect;
  outgoingMs: number;
  incomingMs: number;
  echoDelayMs: number;
  echoFeedback: number;
  echoWet: number;
  setMode: (mode: AudioMixMode) => void;
  setEffect: (effect: TransitionEffect) => void;
  setOutgoingMs: (value: number) => void;
  setIncomingMs: (value: number) => void;
  setEchoDelayMs: (value: number) => void;
  setEchoFeedback: (value: number) => void;
  setEchoWet: (value: number) => void;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const useAudioMixStore = create<AudioMixState>()(
  persist(
    (set) => ({
      mode: "off",
      effect: "auto",
      outgoingMs: 7000,
      incomingMs: 0,
      echoDelayMs: 280,
      echoFeedback: 0.28,
      echoWet: 0.2,
      setMode: (mode) => set({ mode }),
      setEffect: (effect) => set({ effect }),
      setOutgoingMs: (outgoingMs) =>
        set({ outgoingMs: clamp(Math.round(outgoingMs), 1000, 20000) }),
      setIncomingMs: (incomingMs) =>
        set({ incomingMs: clamp(Math.round(incomingMs), 0, 30000) }),
      setEchoDelayMs: (echoDelayMs) =>
        set({ echoDelayMs: clamp(Math.round(echoDelayMs), 80, 900) }),
      setEchoFeedback: (echoFeedback) =>
        set({ echoFeedback: clamp(echoFeedback, 0, 0.75) }),
      setEchoWet: (echoWet) => set({ echoWet: clamp(echoWet, 0, 0.8) }),
    }),
    {
      name: "liner-audio-mix-v1",
      storage: createJSONStorage(() => localStorage),
      partialize: ({
        mode,
        effect,
        outgoingMs,
        incomingMs,
        echoDelayMs,
        echoFeedback,
        echoWet,
      }) => ({
        mode,
        effect,
        outgoingMs,
        incomingMs,
        echoDelayMs,
        echoFeedback,
        echoWet,
      }),
    },
  ),
);
