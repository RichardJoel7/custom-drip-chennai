"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import { BACKGROUND_REMOVER_URL } from "@/lib/custom/background-remover";
import type { ExportTarget, PlaneInfo, WorkerRequest, WorkerResponse } from "@/lib/halftone/halftone.worker";
import {
  clampNumber,
  defaultsFor,
  INK_COLOURS,
  isDarkShirt,
  LIMITS,
  LPI_PRESETS,
  meshFor,
  outputPixels,
  SHIRT_COLOURS,
  type ColourMode,
  type DotShape,
  type FilmAngles,
  type HalftoneSettings,
  type PrintMethod,
  type SizeUnit,
} from "@/lib/halftone/settings";
import { cn } from "@/lib/utils/cn";

/** The preview works at up to this many pixels, then averages down to the size it's shown. */
const PREVIEW_PIXELS = 12_000_000;
/** Big photos are scaled to this before halftoning: dots are far coarser than this anyway. */
const SOURCE_MAX_SIDE = 1600;
const ZOOM_SIZE = 360;
const CM_PER_IN = 2.54;

const SHAPES: { value: DotShape; label: string }[] = [
  { value: "round", label: "Round" },
  { value: "ellipse", label: "Ellipse (chain)" },
  { value: "square", label: "Square" },
  { value: "diamond", label: "Diamond" },
  { value: "line", label: "Lines" },
];

