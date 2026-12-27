import type { Track } from "@/shared/types";
import { resolvePlaybackStream } from "@/features/player/engine/streamResolver";
import { playerEngine } from "@/features/player/engine/playerEngine";
import { playerRuntime } from "@/features/player/engine/playerRuntime";
import { pitchShifter } from "@/features/player/engine/pitchShifter";
import { usePlayerStore } from "@/features/player/store/playerStore";
import { useAudioMixStore, type AudioMixMode } from "./audioMixStore";
import { crossfadeGains } from "./mixMath";
import { beginDeckHandoff } from "./deckHandoff";

type Effect = "bass" | "echo" | "none";

interface PreparedDeck {
  track: Track;
  url: string;
  release?: () => void;
  objectUrl?: string;
  direct: boolean;
}

async function canRouteThroughWebAudio(
  url: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (url.startsWith("blob:") || url.startsWith("data:")) return true;
  if (!/^https?:\/\//i.test(url)) return false;
  if (new URL(url).origin === window.location.origin) return true;

  try {
    const response = await fetch(url, {
      method: "GET",
      mode: "cors",
      headers: { Range: "bytes=0-0" },
      signal,
    });
    void response.body?.cancel().catch(() => undefined);
    return response.ok || response.status === 206;
  } catch {
    return false;
  }
}

function nextQueuedTrack(
  queue: Track[],
  currentIndex: number,
  repeat: string,
): Track | null {
  for (let index = currentIndex + 1; index < queue.length; index += 1) {
    const track = queue[index];
    if (!track.unavailable) return track;
  }
  if (repeat === "all")
    return queue.find((track) => !track.unavailable) ?? null;
  return null;
}

function rms(
  analyser: AnalyserNode,
  buffer: Float32Array<ArrayBuffer>,
): number {
  analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (const sample of buffer) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, buffer.length));
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export class AudioMixEngine {
  private readonly webDeck = new Audio();
  private readonly directDeck = new Audio();
  private activeElement: HTMLAudioElement | null = null;
  private prepared: PreparedDeck | null = null;
  private prepareAbort: AbortController | null = null;
  private prepareKey = "";
  private transitionStartMs: number | null = null;
  private transitionDurationMs = 0;
  private promotingTrackId: string | null = null;
  private transferStartedAtMs: number | null = null;
  private rafId: number | null = null;
  private started = false;
  private unsubscribePlayer: (() => void) | null = null;
  private unsubscribeMix: (() => void) | null = null;
  private bus = pitchShifter.getMixBus();
  private sourceB: MediaElementAudioSourceNode | null = null;
  private analyserA: AnalyserNode | null = null;
  private analyserB: AnalyserNode | null = null;
  private silentGain: GainNode | null = null;
  private aBuffer = new Float32Array(1024);
  private bBuffer = new Float32Array(1024);
  private aBass: BiquadFilterNode | null = null;
  private aBassConnected = false;
  private aEcho: {
    delay: DelayNode;
    feedback: GainNode;
    wet: GainNode;
  } | null = null;
  private aEchoConnected = false;
  private bFilter: BiquadFilterNode | null = null;
  private bDry: GainNode | null = null;
  private bMix: GainNode | null = null;
  private bDelay: DelayNode | null = null;
  private bFeedback: GainNode | null = null;
  private bWet: GainNode | null = null;
  private bEchoConnected = false;
  private aiSamplesA: number[] = [];
  private aiSamplesB: number[] = [];
  private chosenEffect: Effect = "none";
  private aiEffectReady = false;

  constructor() {
    this.webDeck.preload = "auto";
    this.directDeck.preload = "auto";
  }

  start(): () => void {
    if (this.started) return () => this.stop();
    this.started = true;
    this.bus = pitchShifter.getMixBus();
    this.connectPrimaryAnalyser();
    this.unsubscribePlayer = usePlayerStore.subscribe((state, previous) => {
      if (
        state.currentTrack?.id !== previous.currentTrack?.id ||
        state.currentIndex !== previous.currentIndex ||
        state.queue !== previous.queue ||
        state.repeat !== previous.repeat
      ) {
        this.onTrackState(state.currentTrack?.id ?? null, state);
      }
      if (state.status !== previous.status) {
        if (state.status === "playing") this.resumeDeck();
        else if (state.status === "paused" || state.status === "idle")
          this.pauseDeck();
      }
      if (state.volume !== previous.volume) this.syncDeckVolume(state.volume);
      this.wake();
    });
    this.unsubscribeMix = useAudioMixStore.subscribe(() => {
      this.resetTransition();
      this.prepareForState(usePlayerStore.getState());
      this.wake();
    });
    document.addEventListener("pointerdown", this.resumeAudio, {
      passive: true,
    });
    void this.prepareForState(usePlayerStore.getState());
    this.wake();
    return () => this.stop();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.unsubscribePlayer?.();
    this.unsubscribePlayer = null;
    this.unsubscribeMix?.();
    this.unsubscribeMix = null;
    document.removeEventListener("pointerdown", this.resumeAudio);
    this.prepareAbort?.abort();
    this.clearPreparedDeck();
    this.disconnectAnalysis();
    this.restoreDeckARoute();
  }

  resumeAudio = (): void => {
    pitchShifter.resumeContext();
    const context = this.bus?.context ?? pitchShifter.getContext();
    if (context?.state === "suspended")
      void context.resume().catch(() => undefined);
  };

  private readonly onTrackState = (
    trackId: string | null,
    state: ReturnType<typeof usePlayerStore.getState>,
  ) => {
    if (trackId && trackId === this.promotingTrackId) {
      this.prepareKey = "";
      this.wake();
      return;
    }
    this.promotingTrackId = null;
    this.transferStartedAtMs = null;
    this.resetTransition();
    this.clearPreparedDeck();
    this.prepareKey = "";
    this.prepareForState(state);
  };

  private nextTrack(
    state: ReturnType<typeof usePlayerStore.getState>,
  ): Track | null {
    if (state.repeat === "one") return null;
    if (state.currentIndex < 0) return null;
    const next = nextQueuedTrack(state.queue, state.currentIndex, state.repeat);
    return next?.id === state.currentTrack?.id ? null : next;
  }

  private async prepareDeck(
    track: Track,
    key: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const stream = await resolvePlaybackStream(track, signal, {
        progressive: true,
      });
      if (signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        return;
      }
      const objectUrl =
        "blob" in stream && stream.blob
          ? URL.createObjectURL(stream.blob)
          : undefined;
      const url = objectUrl ?? ("url" in stream ? stream.url : "");
      if (!url) {
        stream.release?.();
        return;
      }

      const canUseWebAudio = await canRouteThroughWebAudio(url, signal);
      if (signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      const webAudio = canUseWebAudio && Boolean(pitchShifter.getMixBus());
      const deck = webAudio ? this.webDeck : this.directDeck;
      deck.pause();
      deck.removeAttribute("src");
      deck.crossOrigin = webAudio ? "anonymous" : null;
      deck.src = url;
      deck.load();

      await this.waitUntilReady(deck, signal);
      if (signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }

      this.activeElement = deck;
      this.prepared = {
        track,
        url,
        release: stream.release,
        objectUrl,
        direct: !webAudio,
      };
      if (webAudio && !this.connectWebDeck()) {
        this.prepared.direct = true;
        this.directDeck.crossOrigin = null;
        this.directDeck.src = url;
        this.directDeck.load();
        await this.waitUntilReady(this.directDeck, signal);
        this.activeElement = this.directDeck;
        this.directDeck.volume = usePlayerStore.getState().volume;
      }
      deck.volume = usePlayerStore.getState().volume;
      logAudioMix(
        "prepared",
        track.title,
        webAudio ? "web audio" : "direct audio",
      );
      this.wake();
    } catch (error) {
      if (!signal.aborted)
        logAudioMix("prepare failed", track.title, String(error));
    }
  }

  private waitUntilReady(
    deck: HTMLAudioElement,
    signal: AbortSignal,
  ): Promise<void> {
    if (deck.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
      return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timeout);
        deck.removeEventListener("canplay", onReady);
        deck.removeEventListener("error", onError);
        signal.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve();
      };
      const onReady = () => finish();
      const onError = () => finish(new Error("Next deck could not load audio"));
      const onAbort = () => finish(new DOMException("Aborted", "AbortError"));
      const timeout = setTimeout(
        () => finish(new Error("Next deck load timed out")),
        12000,
      );
      deck.addEventListener("canplay", onReady, { once: true });
      deck.addEventListener("error", onError, { once: true });
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private connectPrimaryAnalyser(): void {
    this.bus ??= pitchShifter.getMixBus();
    const bus = this.bus;
    if (!bus || this.analyserA) return;
    const analyser = bus.context.createAnalyser();
    analyser.fftSize = 1024;
    const silence = bus.context.createGain();
    silence.gain.value = 0;
    bus.sourceNode.connect(analyser);
    analyser.connect(silence);
    silence.connect(bus.context.destination);
    this.analyserA = analyser;
    this.silentGain = silence;
    this.aBuffer = new Float32Array(analyser.fftSize);
    this.connectAEffectNodes();
  }

  private connectWebDeck(): boolean {
    const bus = this.bus ?? pitchShifter.getMixBus();
    if (!bus) return false;
    if (this.bMix) return true;
    this.bus = bus;
    const context = bus.context;
    try {
      this.sourceB = context.createMediaElementSource(this.webDeck);
    } catch {
      return false;
    }

    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    const filter = context.createBiquadFilter();
    filter.type = "lowshelf";
    filter.frequency.value = 120;
    filter.gain.value = 0;
    const dry = context.createGain();
    dry.gain.value = 1;
    const mix = context.createGain();
    mix.gain.value = 0;
    const delay = context.createDelay(1.5);
    delay.delayTime.value = 0.28;
    const feedback = context.createGain();
    feedback.gain.value = 0.28;
    const wet = context.createGain();
    wet.gain.value = 0;

    this.sourceB.connect(analyser);
    analyser.connect(filter);
    filter.connect(dry);
    dry.connect(mix);
    wet.connect(mix);
    mix.connect(bus.deckBInput);

    this.analyserB = analyser;
    this.bFilter = filter;
    this.bDry = dry;
    this.bMix = mix;
    this.bDelay = delay;
    this.bFeedback = feedback;
    this.bWet = wet;
    this.bBuffer = new Float32Array(analyser.fftSize);
    this.connectAEffectNodes();
    return true;
  }

  private connectAEffectNodes(): void {
    const bus = this.bus;
    if (!bus || this.aBass) return;
    const context = bus.context;
    const bass = context.createBiquadFilter();
    bass.type = "lowshelf";
    bass.frequency.value = 120;
    bass.gain.value = 0;
    const delay = context.createDelay(1.5);
    delay.delayTime.value = 0.28;
    const feedback = context.createGain();
    feedback.gain.value = 0.28;
    const wet = context.createGain();
    wet.gain.value = 0;
    this.aBass = bass;
    this.aEcho = { delay, feedback, wet };
  }

  private prepareBassRoute(enabled: boolean): void {
    const bus = this.bus;
    if (!bus || !this.aBass || this.aBassConnected === enabled) return;
    if (enabled) {
      bus.deckAGain.disconnect(bus.deckBInput);
      bus.deckAGain.connect(this.aBass);
      this.aBass.connect(bus.deckBInput);
    } else {
      bus.deckAGain.disconnect(this.aBass);
      this.aBass.disconnect(bus.deckBInput);
      bus.deckAGain.connect(bus.deckBInput);
    }
    this.aBassConnected = enabled;
  }

  private setEffect(effect: Effect): void {
    this.chosenEffect = effect;
    const bass = effect === "bass";
    const echo = effect === "echo";
    this.prepareBassRoute(bass);
    if (this.aBass) this.aBass.gain.value = bass ? -5 : 0;
    if (this.bFilter) this.bFilter.gain.value = bass ? 5 : 0;
    this.setEchoRoutes(echo);
    if (this.bWet)
      this.bWet.gain.value = echo ? useAudioMixStore.getState().echoWet : 0;
    if (this.aEcho)
      this.aEcho.wet.gain.value = echo
        ? useAudioMixStore.getState().echoWet
        : 0;
  }

  private setEchoRoutes(enabled: boolean): void {
    const bus = this.bus;
    if (!bus) return;
    if (enabled && this.aEcho && !this.aEchoConnected) {
      bus.deckAGain.connect(this.aEcho.delay);
      this.aEcho.delay.connect(this.aEcho.feedback);
      this.aEcho.feedback.connect(this.aEcho.delay);
      this.aEcho.delay.connect(this.aEcho.wet);
      this.aEcho.wet.connect(bus.deckBInput);
      this.aEchoConnected = true;
    } else if (!enabled && this.aEcho && this.aEchoConnected) {
      bus.deckAGain.disconnect(this.aEcho.delay);
      this.aEcho.delay.disconnect(this.aEcho.feedback);
      this.aEcho.feedback.disconnect(this.aEcho.delay);
      this.aEcho.delay.disconnect(this.aEcho.wet);
      this.aEcho.wet.disconnect(bus.deckBInput);
      this.aEchoConnected = false;
    }
    if (
      enabled &&
      this.bFilter &&
      this.bDelay &&
      this.bFeedback &&
      this.bWet &&
      this.bMix &&
      !this.bEchoConnected
    ) {
      this.bFilter.connect(this.bDelay);
      this.bDelay.connect(this.bFeedback);
      this.bFeedback.connect(this.bDelay);
      this.bDelay.connect(this.bWet);
      this.bEchoConnected = true;
    } else if (
      !enabled &&
      this.bFilter &&
      this.bDelay &&
      this.bFeedback &&
      this.bWet &&
      this.bEchoConnected
    ) {
      this.bFilter.disconnect(this.bDelay);
      this.bDelay.disconnect(this.bFeedback);
      this.bFeedback.disconnect(this.bDelay);
      this.bDelay.disconnect(this.bWet);
      this.bEchoConnected = false;
    }
  }

  private pickAiEffect(): Effect {
    const fallback =
      (this.prepared?.track.durationMs ?? 0) >=
      (usePlayerStore.getState().currentTrack?.durationMs ?? 0)
        ? "bass"
        : "echo";
    if (!this.analyserA || !this.analyserB || this.prepared?.direct)
      return fallback;
    const a = rms(this.analyserA, this.aBuffer);
    const b = rms(this.analyserB, this.bBuffer);
    return a > b * 1.12 ? "bass" : "echo";
  }

  private beginTransition(
    mode: AudioMixMode,
    currentPositionMs: number,
    durationMs: number,
    outgoingMs: number,
    incomingMs: number,
  ): void {
    if (!this.prepared || !this.activeElement || !this.bus) return;
    const startMs = Math.max(0, durationMs - outgoingMs);
    this.transitionStartMs = startMs;
    this.transitionDurationMs = Math.max(1, durationMs - startMs);
    const nextDuration = Number.isFinite(this.activeElement.duration)
      ? this.activeElement.duration * 1000
      : (this.prepared.track.durationMs ?? 0);
    const safeIncoming = clamp(incomingMs, 0, Math.max(0, nextDuration - 500));
    try {
      if (this.activeElement.readyState >= HTMLMediaElement.HAVE_METADATA)
        this.activeElement.currentTime = safeIncoming / 1000;
    } catch {}
    this.aiSamplesA = [];
    this.aiSamplesB = [];
    this.aiEffectReady = mode !== "ai";
    const selectedEffect = useAudioMixStore.getState().effect;
    if (mode === "ai") this.setEffect("none");
    else
      this.setEffect(
        selectedEffect === "auto" ? this.pickAiEffect() : selectedEffect,
      );
    void this.activeElement.play().catch((error) => {
      logAudioMix(
        "next deck play rejected",
        this.prepared?.track.title ?? "",
        String(error),
      );
      this.resetTransition();
    });
    this.transitionStartedAtMs = currentPositionMs;
  }

  private transitionStartedAtMs: number | null = null;

  private tick = () => {
    this.rafId = null;
    const state = usePlayerStore.getState();
    const settings = useAudioMixStore.getState();
    this.bus ??= pitchShifter.getMixBus();
    this.connectPrimaryAnalyser();
    if (!this.bus || settings.mode === "off" || state.status !== "playing") {
      this.wakeWhenNeeded();
      return;
    }

    const primary = playerRuntime?.getAudioElement();
    if (!primary) {
      this.scheduleNextFrame();
      return;
    }
    const currentPositionMs = Number.isFinite(primary.currentTime)
      ? primary.currentTime * 1000
      : state.positionMs;
    const durationMs =
      Number.isFinite(primary.duration) && primary.duration > 0
        ? primary.duration * 1000
        : state.durationMs;

    if (this.promotingTrackId) {
      this.transferToPrimary(primary, state.currentTrack?.id, settings.echoWet);
      this.scheduleNextFrame();
      return;
    }

    if (!this.prepared || !this.activeElement) {
      this.prepareForState(state);
      this.scheduleNextFrame();
      return;
    }

    let transitionStartMs = this.transitionStartMs;
    if (transitionStartMs === null) {
      const outgoingMs = this.outgoingWindow(
        settings.mode,
        durationMs,
        settings.outgoingMs,
      );
      const startMs = Math.max(0, durationMs - outgoingMs);
      if (currentPositionMs >= startMs) {
        this.beginTransition(
          settings.mode,
          currentPositionMs,
          durationMs,
          outgoingMs,
          settings.incomingMs,
        );
      } else {
        this.scheduleNextFrame();
        return;
      }
      transitionStartMs = this.transitionStartMs;
    }
    if (transitionStartMs === null) {
      this.scheduleNextFrame();
      return;
    }

    if (settings.mode === "ai" && !this.aiEffectReady) {
      this.aiSamplesA.push(
        this.analyserA ? rms(this.analyserA, this.aBuffer) : 0,
      );
      this.aiSamplesB.push(
        this.analyserB ? rms(this.analyserB, this.bBuffer) : 0,
      );
      if (this.aiSamplesA.length >= 12) {
        this.setEffect(this.pickAiEffect());
        this.aiEffectReady = true;
      }
    }

    const progress = clamp(
      (currentPositionMs - transitionStartMs) /
        Math.max(1, this.transitionDurationMs),
      0,
      1,
    );
    const gains = crossfadeGains(progress, settings.mode);
    this.setDeckGains(gains.outgoing, gains.incoming, state.volume);

    if (progress >= 1) this.promoteNextTrack();
    this.scheduleNextFrame();
  };

  private outgoingWindow(
    mode: AudioMixMode,
    durationMs: number,
    configured: number,
  ): number {
    if (mode === "auto" || mode === "ai") {
      const heuristic = clamp(durationMs * 0.12, 4000, 12000);
      return Math.min(heuristic, Math.max(1000, configured));
    }
    return Math.min(Math.max(1000, configured), Math.max(1000, durationMs));
  }

private promoteNextTrack(): void {
  const current = usePlayerStore.getState();
  const outgoingTrackId = current.currentTrack?.id;
  const next = this.prepared?.track;
  const deck = this.activeElement;
  if (!next || !deck || outgoingTrackId === next.id) {
    this.resetTransition();
    return;
  }
  const positionMs = Number.isFinite(deck.currentTime)
    ? Math.round(deck.currentTime * 1000)
    : useAudioMixStore.getState().incomingMs;
  this.promotingTrackId = next.id;
  this.transitionStartedAtMs = null;
  this.transitionStartMs = null;

  const commitTrackToB = () => {
    playerRuntime?.onEnded?.();
    void playerEngine.skipNext(true, positionMs);
  };

  if (outgoingTrackId) {
    beginDeckHandoff(outgoingTrackId, deck, positionMs / 1000, commitTrackToB);
  } else {
    commitTrackToB();
  }
}


private transferToPrimary(
  primary: HTMLAudioElement,
  currentTrackId: string | undefined,
  volume: number,
): void {
  if (currentTrackId !== this.promotingTrackId) return;
  const activeDeck = this.activeElement;
  if (
    !activeDeck ||
    primary.paused ||
    usePlayerStore.getState().status !== "playing"
  )
    return;
  const deckPosition = activeDeck.currentTime;
  if (this.transferStartedAtMs === null) {
    if (primary.readyState < 1 || primary.seekable.length === 0) {
      this.setDeckGains(0, 1, volume);
      return;
    }
    if (
      Number.isFinite(deckPosition) &&
      Math.abs(primary.currentTime - deckPosition) > 0.25
    ) {
      try {
        primary.currentTime = deckPosition;
      } catch {
        this.setDeckGains(0, 1, volume);
        return;
      }
      this.setDeckGains(0, 1, volume);
      return;
    }
    this.transferStartedAtMs = performance.now();
  }
  const progress = clamp(
    (performance.now() - this.transferStartedAtMs) / 350,
    0,
    1,
  );
  this.setDeckGains(progress, 1 - progress, volume);
  if (progress >= 1) {
    this.setDeckGains(1, 0, volume);
    this.promotingTrackId = null;
    this.transferStartedAtMs = null;
    this.clearPreparedDeck();
    this.prepareKey = "";
    this.prepareForState(usePlayerStore.getState());
  }
}


  private setDeckGains(
    outgoing: number,
    incoming: number,
    volume: number,
  ): void {
    const context = this.bus?.context;
    if (context && this.bus) {
      const now = context.currentTime;
      this.bus.deckAGain.gain.setValueAtTime(outgoing, now);
      if (this.bMix) this.bMix.gain.setValueAtTime(incoming, now);
    }
    if (this.prepared?.direct && this.activeElement)
      this.activeElement.volume = clamp(volume * incoming, 0, 1);
    else if (this.activeElement)
      this.activeElement.volume = clamp(volume, 0, 1);
  }

  private resetTransition(): void {
    this.transitionStartMs = null;
    this.transitionDurationMs = 0;
    this.transitionStartedAtMs = null;
    this.transferStartedAtMs = null;
    this.promotingTrackId = null;
    this.setDeckGains(1, 0, usePlayerStore.getState().volume);
    this.setEffect("none");
  }

  private syncDeckVolume(volume: number): void {
    if (this.activeElement && !this.prepared?.direct)
      this.activeElement.volume = clamp(volume, 0, 1);
  }

  private resumeDeck(): void {
    if (this.transitionStartMs === null || !this.activeElement) return;
    void this.activeElement.play().catch(() => undefined);
  }

  private pauseDeck(): void {
    if (this.transitionStartMs !== null) this.activeElement?.pause();
  }

  private async prepareForState(
    state: ReturnType<typeof usePlayerStore.getState>,
  ): Promise<void> {
    const settings = useAudioMixStore.getState();
    if (settings.mode === "off" || !state.currentTrack) {
      this.prepareKey = "";
      this.clearPreparedDeck();
      return;
    }
    const next = nextQueuedTrack(state.queue, state.currentIndex, state.repeat);
    if (!next) {
      this.prepareKey = "";
      this.clearPreparedDeck();
      return;
    }
    const key = `${state.currentTrack.id}->${next.id}`;
    if (this.prepareKey === key) return;
    this.prepareKey = key;
    this.prepareAbort?.abort();
    this.clearPreparedDeck();
    const controller = new AbortController();
    this.prepareAbort = controller;
    try {
      const stream = await resolvePlaybackStream(next, controller.signal, {
        progressive: true,
      });
      if (controller.signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        return;
      }
      const objectUrl =
        "blob" in stream && stream.blob
          ? URL.createObjectURL(stream.blob)
          : undefined;
      const url = objectUrl ?? ("url" in stream ? stream.url : "");
      if (!url) {
        stream.release?.();
        return;
      }
      const webAudio = await canRouteThroughWebAudio(url, controller.signal);
      if (controller.signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      const deck = webAudio ? this.webDeck : this.directDeck;
      deck.pause();
      deck.removeAttribute("src");
      deck.crossOrigin = webAudio ? "anonymous" : null;
      deck.src = url;
      deck.load();
      await waitForDeck(deck, controller.signal);
      if (controller.signal.aborted || key !== this.prepareKey) {
        stream.release?.();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        return;
      }
      this.activeElement = deck;
      this.prepared = {
        track: next,
        url,
        release: stream.release,
        objectUrl,
        direct: !webAudio,
      };
      if (webAudio) this.connectWebDeck();
      deck.volume = state.volume;
      this.wake();
    } catch {
      if (controller.signal.aborted) return;
      this.prepareKey = "";
    }
  }

  private clearPreparedDeck(): void {
    this.prepareAbort?.abort();
    this.prepareAbort = null;
    this.webDeck.pause();
    this.directDeck.pause();
    this.prepared?.release?.();
    if (this.prepared?.objectUrl) URL.revokeObjectURL(this.prepared.objectUrl);
    this.webDeck.removeAttribute("src");
    this.webDeck.load();
    this.directDeck.removeAttribute("src");
    this.directDeck.load();
    this.activeElement = null;
    this.prepared = null;
    if (this.bMix) this.bMix.gain.value = 0;
    if (this.bus) this.bus.deckAGain.gain.value = 1;
  }

  private disconnectAnalysis(): void {
    if (!this.bus || !this.analyserA || !this.silentGain) return;
    try {
      this.bus.sourceNode.disconnect(this.analyserA);
      this.analyserA.disconnect();
      this.silentGain.disconnect();
    } catch {}
    this.analyserA = null;
    this.silentGain = null;
  }

  private restoreDeckARoute(): void {
    const bus = this.bus;
    if (!bus || !this.aBass) return;
    try {
      bus.deckAGain.disconnect(this.aBass);
      this.aBass.disconnect(bus.deckBInput);
      bus.deckAGain.connect(bus.deckBInput);
    } catch {}
    this.aBassConnected = false;
  }

  private wake(): void {
    if (this.started && this.rafId === null)
      this.rafId = requestAnimationFrame(this.tick);
  }

  private wakeWhenNeeded(): void {
    const state = usePlayerStore.getState();
    const settings = useAudioMixStore.getState();
    if (this.started && settings.mode !== "off" && state.status === "playing")
      this.wake();
  }

  private scheduleNextFrame(): void {
    if (this.rafId === null) this.rafId = requestAnimationFrame(this.tick);
  }
}

function waitForDeck(
  deck: HTMLAudioElement,
  signal: AbortSignal,
): Promise<void> {
  if (deck.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
    return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      deck.removeEventListener("canplay", onReady);
      deck.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onReady = () => finish();
    const onError = () => finish(new Error("Next deck could not load audio"));
    const onAbort = () => finish(new DOMException("Aborted", "AbortError"));
    const timeout = setTimeout(
      () => finish(new Error("Next deck load timed out")),
      15000,
    );
    deck.addEventListener("canplay", onReady, { once: true });
    deck.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function logAudioMix(action: string, track: string, detail: string): void {
  console.debug(`[AudioMix] ${action}: ${track} (${detail})`);
}

let sharedEngine: AudioMixEngine | null = null;

export function initAudioMixEngine(): AudioMixEngine {
  sharedEngine ??= new AudioMixEngine();
  sharedEngine.start();
  return sharedEngine;
}

export function getAudioMixEngine(): AudioMixEngine | null {
  return sharedEngine;
}
