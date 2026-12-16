/// Runs the halftone engine off the main thread, so the page stays responsive while it works.
import {
  buildPlanes,
  dtfRow,
  FILM_MARGIN_IN,
  filmRow,
  filmSize,
  placementFor,
  prepareSource,
  renderComposite,
  type FilmLabel,
  type Plane,
  type PreparedSource,
} from "./engine";
import { encodePng, zipFiles } from "./files";
import { outputPixels, type HalftoneSettings } from "./settings";

export type ExportTarget = "dtf" | "films" | `film:${string}`;

/**
 * Part of the print, drawn for the viewer: `region` (inches) at `width` × `height` pixels, each
 * averaged from `supersample`² finer ones. Transparent where the shirt shows.
 */
export interface RenderJob {
  settings: HalftoneSettings;
  region: { xIn: number; yIn: number; wIn: number; hIn: number };
  width: number;
  height: number;
  supersample: number;
}

export type WorkerRequest =
  | { type: "source"; width: number; height: number; buffer: ArrayBuffer; name: string }
  | ({ type: "render"; id: number } & RenderJob)
  | { type: "export"; id: number; settings: HalftoneSettings; target: ExportTarget };

export interface PlaneInfo {
  key: string;
  label: string;
  angle: number;
}

export interface RenderResult {
  type: "render";
  id: number;
  width: number;
  height: number;
  /** RGBA pixels. */
  buffer: ArrayBuffer;
  /** How much of the image area in the region gets ink, 0…1. */
  inkCoverage: number;
  planes: PlaneInfo[];
}

export type WorkerResponse =
  | RenderResult
  | { type: "progress"; id: number; fraction: number; label: string }
  | { type: "file"; id: number; blob: Blob; name: string }
  | { type: "error"; id: number; message: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse, transfer?: Transferable[]): void;
};

let source: PreparedSource | null = null;
let sourceName = "design";
let cache: { key: string; planes: Plane[] } | null = null;

function planesFor(settings: HalftoneSettings) {
  if (!source) throw new Error("Choose an image first.");
  // the dots don't depend on the file's DPI
  const key = JSON.stringify({ ...settings, dpi: 0 });
  if (cache?.key !== key) cache = { key, planes: buildPlanes(source, settings) };
  return cache.planes;
}

const info = (planes: Plane[]): PlaneInfo[] => planes.map(({ key, label, angle }) => ({ key, label, angle }));

const inches = (value: number) => String(Math.round(value * 10) / 10);
const sizeText = (s: HalftoneSettings) => `${inches(s.widthIn)} × ${inches(s.heightIn)} in`;
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The film's label, drawn once as a black-and-white mask (left of the top registration mark). */
function filmLabel(text: string, s: HalftoneSettings): FilmLabel | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  const maxWidth = Math.max(40, Math.round((s.widthIn / 2 + FILM_MARGIN_IN - 0.35) * s.dpi));
  let fontPx = Math.round(0.11 * s.dpi);
  const probe = new OffscreenCanvas(8, 8).getContext("2d");
  if (!probe) return null;
  probe.font = `600 ${fontPx}px sans-serif`;
  const measured = probe.measureText(text).width;
  if (measured > maxWidth) fontPx = Math.max(Math.round(0.05 * s.dpi), Math.floor((fontPx * maxWidth) / measured));
  probe.font = `600 ${fontPx}px sans-serif`;
  const width = Math.min(maxWidth, Math.ceil(probe.measureText(text).width) + 2);
  const height = Math.ceil(fontPx * 1.35);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.font = `600 ${fontPx}px sans-serif`;
  ctx.fillStyle = "#000";
  ctx.textBaseline = "top";
  ctx.fillText(text, 1, Math.round(fontPx * 0.15));
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = pixels[i * 4 + 3] > 110 ? 1 : 0;
  return { x: Math.round(0.1 * s.dpi), y: Math.round(0.08 * s.dpi), width, height, mask };
}

async function filmFile(plane: Plane, index: number, settings: HalftoneSettings, report: (fraction: number) => void) {
  const { width, height } = filmSize(settings);
  const name = plane.key === "ink" ? `INK ${settings.ink.toUpperCase()}` : plane.label.toUpperCase();
  const label = filmLabel(
    `${index}. ${name} · ${settings.lpi} LPI · ${plane.angle}° · ${sizeText(settings)} · ${settings.dpi} DPI`,
    settings
  );
  const blob = await encodePng({
    width,
    height,
    format: "bw",
    dpi: settings.dpi,
    row: (y, out) => filmRow(plane, settings, y, width, out, label),
    onProgress: report,
  });
  return { blob, name: `${sourceName}-film-${index}-${plane.key === "ink" ? "ink" : slug(plane.label)}.png` };
}

async function handle(message: WorkerRequest) {
  if (message.type === "source") {
    source = prepareSource({ width: message.width, height: message.height, data: new Uint8ClampedArray(message.buffer) });
    sourceName = slug(message.name.replace(/\.[a-z0-9]+$/i, "")) || "design";
    cache = null;
    return;
  }

  if (message.type === "render") {
    const s = message.settings;
    const planes = planesFor(s);
    const width = Math.max(1, Math.round(message.width));
    const height = Math.max(1, Math.round(message.height));
    if (width * height > 24_000_000) throw new Error("That view is too big to draw.");
    const { xIn, yIn, wIn } = message.region;
    const supersample = Math.max(1, Math.min(4, Math.floor(message.supersample)));
    // the viewer shows the print as it comes out: dots grown by the dot gain
    const { data, inkCoverage } = renderComposite(planes, s, { xIn, yIn, width, height, dpi: width / wIn }, placementFor(source!, s), {
      supersample,
      printed: true,
    });
    scope.postMessage({ type: "render", id: message.id, width, height, buffer: data.buffer, inkCoverage, planes: info(planes) }, [data.buffer]);
    return;
  }

  // export
  const s = message.settings;
  const planes = planesFor(s);
  const progress = (fraction: number, label: string) => scope.postMessage({ type: "progress", id: message.id, fraction, label });

  if (message.target === "dtf") {
    const { width, height } = outputPixels(s);
    const blob = await encodePng({
      width,
      height,
      format: "rgba",
      dpi: s.dpi,
      row: (y, out) => dtfRow(planes[0], s, y, width, out),
      onProgress: (f) => progress(f, "Making the DTF file"),
    });
    const name = `${sourceName}-dtf-${inches(s.widthIn)}x${inches(s.heightIn)}in-${s.lpi}lpi.png`;
    scope.postMessage({ type: "file", id: message.id, blob, name });
    return;
  }

  if (message.target === "films") {
    const files = [];
    for (let i = 0; i < planes.length; i++) {
      files.push(await filmFile(planes[i], i + 1, s, (f) => progress((i + f) / planes.length, `Film ${i + 1} of ${planes.length}`)));
    }
    const blob = await zipFiles(files);
    scope.postMessage({ type: "file", id: message.id, blob, name: `${sourceName}-screen-films-${s.lpi}lpi.zip` });
    return;
  }

  const key = message.target.slice("film:".length);
  const index = planes.findIndex((plane) => plane.key === key);
  if (index < 0) throw new Error("That film isn't part of these settings.");
  const file = await filmFile(planes[index], index + 1, s, (f) => progress(f, `Film ${index + 1}`));
  scope.postMessage({ type: "file", id: message.id, ...file });
}

scope.onmessage = (event) => {
  const message = event.data;
  handle(message).catch((error: unknown) => {
    const id = "id" in message ? message.id : 0;
    scope.postMessage({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
  });
};
