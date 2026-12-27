import { drawToken, white } from "./drawWord";
import { clamp01, fogEasing } from "./easing";
import { exitElapsedMs } from "./exitClock";
import { backgroundFont, mainFont, subtitleFont } from "./fonts";
import { lineExitMs, tokenHighlight } from "./timing";
import type { LineLayout, LyricsTypography } from "./types";

const INACTIVE_ALPHA = 0.26;
const ACTIVE_ALPHA = 0.48;
const SUBTITLE_ALPHA = 0.6;
const REM_PX = 16;
const LINE_ENTER_MS = 550;
const LINE_EXIT_MS = 450;

function lineEmphasis(
  line: LineLayout["line"],
  timeMs: number,
  now: number,
  enterMs: number,
) {
  const exitElapsed = exitElapsedMs(line, timeMs, now);
  if (exitElapsed !== null)
    return 1 - fogEasing(clamp01(exitElapsed / LINE_EXIT_MS));
  if (timeMs < line.startMs || timeMs >= lineExitMs(line)) return 0;
  return fogEasing(clamp01((timeMs - line.startMs) / enterMs));
}

export function drawLine(
  ctx: CanvasRenderingContext2D,
  layout: LineLayout,
  top: number,
  timeMs: number,
  type: LyricsTypography,
  dpr: number,
  now: number,
  timed = true,
) {
  const { line } = layout;
  const emphasis = timed ? lineEmphasis(line, timeMs, now, LINE_ENTER_MS) : 0;
  const scale = 1 + emphasis * 0.06;
  if (scale > 1) {
    const left = layout.tokens.length
      ? Math.min(...layout.tokens.map((placed) => placed.x))
      : (layout.subtitle[0]?.x ?? 0);
    ctx.save();
    ctx.translate(left * (1 - scale), top * (1 - scale));
    ctx.scale(scale, scale);
  }
  ctx.direction = line.rtl ? "rtl" : "ltr";
  const opacityEmphasis = timed ? lineEmphasis(line, timeMs, now, 450) : 0;
  const alpha =
    INACTIVE_ALPHA + (ACTIVE_ALPHA - INACTIVE_ALPHA) * opacityEmphasis;
  let current = "";
  for (const placed of layout.tokens) {
    const background = placed.token.background;
    const font = background ? backgroundFont(type) : mainFont(type);
    if (font !== current) {
      current = font;
      ctx.font = font;
    }
    drawToken(
      {
        ctx,
        top,
        rtl: line.rtl,
        base: background ? alpha * 0.78 : alpha,
        remPx: REM_PX,
        dpr,
      },
      placed,
      timed ? tokenHighlight(placed.token, line, timeMs, now) : null,
    );
  }
  if (layout.subtitle.length > 0) {
    ctx.font = subtitleFont(type);
    ctx.fillStyle = white(SUBTITLE_ALPHA);
    for (const text of layout.subtitle) {
      ctx.fillText(
        text.text,
        text.x,
        Math.round((top + text.baseline) * dpr) / dpr,
      );
    }
  }
  if (scale > 1) ctx.restore();
}
