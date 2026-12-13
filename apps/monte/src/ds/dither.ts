// Ordered dither, the grain the wordmark is printed in with: a picture is
// drawn in greys at the resolution of its cells, and each cell is on when its
// grey passes its own threshold in a 4 × 4 Bayer matrix. While a picture
// arrives, a soft front sweeps across from the left and each cell switches on
// once the front passes its own share of the band, as the wordmark does.

import { reducedMotion } from "./motion.ts";

/** The 4 × 4 Bayer matrix as thresholds between 0 and 1. */
export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16);

export function bayer(col: number, row: number): number {
  return BAYER[(row % 4) * 4 + (col % 4)];
}

/** Width of the arriving front, as a share of the picture. */
const BAND = 0.45;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Paints the picture at `t` seconds in greys (white is ink, transparent is
 * none) on a canvas of `w` × `h` units. The canvas is already scaled: draw in
 * those units whatever the cell grid is.
 */
export type Painter = (ctx: CanvasRenderingContext2D, t: number) => void;

export interface DitherOptions {
  /** The picture's own units, which the painter draws in. */
  w: number;
  h: number;
  /** A cell, in CSS pixels. */
  cell: number;
  /** How long the arrival takes, in ms; 0 shows it at once. */
  arriveMs?: number;
  /** Keep drawing after the arrival, for a picture that moves. */
  animate?: boolean;
}

/**
 * Runs a dithered picture on `canvas` until the returned stop is called.
 * The ink is the canvas's own CSS colour, read each frame, so it follows the
 * theme and a tone set by class. With reduced motion there is no arrival and
 * the picture holds still.
 */
export function runDither(canvas: HTMLCanvasElement, paint: Painter, options: DitherOptions): () => void {
  const screen = canvas.getContext("2d");
  if (!screen) return () => {};
  const still = reducedMotion();
  const arriveMs = still ? 0 : options.arriveMs ?? 900;
  const box = canvas.getBoundingClientRect();
  const cssW = box.width || options.w;
  const cssH = box.height || options.h;
  const cols = Math.max(1, Math.round(cssW / options.cell));
  const rows = Math.max(1, Math.round(cssH / options.cell));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const cellW = canvas.width / cols;
  const cellH = canvas.height / rows;

  // The picture in greys, one pixel a cell.
  const grey = document.createElement("canvas");
  grey.width = cols;
  grey.height = rows;
  const greyCtx = grey.getContext("2d", { willReadFrequently: true });
  if (!greyCtx) return () => {};

  const begin = performance.now();
  let frame = 0;
  let stopped = false;
  const draw = (now: number) => {
    if (stopped) return;
    const elapsed = now - begin;
    const t = still ? 0 : elapsed / 1000;
    greyCtx.setTransform(1, 0, 0, 1, 0, 0);
    greyCtx.clearRect(0, 0, cols, rows);
    greyCtx.setTransform(cols / options.w, 0, 0, rows / options.h, 0, 0);
    paint(greyCtx, t);
    const pixels = greyCtx.getImageData(0, 0, cols, rows).data;
    const progress = arriveMs ? easeOut(Math.min(1, elapsed / arriveMs)) : 1;
    const front = progress * (1 + BAND);

    screen.setTransform(1, 0, 0, 1, 0, 0);
    screen.clearRect(0, 0, canvas.width, canvas.height);
    screen.fillStyle = getComputedStyle(canvas).color;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = (row * cols + col) * 4;
        // Grey times coverage: a white pixel half covered is half grey.
        const level = (pixels[i] / 255) * (pixels[i + 3] / 255);
        const threshold = bayer(col, row);
        if (level <= threshold) continue;
        if ((col + 0.5) / cols + BAND * threshold > front) continue;
        // A hair of overlap, so solid areas leave no seams between cells.
        screen.fillRect(col * cellW - 0.25, row * cellH - 0.25, cellW + 0.5, cellH + 0.5);
      }
    }
    if (!still && (options.animate || progress < 1)) frame = requestAnimationFrame(draw);
  };
  frame = requestAnimationFrame(draw);
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
}

/**
 * The page under `canvas` uncovered through the grain: the canvas starts
 * filled with `color` and its cells go out as the front passes, left to
 * right, the wordmark's arrival in reverse. Resolves when it is done or
 * stopped; at once with reduced motion.
 */
