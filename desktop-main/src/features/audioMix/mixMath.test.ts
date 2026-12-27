import { describe, expect, it } from "vitest";
import { crossfadeGains, equalPowerEnergy } from "./mixMath";

describe("crossfadeGains", () => {
  it.each(["crossfade", "smooth", "auto", "ai"] as const)(
    "keeps equal-power energy in %s mode",
    (mode) => {
      for (let step = 0; step <= 100; step += 1) {
        const gains = crossfadeGains(step / 100, mode);
        expect(equalPowerEnergy(gains)).toBeCloseTo(1, 12);
      }
    },
  );

  it("clamps progress and keeps smooth crossfade symmetric", () => {
    expect(crossfadeGains(-1, "smooth")).toEqual({
      outgoing: 1,
      incoming: 0,
    });
    expect(crossfadeGains(2, "smooth")).toEqual({
      outgoing: 0,
      incoming: 1,
    });
    const halfway = crossfadeGains(0.5, "smooth");
    expect(halfway.outgoing).toBeCloseTo(halfway.incoming, 12);
  });
});
