// The pictures of the introduction, one a step, drawn in greys for the dither
// (src/ds/dither.ts) on the same 560 × 200 plate. White is ink; grey is a
// lighter grain. One language for all: a subject in the middle, drawn with
// strokes several cells wide. They move a little, slowly: a screen at rest, not a show.

import { GLYPH_PATH, REST_PATH } from "../../app/BrandMark.tsx";
import { iconPath } from "../../ds/Icon.tsx";

export const SCENE = { w: 560, h: 200 } as const;
// Each picture is drawn about the middle and moved to the left edge, where the words start.
const CX = SCENE.w / 2;
const CY = SCENE.h / 2;

type Ctx = CanvasRenderingContext2D;

const grey = (level: number) => `rgba(255,255,255,${Math.max(0, Math.min(1, level))})`;

/** A rounded box, filled or stroked. */
function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Text cut out of what is under it, so it reads as the plate showing through. */
function cut(ctx: Ctx, text: string, x: number, y: number, size: number) {
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.font = `700 ${size}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** 1. The wordmark, large: its strokes several cells wide, so it prints clean. */
export function welcome(ctx: Ctx, t: number) {
  ctx.translate(-56, 0);
  const width = 440;
  const scale = width / 1024;
  ctx.save();
  ctx.translate(CX - width / 2, CY - (242 * scale) / 2 - 6);
  ctx.scale(scale, scale);
  ctx.fillStyle = grey(1);
  ctx.fill(new Path2D(`${GLYPH_PATH}${REST_PATH}`), "evenodd");
  ctx.restore();
  // A slow light passing over it, in a lighter grain.
  const x = ((t * 0.18) % 1.6 - 0.3) * SCENE.w;
  const sheen = ctx.createLinearGradient(x - 60, 0, x + 60, 0);
  sheen.addColorStop(0, grey(0));
  sheen.addColorStop(0.5, grey(0.12));
  sheen.addColorStop(1, grey(0));
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, SCENE.w, SCENE.h);
}

export type Link = "unset" | "connecting" | "up" | "down";

/** A laptop: screen and base. */
function laptop(ctx: Ctx, x: number, y: number) {
  ctx.strokeStyle = grey(1);
  ctx.lineWidth = 7;
  ctx.lineJoin = "round";
  box(ctx, x - 50, y - 40, 100, 66, 8);
  ctx.stroke();
  ctx.fillStyle = grey(1);
  box(ctx, x - 66, y + 32, 132, 9, 4);
  ctx.fill();
}

/** A server: three units in a rack, each with its light. */
function server(ctx: Ctx, x: number, y: number, t: number, live: boolean) {
  ctx.strokeStyle = grey(1);
  ctx.lineWidth = 7;
  for (let i = 0; i < 3; i++) {
    const top = y - 44 + i * 30;
    box(ctx, x - 44, top, 88, 24, 5);
    ctx.stroke();
    const on = live ? 0.6 + 0.4 * Math.sin(t * 4 + i * 1.7) : 0.3;
    ctx.fillStyle = grey(on);
    ctx.fillRect(x + 20, top + 8, 9, 8);
    ctx.fillStyle = grey(0.45);
    ctx.fillRect(x - 32, top + 10, 34, 4);
  }
}

/**
 * 2. This Mac and the server, and the tunnel between them as a row of cells:
 * dim before a host is chosen, a pulse running across while it opens, solid
 * once up, broken in the middle when down.
 */
export function connection(link: Link) {
  return (ctx: Ctx, t: number) => {
    ctx.translate(-80, 0);
      const left = 150;
    const right = 410;
    laptop(ctx, left, CY - 4);
    server(ctx, right, CY, t, link === "up");
    const from = left + 84;
    const to = right - 62;
    const dots = 12;
    for (let i = 0; i < dots; i++) {
      const share = i / (dots - 1);
      const x = from + share * (to - from);
      let level = 0.28;
      if (link === "up") level = 1;
      else if (link === "connecting") {
        const head = (t * 0.8) % 1.5;
        level = 0.28 + 0.72 * Math.max(0, 1 - Math.abs(share - head) * 4);
      } else if (link === "down") level = Math.abs(share - 0.5) < 0.16 ? 0 : 0.85;
      ctx.fillStyle = grey(level);
      ctx.fillRect(x - 5, CY - 5, 10, 10);
    }
  };
}

/**
 * 3. Stop, being held: the button fills from the left as the hold does, as
 * the real one does, holds full a moment, and starts over.
 */
export function controls(ctx: Ctx, t: number) {
  ctx.translate(-146, 0);
  const w = 260;
  const h = 72;
  const x = CX - w / 2;
  const y = CY - h / 2;
  const cycle = t % 2.8;
  const fill = Math.min(1, Math.max(0, (cycle - 0.4) / 1.2));
  ctx.strokeStyle = grey(1);
  ctx.lineWidth = 7;
  box(ctx, x, y, w, h, 14);
  ctx.stroke();
  ctx.save();
  box(ctx, x, y, w, h, 14);
  ctx.clip();
  ctx.fillStyle = grey(fill >= 1 ? 1 : 0.7);
  ctx.fillRect(x, y, w * fill, h);
  ctx.restore();
  // The label shows through where the fill has reached, and is ink elsewhere.
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + w * fill, y, w, h);
  ctx.clip();
  ctx.fillStyle = grey(1);
  ctx.font = "700 34px system-ui, -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("STOP", CX, CY + 2);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w * fill, h);
  ctx.clip();
  cut(ctx, "STOP", CX, CY + 2, 34);
  ctx.restore();
}

/** 4. A bell that rings now and then, its sound going out to both sides. */
export function alerts(ctx: Ctx, t: number) {
  ctx.translate(-106, 0);
  const ring = t % 3;
  const swing = ring < 0.9 ? Math.sin(ring * 20) * (0.9 - ring) * 0.3 : 0;
  ctx.save();
  ctx.translate(CX, CY - 46);
  ctx.rotate(swing);
  ctx.translate(-CX, -(CY - 46));
  const size = 120;
  ctx.translate(CX - size / 2, CY - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = grey(1);
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D(iconPath("bell")));
  ctx.restore();
  ctx.lineCap = "round";
  for (let k = 0; k < 3; k++) {
    const age = ring - k * 0.25;
    if (age < 0 || age > 1.3) continue;
    ctx.strokeStyle = grey(0.9 * (1 - age / 1.3));
    ctx.lineWidth = 6;
    const radius = 78 + age * 70;
    for (const side of [0, Math.PI]) {
      ctx.beginPath();
      ctx.arc(CX, CY, radius, side - 0.42, side + 0.42);
      ctx.stroke();
    }
  }
}

/** 5. Keycaps, pressed in turn: ⌘ and K together, then ?. */
export function keys(ctx: Ctx, t: number) {
  ctx.translate(-114, 0);
  const caps = [{ label: "⌘", x: CX - 116 }, { label: "K", x: CX }, { label: "?", x: CX + 116 }];
  const beat = Math.floor(t / 0.8) % 4;
  // 0: rest; 1: ⌘; 2: ⌘ K; 3: ?
  const pressed = (i: number) => (beat === 1 && i === 0) || (beat === 2 && i < 2) || (beat === 3 && i === 2);
  const w = 92;
  const h = 84;
  caps.forEach((cap, i) => {
    const down = pressed(i) ? 6 : 0;
    const top = CY - h / 2 - 4;
    // The cap's side, showing under it when up.
    ctx.fillStyle = grey(0.32);
    box(ctx, cap.x - w / 2, top + 10, w, h, 14);
    ctx.fill();
    ctx.fillStyle = grey(pressed(i) ? 1 : 0.82);
    box(ctx, cap.x - w / 2, top + down, w, h, 14);
    ctx.fill();
    cut(ctx, cap.label, cap.x, top + down + h / 2 + 2, 46);
  });
}