export function dissolve(canvas: HTMLCanvasElement, color: string, ms = 900, cell = 8): { done: Promise<void>; stop: () => void } {
  const ctx = canvas.getContext("2d");
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (!ctx || reducedMotion()) return { done: Promise.resolve(), stop: () => {} };
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.scale(dpr, dpr);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const cells: { col: number; row: number; at: number }[] = [];
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) cells.push({ col, row, at: (col + 0.5) / cols + BAND * bayer(col, row) });
  }
  cells.sort((a, b) => a.at - b.at);
  let next = 0;
  let frame = 0;
  let finish: () => void = () => {};
  const done = new Promise<void>(resolve => { finish = resolve; });
  const begin = performance.now();
  const draw = (now: number) => {
    const front = easeOut(Math.min(1, (now - begin) / ms)) * (1 + BAND);
    while (next < cells.length && cells[next].at <= front) {
      const { col, row } = cells[next++];
      ctx.clearRect(col * cell, row * cell, cell, cell);
    }
    if (next < cells.length) frame = requestAnimationFrame(draw);
    else finish();
  };
  frame = requestAnimationFrame(draw);
  return { done, stop: () => { cancelAnimationFrame(frame); finish(); } };
}

export interface FieldOptions {
  /** A cell's pitch and the square drawn in it, in CSS pixels. */
  pitch?: number;
  square?: number;
  /** The ink's opacity at its most. */
  alpha?: number;
}

/**
 * A quiet field of grain over the whole of `canvas`: dense at the edges,
 * thinning to nothing in the middle where the content is, drifting slowly,
 * and gathering a little where the pointer is. Each square is on when the
 * field's level there passes its Bayer threshold, so it reads as the
 * wordmark's grain at a larger pitch. Still, and blind to the pointer, with
 * reduced motion. Returns a stop.
 */
export function runField(canvas: HTMLCanvasElement, options: FieldOptions = {}): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const pitch = options.pitch ?? 10;
  const square = options.square ?? 4;
  const alpha = options.alpha ?? 0.2;
  const still = reducedMotion();
  let width = 0;
  let height = 0;
  const size = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // The window's, not the element's: the field covers it, and its own size
    // may not be laid out yet when it starts.
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  size();
  // The pointer, and where the field believes it is: it follows, eased.
  const pointer = { x: -1e4, y: -1e4 };
  const felt = { x: -1e4, y: -1e4 };
  const onMove = (event: PointerEvent) => {
    if (felt.x < -1e3) { felt.x = event.clientX; felt.y = event.clientY; }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  };
  const onLeave = () => { pointer.x = -1e4; pointer.y = -1e4; };
  const smooth = (edge0: number, edge1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };
  let frame = 0;
  let last = 0;
  const draw = (now: number) => {
    frame = still ? 0 : requestAnimationFrame(draw);
    // About 30 frames a second is plenty for something this slow.
    if (!still && now - last < 32) return;
    last = now;
    const t = now / 1000;
    if (pointer.x > -1e3) {
      felt.x += (pointer.x - felt.x) * 0.12;
      felt.y += (pointer.y - felt.y) * 0.12;
    } else {
      felt.x = -1e4;
      felt.y = -1e4;
    }
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = getComputedStyle(canvas).color;
    const cols = Math.ceil(width / pitch);
    const rows = Math.ceil(height / pitch);
    const reach = 110;
    const offset = (pitch - square) / 2;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * pitch + pitch / 2;
        const y = row * pitch + pitch / 2;
        // How near the nearest edge, in pixels: a band round the window, wider below.
        const edge = Math.min(x, width - x, y * 1.4, (height - y) * 0.85);
        let level = 0.7 * smooth(Math.min(150, width * 0.12), 0, edge);
        // A slow drift, so the edge breathes rather than sits.
        const drift = Math.sin(x * 0.011 + t * 0.35) * Math.sin(y * 0.014 - t * 0.27);
        level *= 0.75 + 0.35 * drift;
        const dx = x - felt.x;
        const dy = y - felt.y;
        const near = Math.exp(-(dx * dx + dy * dy) / (2 * reach * reach));
        level += 0.6 * near;
        const threshold = bayer(col, row);
        if (level <= threshold) continue;
        // Under the pointer the grain also brightens, well past the rest.
        ctx.globalAlpha = Math.min(0.75, alpha * Math.min(1, 0.45 + (level - threshold) * 2.2) + 0.55 * near);
        ctx.fillRect(col * pitch + offset, row * pitch + offset, square, square);
      }
    }
    ctx.globalAlpha = 1;
  };
  frame = requestAnimationFrame(draw);
  const resize = () => { size(); if (still) requestAnimationFrame(draw); };
  window.addEventListener("resize", resize);
  if (!still) {
    window.addEventListener("pointermove", onMove);
    document.addEventListener("pointerleave", onLeave);
  }
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerleave", onLeave);
  };
}
