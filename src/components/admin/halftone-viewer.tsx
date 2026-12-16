"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { placementFor } from "@/lib/halftone/engine";
import type { PlaneInfo, RenderJob, RenderResult } from "@/lib/halftone/halftone.worker";
import type { HalftoneSettings } from "@/lib/halftone/settings";
import { cn } from "@/lib/utils/cn";

/** Sub-pixels one drawing may work through (keeps each redraw well under a second). */
const BUDGET = 12_000_000;
/** Space around the print when it's fitted to the view, CSS px. */
const PAD = 16;
/** How much of the print must stay in view when it's dragged away, CSS px. */
const KEEP = 48;
/** Zoom steps for the − and + buttons, as a share of the file's pixels (1 = 1:1). */
const STEPS = [0.01, 0.02, 0.03, 0.05, 0.07, 0.1, 0.15, 0.2, 0.25, 1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3, 4, 6, 8];
const MAX_ZOOM = 8;

const CHECKER = {
  backgroundColor: "#ffffff",
  backgroundImage: "conic-gradient(#d6d6d6 25%, transparent 0 50%, #d6d6d6 0 75%, transparent 0)",
  backgroundSize: "16px 16px",
};

type Region = RenderJob["region"];
/** scale: CSS px per inch of print. ox, oy: the print's top-left corner in the view, CSS px. */
type View = { scale: number; ox: number; oy: number };
type Size = { w: number; h: number };
type Layer = { bitmap: ImageBitmap; region: Region; dpi: number };
type Job = RenderJob & { layer: "base" | "detail" };
type Point = { x: number; y: number };

export type ViewerBackground = "checker" | "shirt";

function fitView(size: Size, s: Pick<HalftoneSettings, "widthIn" | "heightIn">): View {
  const scale = Math.max(0.01, Math.min(Math.max(1, size.w - 2 * PAD) / s.widthIn, Math.max(1, size.h - 2 * PAD) / s.heightIn));
  return { scale, ox: (size.w - s.widthIn * scale) / 2, oy: (size.h - s.heightIn * scale) / 2 };
}

function keepInView(v: View, size: Size, s: Pick<HalftoneSettings, "widthIn" | "heightIn">): View {
  const w = s.widthIn * v.scale;
  const h = s.heightIn * v.scale;
  return {
    scale: v.scale,
    ox: Math.min(size.w - KEEP, Math.max(KEEP - w, v.ox)),
    oy: Math.min(size.h - KEEP, Math.max(KEEP - h, v.oy)),
  };
}

/** How many sub-pixels a side each drawn pixel averages: finer when zoomed out, 1 at the file's own pixels. */
function supersampleFor(width: number, height: number, dpi: number, fileDpi: number) {
  const byBudget = Math.floor(Math.sqrt(BUDGET / Math.max(1, width * height)));
  return Math.max(1, Math.min(4, byBudget, Math.floor(fileDpi / dpi + 0.5)));
}

const percent = (zoom: number) => {
  const p = zoom * 100;
  return `${p < 10 ? Math.round(p * 10) / 10 : Math.round(p)}%`;
};

/**
 * Halftone Studio's preview: the print on a transparent checkerboard or the shirt's colour, with
 * zoom (buttons, wheel, pinch, double-click) and drag to move. What's in view is redrawn at the
 * zoom it's shown at, down to the file's own pixels at 1:1 and beyond.
 */
