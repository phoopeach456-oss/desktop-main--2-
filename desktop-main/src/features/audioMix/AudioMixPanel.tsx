import { useAudioMixStore, type AudioMixMode } from "./audioMixStore";

const MODES: { value: AudioMixMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "crossfade", label: "Crossfade" },
  { value: "smooth", label: "Smooth" },
  { value: "auto", label: "Auto Mix" },
  { value: "ai", label: "AI Mix" },
];

function SecondsControl({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-body text-text-secondary">
      <span className="min-w-0 truncate">{label}</span>
      <output className="font-mono text-caption tabular-nums text-text-primary">
        {(value / 1000).toFixed(1)}s
      </output>
      <input
        className="col-span-2 h-5 w-full cursor-pointer accent-accent-brand-text"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}

export function AudioMixPanel({ onClose }: { onClose?: () => void }) {
  const mode = useAudioMixStore((state) => state.mode);
  const effect = useAudioMixStore((state) => state.effect);
  const outgoingMs = useAudioMixStore((state) => state.outgoingMs);
  const incomingMs = useAudioMixStore((state) => state.incomingMs);
  const echoDelayMs = useAudioMixStore((state) => state.echoDelayMs);
  const echoFeedback = useAudioMixStore((state) => state.echoFeedback);
  const echoWet = useAudioMixStore((state) => state.echoWet);
  const setMode = useAudioMixStore((state) => state.setMode);
  const setEffect = useAudioMixStore((state) => state.setEffect);
  const setOutgoingMs = useAudioMixStore((state) => state.setOutgoingMs);
  const setIncomingMs = useAudioMixStore((state) => state.setIncomingMs);
  const setEchoDelayMs = useAudioMixStore((state) => state.setEchoDelayMs);
  const setEchoFeedback = useAudioMixStore((state) => state.setEchoFeedback);
  const setEchoWet = useAudioMixStore((state) => state.setEchoWet);

  return (
    <section aria-label="Audio mix" className="flex min-w-0 flex-col gap-4 p-4">
      <header className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-label font-[600] text-text-primary">
            Audio Mix
          </h2>
          <p className="m-0 mt-0.5 text-caption text-text-tertiary">
            Blend the next track into playback
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Close audio mix"
            onClick={onClose}
            className="inline-flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-control border-0 bg-transparent text-text-secondary hover:bg-fill-hover hover:text-text-primary"
          >
            <span aria-hidden>×</span>
          </button>
        )}
      </header>

      <div className="grid grid-cols-3 gap-1 rounded-item bg-fill p-1">
        {MODES.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={mode === option.value}
            onClick={() => setMode(option.value)}
            className={`min-h-[40px] min-w-0 rounded-control border-0 px-2 text-caption font-[500] transition-colors ${
              mode === option.value
                ? "bg-bg-elevated text-text-primary shadow-sm"
                : "bg-transparent text-text-secondary hover:bg-fill-hover"
            }`}
          >
            <span className="block truncate">{option.label}</span>
          </button>
        ))}
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <SecondsControl
          label="Start fading out the current track"
          value={outgoingMs}
          min={1000}
          max={20000}
          step={250}
          onChange={setOutgoingMs}
        />
        <SecondsControl
          label="Start the next track at"
          value={incomingMs}
          min={0}
          max={30000}
          step={250}
          onChange={setIncomingMs}
        />
      </div>

      <label className="flex min-h-[40px] min-w-0 items-center justify-between gap-3 text-body text-text-secondary">
        <span>Transition effect</span>
        <select
          value={effect}
          onChange={(event) =>
            setEffect(event.currentTarget.value as typeof effect)
          }
          className="max-w-[170px] rounded-control border border-border-primary bg-bg-elevated px-2 py-2 text-body text-text-primary"
        >
          <option value="auto">Choose automatically</option>
          <option value="bass">Bass Swap</option>
          <option value="echo">Echo Swap</option>
          <option value="none">No effect</option>
        </select>
      </label>

      {effect === "echo" && (
        <div className="flex min-w-0 flex-col gap-3 border-t border-border-primary pt-3">
          <SecondsControl
            label="Echo delay"
            value={echoDelayMs}
            min={80}
            max={900}
            step={20}
            onChange={setEchoDelayMs}
          />
          <label className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-body text-text-secondary">
            <span>Feedback</span>
            <output className="font-mono text-caption tabular-nums text-text-primary">
              {Math.round(echoFeedback * 100)}%
            </output>
            <input
              className="col-span-2 h-5 w-full cursor-pointer accent-accent-brand-text"
              type="range"
              min={0}
              max={0.75}
              step={0.01}
              value={echoFeedback}
              onChange={(event) =>
                setEchoFeedback(Number(event.currentTarget.value))
              }
            />
          </label>
          <label className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-body text-text-secondary">
            <span>Wet mix</span>
            <output className="font-mono text-caption tabular-nums text-text-primary">
              {Math.round(echoWet * 100)}%
            </output>
            <input
              className="col-span-2 h-5 w-full cursor-pointer accent-accent-brand-text"
              type="range"
              min={0}
              max={0.8}
              step={0.01}
              value={echoWet}
              onChange={(event) =>
                setEchoWet(Number(event.currentTarget.value))
              }
            />
          </label>
        </div>
      )}
    </section>
  );
}