type Exporting = { label: string; fraction: number } | null;

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** Admin → Halftone Studio: any image → realistic halftone dots, as a DTF file or screen printing films. */
export function HalftoneStudio() {
  const workerRef = useRef<Worker | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  /** The preview's width on screen, in device pixels. */
  const displayWidth = useRef(1200);
  const zoomRef = useRef<HTMLCanvasElement>(null);
  const ids = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef<HalftoneSettings | null>(null);

  const [settings, setSettings] = useState<HalftoneSettings>(() => defaultsFor("dtf"));
  const [image, setImage] = useState<{ name: string; url: string; width: number; height: number } | null>(null);
  const [unit, setUnit] = useState<SizeUnit>("in");
  const [lockAspect, setLockAspect] = useState(true);
  const [preview, setPreview] = useState<{ dpi: number; inkCoverage: number; planes: PlaneInfo[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [zoomAt, setZoomAt] = useState<{ xIn: number; yIn: number } | null>(null);
  const [exporting, setExporting] = useState<Exporting>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [frameWidth, setFrameWidth] = useState(0);

  const set = (patch: Partial<HalftoneSettings>) => setSettings((s) => ({ ...s, ...patch }));

  const sendPreview = useCallback((s: HalftoneSettings) => {
    const worker = workerRef.current;
    if (!worker) return;
    if (inFlight.current) {
      pending.current = s; // only the latest settings matter
      return;
    }
    inFlight.current = true;
    setBusy(true);
    worker.postMessage({
      type: "preview",
      id: ++ids.current,
      settings: s,
      maxPixels: PREVIEW_PIXELS,
      displayWidth: displayWidth.current,
    } satisfies WorkerRequest);
  }, []);

  // the engine runs in its own thread
  useEffect(() => {
    const worker = new Worker(new URL("../../lib/halftone/halftone.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      switch (message.type) {
        case "preview": {
          const canvas = canvasRef.current;
          const ctx = canvas?.getContext("2d");
          if (canvas && ctx) {
            canvas.width = message.width;
            canvas.height = message.height;
            ctx.putImageData(new ImageData(new Uint8ClampedArray(message.buffer), message.width, message.height), 0, 0);
          }
          setPreview({ dpi: message.dpi, inkCoverage: message.inkCoverage, planes: message.planes });
          setError(null);
          inFlight.current = false;
          const next = pending.current;
          pending.current = null;
          if (next) sendPreview(next);
          else setBusy(false);
          break;
        }
        case "zoom": {
          const canvas = zoomRef.current;
          const ctx = canvas?.getContext("2d");
          if (canvas && ctx) {
            canvas.width = message.width;
            canvas.height = message.height;
            ctx.putImageData(new ImageData(new Uint8ClampedArray(message.buffer), message.width, message.height), 0, 0);
          }
          break;
        }
        case "progress":
          setExporting({ label: message.label, fraction: message.fraction });
          break;
        case "file":
          save(message.blob, message.name);
          setExporting(null);
          break;
        case "error":
          setError(message.message);
          setExporting(null);
          inFlight.current = false;
          pending.current = null;
          setBusy(false);
          break;
      }
    };
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, [sendPreview]);

  // the preview is drawn for its size on screen
  useEffect(() => {
    const frame = frameRef.current;
    if (!image || !frame) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round((entry.contentRect.width * window.devicePixelRatio) / 50) * 50;
      if (width > 0 && width !== displayWidth.current) {
        displayWidth.current = width;
        setFrameWidth(width);
      }
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [image]);

  // redraw shortly after the settings settle
  useEffect(() => {
    if (!image) return;
    const timer = setTimeout(() => sendPreview(settings), 120);
    return () => clearTimeout(timer);
  }, [settings, image, frameWidth, sendPreview]);

  // keep the 100% view in step
  useEffect(() => {
    if (!image || !zoomAt) return;
    const timer = setTimeout(() => {
      workerRef.current?.postMessage({ type: "zoom", id: ++ids.current, settings, xIn: zoomAt.xIn, yIn: zoomAt.yIn, size: ZOOM_SIZE } satisfies WorkerRequest);
    }, 160);
    return () => clearTimeout(timer);
  }, [settings, image, zoomAt]);

  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  async function openImage(file: File | undefined) {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setError("Choose a PNG, JPG or WEBP image.");
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, SOURCE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no canvas");
      ctx.drawImage(bitmap, 0, 0, width, height);
      const pixels = ctx.getImageData(0, 0, width, height);
      workerRef.current?.postMessage(
        { type: "source", width, height, buffer: pixels.data.buffer, name: file.name } satisfies WorkerRequest,
        [pixels.data.buffer]
      );
      // the print keeps its width; the height follows the image
      const aspect = bitmap.width / bitmap.height;
      setSettings((s) => {
        let widthIn = s.widthIn;
        let heightIn = round1(widthIn / aspect);
        if (heightIn > LIMITS.sizeIn.max) {
          heightIn = LIMITS.sizeIn.max;
          widthIn = round1(heightIn * aspect);
        }
        return { ...s, widthIn: clampNumber(widthIn, 1, 24), heightIn: clampNumber(heightIn, 1, 24) };
      });
      setImage({ name: file.name, url: URL.createObjectURL(file), width: bitmap.width, height: bitmap.height });
      setZoomAt(null);
      setError(null);
      bitmap.close();
    } catch {
      setError("That image couldn't be opened. Try saving it as PNG or JPG first.");
    }
  }

  function exportFile(target: ExportTarget) {
    if (!workerRef.current || exporting) return;
    setError(null);
    setExporting({ label: "Starting…", fraction: 0 });
    workerRef.current.postMessage({ type: "export", id: ++ids.current, settings, target } satisfies WorkerRequest);
  }

  // ----- settings changes with side effects -----
  function chooseMethod(method: PrintMethod) {
    setSettings((s) => (s.method === method ? s : defaultsFor(method, s)));
  }
  function chooseGarment(hex: string) {
    setSettings((s) => {
      const dark = isDarkShirt(hex);
      const ink = s.ink === "#ffffff" || s.ink === "#111111" ? (dark ? "#ffffff" : "#111111") : s.ink;
      return { ...s, garment: hex, ink, underbase: dark };
    });
  }
  const aspect = image ? image.width / image.height : settings.widthIn / settings.heightIn;
  function setWidth(widthIn: number) {
    const w = clampNumber(widthIn, LIMITS.sizeIn.min, LIMITS.sizeIn.max);
    set(lockAspect ? { widthIn: w, heightIn: clampNumber(round1(w / aspect), 1, 24) } : { widthIn: w });
  }
  function setHeight(heightIn: number) {
    const h = clampNumber(heightIn, LIMITS.sizeIn.min, LIMITS.sizeIn.max);
    set(lockAspect ? { heightIn: h, widthIn: clampNumber(round1(h * aspect), 1, 24) } : { heightIn: h });
  }
  function resetAdjustments() {
    setSettings((s) => ({
      ...defaultsFor(s.method, s),
      brightness: 0,
      contrast: 10,
      midtones: 0,
      sharpen: 30,
      shape: "round",
      underbaseChoke: 8,
      angles: defaultsFor(s.method).angles,
    }));
  }

  const toUnit = (inches: number) => (unit === "in" ? round1(inches) : Math.round(inches * CM_PER_IN * 10) / 10);
  const fromUnit = (value: number) => (unit === "in" ? value : value / CM_PER_IN);
  const px = outputPixels(settings);
  const screen = settings.method === "screen";
  const mesh = meshFor(settings.lpi);
  const sameInk = settings.colour === "single" && settings.ink.toLowerCase() === settings.garment.toLowerCase();

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      {/* ----- controls ----- */}
      <div className="space-y-4">
        <Card title="Image">
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              openImage(e.dataTransfer.files[0]);
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 py-5 text-center text-sm transition-colors",
              dragging ? "border-foreground! bg-muted" : "border-border hover:border-foreground!"
            )}
          >
            <span className="font-semibold">{image ? image.name : "Choose an image"}</span>
            <span className="text-xs text-muted-foreground">
              {image ? `${image.width} × ${image.height} px · click to change` : "PNG, JPG or WEBP · or drop it here"}
            </span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              aria-label="Choose an image"
              onChange={(e) => {
                openImage(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Want just the subject? Remove the background first with{" "}
            <a href={BACKGROUND_REMOVER_URL} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
              Photoroom ↗
            </a>{" "}
            and upload the PNG. The image stays on this computer.
          </p>
        </Card>

        <Card title="Printing">
          <Segmented<PrintMethod>
            label="Printing method"
            value={settings.method}
            onChange={chooseMethod}
            options={[
              { value: "dtf", label: "DTF" },
              { value: "screen", label: "Screen printing" },
            ]}
          />
          <Segmented<ColourMode>
            label="Colours"
            value={settings.colour}
            onChange={(colour) => set({ colour })}
            options={[
              { value: "single", label: "Single ink" },
              { value: "full", label: "Full colour" },
            ]}
          />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {screen
              ? settings.colour === "full"
                ? "Full colour gives CMYK films (plus a white underbase on dark shirts). For very vivid photos on dark shirts, simulated-process software does better."
                : "One film for one ink colour."
              : settings.colour === "full"
                ? "Each dot keeps the photo's colour; the shirt shows through between them."
                : "Dots in one ink colour; the shirt shows through between them."}
          </p>
        </Card>

        <Card title="Shirt and ink">
          <Swatches label="Shirt colour" value={settings.garment} colours={SHIRT_COLOURS} onChange={chooseGarment} />
          {settings.colour === "single" && (
            <Swatches label="Ink colour" value={settings.ink} colours={INK_COLOURS} onChange={(ink) => set({ ink })} />
          )}
          {sameInk && <p className="text-xs font-semibold text-danger">Pick an ink colour different from the shirt.</p>}
          {screen && settings.colour === "full" && (
            <div className="space-y-3">
              <Toggle checked={settings.underbase} onChange={(underbase) => set({ underbase })} label="White underbase film" />
              {settings.underbase && (
                <Slider
                  label="Underbase choke"
                  hint="How much smaller the white dots are than the colours, so no white peeks out."
                  value={settings.underbaseChoke}
                  min={0}
                  max={30}
                  suffix="%"
                  onChange={(underbaseChoke) => set({ underbaseChoke })}
                />
              )}
            </div>
          )}
        </Card>

        <Card title="Print size">
          <div className="flex items-center justify-between gap-3">
            <Segmented<SizeUnit>
              label="Units"
              value={unit}
              onChange={setUnit}
              options={[
                { value: "in", label: "Inches" },
                { value: "cm", label: "cm" },
              ]}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              label={`Width (${unit})`}
              value={toUnit(settings.widthIn)}
              step={unit === "in" ? 0.1 : 0.5}
              onCommit={(v) => setWidth(fromUnit(v))}
            />
            <NumberField
              label={`Height (${unit})`}
              value={toUnit(settings.heightIn)}
              step={unit === "in" ? 0.1 : 0.5}
              onCommit={(v) => setHeight(fromUnit(v))}
            />
          </div>
          <Toggle checked={lockAspect} onChange={setLockAspect} label="Keep the image's shape" />
          <div>
            <FieldLabel>File resolution</FieldLabel>
            <Select value={String(settings.dpi)} onChange={(e) => set({ dpi: Number(e.target.value) })} aria-label="File resolution">
              {LIMITS.dpi.map((dpi) => (
                <option key={dpi} value={dpi}>
                  {dpi} DPI
                </option>
              ))}
            </Select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Up to {toUnit(LIMITS.sizeIn.max)} {unit} a side. The file will be {px.width.toLocaleString("en-IN")} ×{" "}
              {px.height.toLocaleString("en-IN")} px.
            </p>
          </div>
        </Card>

        <Card title="Halftone dots">
          <Slider
            label="Dots per inch (LPI)"
            value={settings.lpi}
            min={LIMITS.lpi.min}
            max={LIMITS.lpi.max}
            onChange={(lpi) => set({ lpi })}
            hint={
              screen
                ? `Use a ${mesh.from}–${mesh.to} mesh screen for ${settings.lpi} LPI.`
                : "Lower = bigger dots that hold the glue powder well; higher = finer, more photo-like."
            }
          />
          <div className="flex flex-wrap gap-2">
            {LPI_PRESETS[settings.method].map((lpi) => (
              <button
                key={lpi}
                type="button"
                onClick={() => set({ lpi })}
                className={cn(
                  "h-8 rounded-full px-3 text-xs font-semibold",
                  settings.lpi === lpi ? "bg-foreground text-background" : "border border-border hover:border-foreground!"
                )}
              >
                {lpi} LPI
              </button>
            ))}
          </div>
          {screen && settings.colour === "full" ? (
            <div>
              <FieldLabel>Film angles</FieldLabel>
              <div className="grid grid-cols-5 gap-2">
                {(["w", "y", "m", "c", "k"] as (keyof FilmAngles)[])
                  .filter((key) => key !== "w" || settings.underbase)
                  .map((key) => (
                    <NumberField
                      key={key}
                      label={{ w: "White", y: "Yellow", m: "Magenta", c: "Cyan", k: "Black" }[key]}
                      small
                      value={settings.angles[key]}
                      step={0.5}
                      onCommit={(v) => set({ angles: { ...settings.angles, [key]: clampNumber(v, 0, 180) } })}
                    />
                  ))}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">Kept about 30° apart and off the mesh threads to avoid moiré.</p>
            </div>
          ) : (
            <Slider label="Angle" value={settings.angle} min={0} max={90} step={0.5} suffix="°" onChange={(angle) => set({ angle })} />
          )}
          <div>
            <FieldLabel>Dot shape</FieldLabel>
            <Select value={settings.shape} onChange={(e) => set({ shape: e.target.value as DotShape })} aria-label="Dot shape">
              {SHAPES.map((shape) => (
                <option key={shape.value} value={shape.value}>
                  {shape.label}
                </option>
              ))}
            </Select>
          </div>
        </Card>

        <Card title="Make it realistic">
          <Slider label="Brightness" value={settings.brightness} min={-100} max={100} onChange={(brightness) => set({ brightness })} />
          <Slider label="Contrast" value={settings.contrast} min={-100} max={100} onChange={(contrast) => set({ contrast })} />
          <Slider label="Midtones" value={settings.midtones} min={-100} max={100} onChange={(midtones) => set({ midtones })} />
          <Slider label="Sharpen" value={settings.sharpen} min={0} max={100} onChange={(sharpen) => set({ sharpen })} />
          <Slider
            label="Smallest dot"
            hint="No dot is smaller than this, so none fall off. Lighter tones get fewer dots of this size instead."
            value={settings.minDot}
            min={0}
            max={30}
            suffix="%"
            onChange={(minDot) => set({ minDot })}
          />
          <Slider
            label="Largest dot"
            hint="Dots stop growing here: keeps the print breathable and dots from clogging."
            value={settings.maxDot}
            min={50}
            max={100}
            suffix="%"
            onChange={(maxDot) => set({ maxDot })}
          />
          <Slider
            label="Dot gain compensation"
            hint="How much a 50% dot spreads when printed. The files shrink the dots to make up for it; the preview shows them spread, as on the shirt."
            value={settings.dotGain}
            min={0}
            max={30}
            suffix="%"
            onChange={(dotGain) => set({ dotGain })}
          />
          <Button type="button" variant="ghost" size="sm" onClick={resetAdjustments}>
            Reset adjustments
          </Button>
        </Card>
      </div>

      {/* ----- preview and downloads ----- */}
      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <div className="rounded-2xl border border-border p-3 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Preview {busy && <span className="normal-case tracking-normal">· updating…</span>}
            </p>
            {image && (
              <Toggle checked={showOriginal} onChange={setShowOriginal} label="Show the original" />
            )}
          </div>

          {!image ? (
            <p className="rounded-xl bg-muted px-4 py-16 text-center text-sm text-muted-foreground">
              Choose an image to see it as halftone dots on the shirt.
            </p>
          ) : (
            <>
              <div
                ref={frameRef}
                className="relative mx-auto overflow-hidden rounded-lg"
                style={{
                  aspectRatio: `${settings.widthIn} / ${settings.heightIn}`,
                  width: `min(100%, calc(70vh * ${settings.widthIn / settings.heightIn}))`,
                  backgroundColor: settings.garment,
                }}
              >
                <canvas
                  ref={canvasRef}
                  onClick={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    setZoomAt({
                      xIn: ((e.clientX - box.left) / box.width) * settings.widthIn,
                      yIn: ((e.clientY - box.top) / box.height) * settings.heightIn,
                    });
                  }}
                  aria-label="Halftone preview: click to see the dots at full size"
                  className="absolute inset-0 h-full w-full cursor-zoom-in"
                />
                {showOriginal && (
                  // eslint-disable-next-line @next/next/no-img-element -- a local object URL of the chosen file
                  <img src={image.url} alt="The original image" className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
                )}
                {zoomAt && !showOriginal && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent! shadow"
                    style={{ left: `${(zoomAt.xIn / settings.widthIn) * 100}%`, top: `${(zoomAt.yIn / settings.heightIn) * 100}%` }}
                  />
                )}
              </div>
              {preview && (
                <p className="mt-3 text-xs text-muted-foreground">
                  Ink covers <span className="font-semibold text-foreground">{Math.round(preview.inkCoverage * 100)}%</span> of
                  the design; the shirt shows through the rest. Preview at {preview.dpi} DPI; click it to see the dots at full
                  print size.
                </p>
              )}
            </>
          )}
        </div>

        {image && zoomAt && (
          <div className="rounded-2xl border border-border p-3 sm:p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                The file&apos;s dots · 100% · {settings.dpi} DPI
              </p>
              <button type="button" onClick={() => setZoomAt(null)} className="text-xs font-semibold underline underline-offset-2">
                Close
              </button>
            </div>
            <canvas
              ref={zoomRef}
              width={ZOOM_SIZE}
              height={ZOOM_SIZE}
              className="mx-auto block max-w-full rounded-lg"
              style={{ width: ZOOM_SIZE, imageRendering: "pixelated" }}
              aria-label="The dots at full print size"
            />
          </div>
        )}

        {image && (
          <div className="rounded-2xl border border-border p-3 sm:p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Download</p>
            {screen ? (
              <div className="mt-3 space-y-3">
                <Button type="button" onClick={() => exportFile("films")} disabled={Boolean(exporting) || sameInk} className="w-full">
                  ⬇ {preview && preview.planes.length > 1 ? `All ${preview.planes.length} films (ZIP)` : "Film (ZIP)"}
                </Button>
                {preview && preview.planes.length > 1 && (
                  <div className="flex flex-wrap gap-2">
                    {preview.planes.map((plane, index) => (
                      <button
                        key={plane.key}
                        type="button"
                        onClick={() => exportFile(`film:${plane.key}`)}
                        disabled={Boolean(exporting)}
                        className="h-8 rounded-full border border-border px-3 text-xs font-semibold hover:border-foreground! disabled:opacity-40"
                      >
                        {index + 1}. {plane.label} · {plane.angle}°
                      </button>
                    ))}
                  </div>
                )}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Black-and-white film positives (black = ink), {settings.dpi} DPI, at real size with a ½-inch margin for
                  registration marks and a label. Print them in order: 1 first.
                </p>
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                <Button type="button" onClick={() => exportFile("dtf")} disabled={Boolean(exporting) || sameInk} className="w-full">
                  ⬇ DTF file (PNG)
                </Button>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Transparent PNG, {px.width.toLocaleString("en-IN")} × {px.height.toLocaleString("en-IN")} px at{" "}
                  {settings.dpi} DPI ({toUnit(settings.widthIn)} × {toUnit(settings.heightIn)} {unit}), hard-edged dots with
                  no half-transparent pixels. Test print, powder and press one before a big run.
                </p>
              </div>
            )}
            {exporting && (
              <div className="mt-3" role="status">
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-foreground transition-all" style={{ width: `${Math.round(exporting.fraction * 100)}%` }} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {exporting.label} · {Math.round(exporting.fraction * 100)}%
                </p>
              </div>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

// ----- small controls ----------------------------------------------------------------------------

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-2xl border border-border p-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide">{children}</p>;
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-10 rounded-full px-4 text-sm font-semibold transition-colors",
            value === option.value ? "bg-foreground text-background" : "border border-border hover:border-foreground!"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Swatches({
  label,
  value,
  colours,
  onChange,
}: {
  label: string;
  value: string;
  colours: { name: string; hex: string }[];
  onChange: (hex: string) => void;
}) {
  const known = colours.some((colour) => colour.hex.toLowerCase() === value.toLowerCase());
  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <div className="flex flex-wrap items-center gap-2">
        {colours.map((colour) => (
          <button
            key={colour.hex}
            type="button"
            title={colour.name}
            aria-label={`${label}: ${colour.name}`}
            aria-pressed={colour.hex.toLowerCase() === value.toLowerCase()}
            onClick={() => onChange(colour.hex)}
            className={cn(
              "h-8 w-8 rounded-full border border-border shadow-inner",
              colour.hex.toLowerCase() === value.toLowerCase() && "ring-2 ring-foreground ring-offset-2"
            )}
            style={{ backgroundColor: colour.hex }}
          />
        ))}
        <label
          className={cn(
            "relative flex h-8 cursor-pointer items-center gap-2 rounded-full border border-border px-3 text-xs font-semibold",
            !known && "ring-2 ring-foreground ring-offset-2"
          )}
        >
          <span className="h-4 w-4 rounded-full border border-border" style={{ backgroundColor: value }} />
          Custom
          <input
            type="color"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label}: custom colour`}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      </div>
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "",
  hint,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  hint?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="text-xs font-semibold uppercase tracking-wide">{label}</span>
        <span className="text-sm tabular-nums text-muted-foreground">
          {value}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
        className="w-full cursor-pointer accent-foreground"
      />
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** A number box that lets you type freely and applies the value when it's a number. */
function NumberField({
  label,
  value,
  step,
  small,
  onCommit,
}: {
  label: string;
  value: number;
  step: number;
  small?: boolean;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : String(value);
  const commit = () => {
    const parsed = Number.parseFloat(text);
    if (Number.isFinite(parsed)) onCommit(parsed);
  };
  return (
    <label className="block">
      <span className={cn("mb-1.5 block font-semibold uppercase tracking-wide", small ? "text-[10px]" : "text-xs")}>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        step={step}
        value={shown}
        onFocus={() => {
          setText(String(value));
          setFocused(true);
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          commit();
          setFocused(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        className={cn(
          "w-full border border-border bg-background px-3 tabular-nums focus:border-foreground! focus:outline-none",
          small ? "h-10 px-2 text-sm" : "h-12 text-base"
        )}
      />
    </label>
  );
}