export function HalftoneViewer({
  settings,
  image,
  sourceVersion,
  showOriginal,
  render,
  onRendered,
  onBusy,
}: {
  settings: HalftoneSettings;
  image: { url: string; width: number; height: number };
  /** Goes up each time a new image is sent to the worker. */
  sourceVersion: number;
  showOriginal: boolean;
  render: (job: RenderJob) => Promise<RenderResult>;
  /** The whole print was redrawn: how much of it gets ink, and its inks. */
  onRendered: (info: { inkCoverage: number; planes: PlaneInfo[] }) => void;
  onBusy: (busy: boolean) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [background, setBackground] = useState<ViewerBackground>("checker");
  const [dragging, setDragging] = useState(false);

  // the latest values, for event handlers and the drawing queue
  const sizeRef = useRef<Size | null>(null);
  const viewRef = useRef<View | null>(null);
  const settingsRef = useRef(settings);
  const fitted = useRef(true);
  const layers = useRef<{ base: Layer | null; detail: Layer | null }>({ base: null, detail: null });
  const queue = useRef<{ base: Job | null; detail: Job | null }>({ base: null, detail: null });
  const running = useRef(false);
  const frame = useRef(0);
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; mid: Point } | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // ----- drawing -----
  const draw = useCallback(() => {
    frame.current = 0;
    const canvas = canvasRef.current;
    const v = viewRef.current;
    const box = sizeRef.current;
    if (!canvas || !v || !box) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(box.w * dpr));
    const ch = Math.max(1, Math.round(box.h * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);
    const put = (layer: Layer, detail: boolean) => {
      const x0 = Math.round((v.ox + layer.region.xIn * v.scale) * dpr);
      const y0 = Math.round((v.oy + layer.region.yIn * v.scale) * dpr);
      const x1 = Math.round((v.ox + (layer.region.xIn + layer.bitmap.width / layer.dpi) * v.scale) * dpr);
      const y1 = Math.round((v.oy + (layer.region.yIn + layer.bitmap.height / layer.dpi) * v.scale) * dpr);
      if (x1 <= x0 || y1 <= y0) return;
      // zoomed in past the drawing's pixels: show them crisp (the file's own pixels at 1:1 and up)
      ctx.imageSmoothingEnabled = !detail || x1 - x0 < layer.bitmap.width;
      if (detail) ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      ctx.drawImage(layer.bitmap, x0, y0, x1 - x0, y1 - y0);
    };
    if (layers.current.base) put(layers.current.base, false);
    if (layers.current.detail) put(layers.current.detail, true);
  }, []);

  const requestDraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(
    () => () => {
      layers.current.base?.bitmap.close();
      layers.current.detail?.bitmap.close();
    },
    []
  );

  // ----- the drawing queue: one job at a time, only the latest per layer, the whole print first -----
  const pump = useCallback(async () => {
    if (running.current) return;
    const job = queue.current.base ?? queue.current.detail;
    if (!job) {
      onBusy(false);
      return;
    }
    queue.current[job.layer] = null;
    running.current = true;
    onBusy(true);
    try {
      const { layer, ...request } = job;
      const result = await render(request);
      const bitmap = await createImageBitmap(new ImageData(new Uint8ClampedArray(result.buffer), result.width, result.height));
      layers.current[layer]?.bitmap.close();
      layers.current[layer] = { bitmap, region: job.region, dpi: result.width / job.region.wIn };
      if (layer === "base") onRendered({ inkCoverage: result.inkCoverage, planes: result.planes });
      requestDraw();
    } catch {
      // the studio shows the worker's error
    } finally {
      running.current = false;
      void pump();
    }
  }, [render, onRendered, onBusy, requestDraw]);

  /** The whole print, at the size it's shown when fitted. */
  const planBase = useCallback(() => {
    const box = sizeRef.current;
    if (!box) return;
    const s = settingsRef.current;
    const dpr = window.devicePixelRatio || 1;
    const dpi = Math.min(fitView(box, s).scale * dpr, s.dpi);
    const width = Math.max(1, Math.round(s.widthIn * dpi));
    const height = Math.max(1, Math.round(s.heightIn * dpi));
    queue.current.base = {
      layer: "base",
      settings: s,
      region: { xIn: 0, yIn: 0, wIn: s.widthIn, hIn: s.heightIn },
      width,
      height,
      supersample: supersampleFor(width, height, width / s.widthIn, s.dpi),
    };
  }, []);

  /** What's in view, at the zoom it's shown at, when the whole-print drawing is too coarse for it. */
  const planDetail = useCallback(() => {
    const box = sizeRef.current;
    const v = viewRef.current;
    if (!box || !v) return;
    const s = settingsRef.current;
    const dpr = window.devicePixelRatio || 1;
    const baseDpi = Math.min(fitView(box, s).scale * dpr, s.dpi);
    const dpi = Math.min(v.scale * dpr, s.dpi);
    const x0 = Math.max(0, -v.ox / v.scale);
    const y0 = Math.max(0, -v.oy / v.scale);
    const x1 = Math.min(s.widthIn, (box.w - v.ox) / v.scale);
    const y1 = Math.min(s.heightIn, (box.h - v.oy) / v.scale);
    if (dpi <= baseDpi * 1.15 || x1 <= x0 || y1 <= y0) {
      queue.current.detail = null;
      if (layers.current.detail) {
        layers.current.detail.bitmap.close();
        layers.current.detail = null;
        requestDraw();
      }
      return;
    }
    const width = Math.max(1, Math.ceil((x1 - x0) * dpi));
    const height = Math.max(1, Math.ceil((y1 - y0) * dpi));
    queue.current.detail = {
      layer: "detail",
      settings: s,
      region: { xIn: x0, yIn: y0, wIn: width / dpi, hIn: height / dpi },
      width,
      height,
      supersample: supersampleFor(width, height, dpi, s.dpi),
    };
  }, [requestDraw]);

  // ----- view changes -----
  const apply = useCallback(
    (next: View, isFit = false) => {
      const box = sizeRef.current;
      if (!box) return;
      const v = isFit ? next : keepInView(next, box, settingsRef.current);
      viewRef.current = v;
      fitted.current = isFit;
      setView(v);
      requestDraw();
    },
    [requestDraw]
  );

  const fit = useCallback(() => {
    if (sizeRef.current) apply(fitView(sizeRef.current, settingsRef.current), true);
  }, [apply]);

  const zoomTo = useCallback(
    (scale: number, at?: Point) => {
      const v = viewRef.current;
      const box = sizeRef.current;
      if (!v || !box) return;
      const s = settingsRef.current;
      const min = Math.min(fitView(box, s).scale * 0.5, s.dpi * STEPS[0]);
      const next = Math.min(s.dpi * MAX_ZOOM, Math.max(min, scale));
      const p = at ?? { x: box.w / 2, y: box.h / 2 };
      const f = next / v.scale;
      apply({ scale: next, ox: p.x - (p.x - v.ox) * f, oy: p.y - (p.y - v.oy) * f });
    },
    [apply]
  );

  const zoomStep = useCallback(
    (direction: 1 | -1) => {
      const v = viewRef.current;
      if (!v) return;
      const dpi = settingsRef.current.dpi;
      const zoom = v.scale / dpi;
      const step = direction > 0 ? STEPS.find((z) => z > zoom * 1.01) ?? MAX_ZOOM : [...STEPS].reverse().find((z) => z < zoom / 1.01) ?? STEPS[0] / 2;
      zoomTo(step * dpi);
    },
    [zoomTo]
  );

  const pan = useCallback(
    (dx: number, dy: number) => {
      const v = viewRef.current;
      if (v) apply({ scale: v.scale, ox: v.ox + dx, oy: v.oy + dy });
    },
    [apply]
  );

  // the view's size
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = { w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) };
      if (next.w > 0 && next.h > 0) {
        sizeRef.current = next;
        setSize(next);
      }
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // a new image, a new view size or a new print size: fit again (or keep the print in view)
  useEffect(() => {
    if (!size) return;
    const s = { widthIn: settings.widthIn, heightIn: settings.heightIn };
    if (fitted.current || !viewRef.current) apply(fitView(size, s), true);
    else apply(viewRef.current);
  }, [size, settings.widthIn, settings.heightIn, apply]);

  useEffect(() => {
    fitted.current = true;
    if (sizeRef.current) apply(fitView(sizeRef.current, settingsRef.current), true);
  }, [sourceVersion, apply]);

  // redraw the whole print shortly after the settings settle (and what's in view after it)
  useEffect(() => {
    if (!size) return;
    const timer = setTimeout(() => {
      planBase();
      planDetail();
      void pump();
    }, 120);
    return () => clearTimeout(timer);
  }, [settings, sourceVersion, size, planBase, planDetail, pump]);

  // redraw what's in view shortly after the view stops moving
  useEffect(() => {
    if (!view) return;
    const timer = setTimeout(() => {
      planDetail();
      void pump();
    }, 120);
    return () => clearTimeout(timer);
  }, [view, planDetail, pump]);

  // scroll to zoom (around the pointer); a trackpad pinch arrives as a scroll with ctrl
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      const v = viewRef.current;
      if (!v) return;
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      zoomTo(v.scale * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.002)), { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  const local = (e: React.PointerEvent | React.MouseEvent): Point => {
    const rect = boxRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    }
    setDragging(true);
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const previous = pointers.current.get(e.pointerId);
    if (!previous) return;
    const point = local(e);
    pointers.current.set(e.pointerId, point);
    if (pointers.current.size === 1) {
      pan(point.x - previous.x, point.y - previous.y);
      return;
    }
    const [a, b] = [...pointers.current.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const last = pinch.current;
    const v = viewRef.current;
    if (last && v && last.distance > 0) {
      pan(mid.x - last.mid.x, mid.y - last.mid.y);
      zoomTo(viewRef.current!.scale * (distance / last.distance), mid);
    }
    pinch.current = { distance, mid };
  }

  function onPointerEnd(e: React.PointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) setDragging(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLCanvasElement>) {
    const moves: Record<string, [number, number]> = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (e.key === "+" || e.key === "=") zoomStep(1);
    else if (e.key === "-" || e.key === "_") zoomStep(-1);
    else if (e.key === "0") fit();
    else if (e.key === "1") zoomTo(settings.dpi);
    else if (moves[e.key]) pan(...moves[e.key]);
    else return;
    e.preventDefault();
  }

  const zoom = view ? view.scale / settings.dpi : 0;
  const place = placementFor(image, settings);

  return (
    <div
      ref={boxRef}
      className="relative h-[60vh] min-h-[320px] overflow-hidden rounded-lg bg-muted lg:h-[68vh]"
      data-zoom={zoom.toFixed(4)}
    >
      {view && (
        <>
          {/* the print area: transparent (checkerboard) or the shirt */}
          <div
            aria-hidden
            data-testid="print-area"
            className="absolute shadow-[0_0_0_1px_rgba(0,0,0,0.12)]"
            style={{
              left: view.ox,
              top: view.oy,
              width: settings.widthIn * view.scale,
              height: settings.heightIn * view.scale,
              ...(background === "checker" ? CHECKER : { backgroundColor: settings.garment }),
            }}
          />
          <canvas
            ref={canvasRef}
            tabIndex={0}
            role="img"
            aria-label="Halftone preview. Drag to move, scroll or pinch to zoom, double-click for 1:1. Keys: + and − zoom, 0 fits, 1 shows actual pixels, arrows move."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onDoubleClick={(e) => (zoom < 0.99 ? zoomTo(settings.dpi, local(e)) : fit())}
            onKeyDown={onKeyDown}
            className={cn(
              "absolute inset-0 h-full w-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground",
              dragging ? "cursor-grabbing" : "cursor-grab"
            )}
          />
          {showOriginal && (
            // eslint-disable-next-line @next/next/no-img-element -- a local object URL of the chosen file
            <img
              src={image.url}
              alt="The original image"
              className="pointer-events-none absolute max-w-none"
              style={{
                left: view.ox + place.x * view.scale,
                top: view.oy + place.y * view.scale,
                width: place.width * view.scale,
                height: place.height * view.scale,
              }}
            />
          )}
        </>
      )}

      <div
        role="toolbar"
        aria-label="Zoom and background"
        className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-border bg-background/95 p-1 shadow-lg backdrop-blur"
      >
        <ToolButton label="Zoom out" onClick={() => zoomStep(-1)}>
          <span className="text-lg leading-none">−</span>
        </ToolButton>
        <ToolButton label="Zoom in" onClick={() => zoomStep(1)}>
          <span className="text-lg leading-none">+</span>
        </ToolButton>
        <span className="w-14 text-center text-xs tabular-nums text-muted-foreground" data-testid="zoom-level">
          {view ? percent(zoom) : "–"}
        </span>
        <ToolButton label="Fit to the view" onClick={fit}>
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" />
          </svg>
        </ToolButton>
        <ToolButton label="Actual pixels (1:1)" onClick={() => zoomTo(settings.dpi)}>
          <span className="text-xs font-bold">1:1</span>
        </ToolButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
        <ToolButton label="Transparent background" pressed={background === "checker"} onClick={() => setBackground("checker")}>
          <span className="h-4 w-4 rounded-sm border border-border" style={{ ...CHECKER, backgroundSize: "8px 8px" }} />
        </ToolButton>
        <ToolButton label="Shirt colour background" pressed={background === "shirt"} onClick={() => setBackground("shirt")}>
          <span className="h-4 w-4 rounded-sm border border-border" style={{ backgroundColor: settings.garment }} />
        </ToolButton>
      </div>
    </div>
  );
}

function ToolButton({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex h-8 min-w-8 items-center justify-center rounded-lg px-1.5 text-foreground transition-colors hover:bg-muted",
        pressed && "bg-muted ring-1 ring-foreground"
      )}
    >
      {children}
    </button>
  );
}
