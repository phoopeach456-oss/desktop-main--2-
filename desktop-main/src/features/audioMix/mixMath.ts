import type { AudioMixMode } from "./audioMixStore";

export interface CrossfadeGains {
  outgoing: number;
  incoming: number;
}

export function crossfadeGains(
  progress: number,
  mode: AudioMixMode,
): CrossfadeGains {
  const bounded = Math.min(1, Math.max(0, progress));
  const eased =
    mode === "crossfade" ? bounded : bounded * bounded * (3 - 2 * bounded);
  if (eased === 0) return { outgoing: 1, incoming: 0 };
  if (eased === 1) return { outgoing: 0, incoming: 1 };
  return {
    outgoing: Math.cos((eased * Math.PI) / 2),
    incoming: Math.sin((eased * Math.PI) / 2),
  };
}

export function equalPowerEnergy(gains: CrossfadeGains): number {
  return gains.outgoing ** 2 + gains.incoming ** 2;
}
