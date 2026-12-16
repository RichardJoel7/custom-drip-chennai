/**
 * The halftone engine: turns an image into dots on a rotated grid (one grid per ink), sized by the
 * tone under each dot. Plain functions over typed arrays, so it runs in a Web Worker (and in tests).
 *
 * Coordinates are in inches across the print area; a grid cell is 1/LPI inches wide. The image is
 * fitted inside the print area, centred. Coverage is 0…255 per cell.
 */
import { hexToRgb, type DotShape, type HalftoneSettings } from "./settings";

export interface SourceImage {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel. */
  data: Uint8ClampedArray | Uint8Array;
}

/**
 * The image's pixels, plus summed-area tables (colour premultiplied by alpha): the average of any
 * box in constant time.
 */
export interface PreparedSource {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel: the colours inside full-colour dots. */
  data: Uint8ClampedArray | Uint8Array;
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  a: Uint32Array;
}

export type Rgb = [number, number, number];

/** Full-colour DTF: each dot shows the photo itself, through the dot like a stencil. */
export interface PhotoColours {
  source: PreparedSource;
  place: Placement;
  /** The brightness/contrast/midtones curve, applied to the photo's colours too. */
  curve: (v: number) => number;
}

/** One ink's dots: a grid of cells at the ink's angle, each with its dot size. */
export interface Plane {
  key: "ink" | "photo" | "w" | "c" | "m" | "y" | "k";
  label: string;
  angle: number;
  cos: number;
  sin: number;
  /** Cell size, inches. */
  cell: number;
  i0: number;
  j0: number;
  ni: number;
  nj: number;
  cov: Uint8Array;
  /** Full-colour DTF: the dots show the photo's colours. Otherwise they're the plane's ink. */
  photo: PhotoColours | null;
  ink: Rgb;
  /** cover: the ink hides what's under it; multiply: a transparent process ink on top. */
  blend: "cover" | "multiply";
}

export interface Placement {
  /** The image's rectangle inside the print area, inches. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Source pixels per inch. */
  pxPerIn: number;
}

/** Process ink colours for the on-screen preview of CMYK films. */
const PROCESS_INKS: Record<"c" | "m" | "y" | "k", Rgb> = {
  c: [0, 174, 239],
  m: [236, 0, 140],
  y: [255, 242, 0],
  k: [35, 31, 32],
};

const WHITE: Rgb = [255, 255, 255];

// ----- source -----------------------------------------------------------------------------------

export function prepareSource(src: SourceImage): PreparedSource {
  const { width: w, height: h, data } = src;
  const stride = w + 1;
  const size = stride * (h + 1);
  const r = new Uint32Array(size);
  const g = new Uint32Array(size);
  const b = new Uint32Array(size);
  const a = new Uint32Array(size);
  for (let y = 0; y < h; y++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sa = 0;
    const row = (y + 1) * stride;
    const above = y * stride;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const alpha = data[p + 3];
      sr += Math.round((data[p] * alpha) / 255);
      sg += Math.round((data[p + 1] * alpha) / 255);
      sb += Math.round((data[p + 2] * alpha) / 255);
      sa += alpha;
      r[row + x + 1] = r[above + x + 1] + sr;
      g[row + x + 1] = g[above + x + 1] + sg;
      b[row + x + 1] = b[above + x + 1] + sb;
      a[row + x + 1] = a[above + x + 1] + sa;
    }
  }
  return { width: w, height: h, data, r, g, b, a };
}

/**
 * The photo's colour (0…255, through the tone curve) at a point in inches, blended from the four
 * nearest pixels. False outside the photo or where it's mostly transparent: dots stop crisply
 * at its edges.
 */
function samplePhoto(photo: PhotoColours, xIn: number, yIn: number, out: Float64Array) {
  const { source, place, curve } = photo;
  const { width: w, height: h, data } = source;
  const sx = (xIn - place.x) * place.pxPerIn - 0.5;
  const sy = (yIn - place.y) * place.pxPerIn - 0.5;
  if (sx < -0.5 || sy < -0.5 || sx > w - 0.5 || sy > h - 0.5) return false;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let j = 0; j < 2; j++) {
    const yy = Math.min(h - 1, Math.max(0, y0 + j));
    const wy = j ? fy : 1 - fy;
    for (let i = 0; i < 2; i++) {
      const xx = Math.min(w - 1, Math.max(0, x0 + i));
      const p = (yy * w + xx) * 4;
      const weight = data[p + 3] * wy * (i ? fx : 1 - fx);
      r += data[p] * weight;
      g += data[p + 1] * weight;
      b += data[p + 2] * weight;
      a += weight;
    }
  }
  if (a < 127.5) return false;
  out[0] = curve(r / a / 255) * 255;
  out[1] = curve(g / a / 255) * 255;
  out[2] = curve(b / a / 255) * 255;
  return true;
}

/**
 * The average colour (0…1, not premultiplied) and coverage (0…1) of a box of source pixels.
 * Parts of the box outside the image count as transparent.
 */
function boxMean(ps: PreparedSource, x0: number, y0: number, x1: number, y1: number, out: Float64Array) {
  const X0 = Math.floor(x0);
  const Y0 = Math.floor(y0);
  const X1 = Math.max(X0 + 1, Math.ceil(x1));
  const Y1 = Math.max(Y0 + 1, Math.ceil(y1));
  const area = (X1 - X0) * (Y1 - Y0);
  const cx0 = Math.min(ps.width, Math.max(0, X0));
  const cx1 = Math.min(ps.width, Math.max(0, X1));
  const cy0 = Math.min(ps.height, Math.max(0, Y0));
  const cy1 = Math.min(ps.height, Math.max(0, Y1));
  if (cx1 <= cx0 || cy1 <= cy0) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return;
  }
  const s = ps.width + 1;
  const i00 = cy0 * s + cx0;
  const i01 = cy0 * s + cx1;
  const i10 = cy1 * s + cx0;
  const i11 = cy1 * s + cx1;
  const sa = ps.a[i11] - ps.a[i01] - ps.a[i10] + ps.a[i00];
  if (sa === 0) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return;
  }
  out[0] = (ps.r[i11] - ps.r[i01] - ps.r[i10] + ps.r[i00]) / sa;
  out[1] = (ps.g[i11] - ps.g[i01] - ps.g[i10] + ps.g[i00]) / sa;
  out[2] = (ps.b[i11] - ps.b[i01] - ps.b[i10] + ps.b[i00]) / sa;
  out[3] = sa / (255 * area);
}

/** Where the image sits in the print area: as large as fits, centred. */
export function placementFor(src: { width: number; height: number }, s: Pick<HalftoneSettings, "widthIn" | "heightIn">): Placement {
  const imageAspect = src.width / src.height;
  const areaAspect = s.widthIn / s.heightIn;
  const width = imageAspect > areaAspect ? s.widthIn : s.heightIn * imageAspect;
  const height = imageAspect > areaAspect ? s.widthIn / imageAspect : s.heightIn;
  return { x: (s.widthIn - width) / 2, y: (s.heightIn - height) / 2, width, height, pxPerIn: src.width / width };
}

// ----- tone and colour --------------------------------------------------------------------------

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Brightness, contrast and midtones, as one curve 0…1 → 0…1. */
export function toneCurve(s: Pick<HalftoneSettings, "brightness" | "contrast" | "midtones">) {
  const lift = (s.brightness / 100) * 0.4;
  const k = s.contrast / 100;
  const factor = k >= 0 ? 1 + k * 2 : 1 + k;
  const gamma = Math.pow(2, (-s.midtones / 100) * 1.2);
  const lut = new Float64Array(1025);
  for (let i = 0; i <= 1024; i++) lut[i] = Math.pow(clamp01((i / 1024 + lift - 0.5) * factor + 0.5), gamma);
  return (v: number) => lut[Math.round(clamp01(v) * 1024)];
}

const WEIGHTS: Rgb = [0.299, 0.587, 0.114];

/**
 * Single ink on a shirt: how much ink (0…1) makes the shirt look most like the image's colour.
 * White ink on black: the lighter, the more ink. Black ink on white: the darker, the more ink.
 */
export function singleInkCoverage(p: ArrayLike<number>, garment: Rgb, ink: Rgb) {
  let num = 0;
  let den = 0;
  for (let k = 0; k < 3; k++) {
    const d = (ink[k] - garment[k]) / 255;
    num += WEIGHTS[k] * (p[k] - garment[k] / 255) * d;
    den += WEIGHTS[k] * d * d;
  }
  return den < 1e-4 ? 0 : clamp01(num / den);
}

/**
 * How much of its cell a round dot covers once grown to t (0…1) of its full size: a circle up to
 * 78.5%, then it meets its neighbours and the corners close in, solid at 1. The curve of classic
 * halftone filters: midtones well covered, highlights rolling smoothly into solid.
 */
export function roundDotCoverage(t: number) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const r2 = t / 2; // radius² in cells: at t = 1 the circle reaches the cell's corners
  if (r2 <= 0.25) return Math.PI * r2;
  const r = Math.sqrt(r2);
  const angle = Math.acos(0.5 / r);
  return Math.min(1, Math.PI * r2 - 4 * r2 * (angle - Math.sin(angle) * Math.cos(angle)));
}

/** How far a lightness is from the shirt's, 0…1: on a black shirt light is far, on a white one dark. */
export function shirtDistance(lum: number, shirtLum: number) {
  return Math.abs(lum - shirtLum) / Math.max(shirtLum, 1 - shirtLum, 1e-6);
}

/** Distance from the shirt (0…1) → ink coverage: none close to the shirt, solid far from it. */
export function toneRange(d: number, s: Pick<HalftoneSettings, "knockout" | "solid">) {
  const lo = s.knockout / 100;
  const hi = Math.max(lo + 0.01, s.solid / 100);
  return roundDotCoverage((d - lo) / (hi - lo));
}

/**
 * Screen printing in full colour on a dark shirt: the smallest white underbase dot (0…1) and the
 * colour the inks on it must make so that, seen from a distance, dot and shirt together match the
 * image's colour. Colours close to the shirt's need
 * almost no ink, so the shirt shows through (on black, a dark grey is a small white dot).
 * No ink is darker than black ink, so anything darker than both the shirt and black ink is
 * left to the shirt (on a black shirt, black areas get no ink at all).
 */
export function knockout(p: ArrayLike<number>, garment: Rgb, dot: Float64Array) {
  let c = 0;
  for (let k = 0; k < 3; k++) {
    const g = garment[k] / 255;
    const darkest = PROCESS_INKS.k[k] / 255;
    const diff = p[k] - g;
    const need = diff > 0 ? (g < 1 ? diff / (1 - g) : 0) : g > darkest ? (g - Math.max(p[k], darkest)) / (g - darkest) : 0;
    if (need > c) c = need;
  }
  for (let k = 0; k < 3; k++) {
    const g = garment[k] / 255;
    dot[k] = c > 1e-6 ? clamp01(g + (p[k] - g) / c) : g;
  }
  return clamp01(c);
}

/** RGB (0…1) → CMYK (0…1), all the black in K. */
export function toCmyk(p: ArrayLike<number>, out: Float64Array) {
  const k = 1 - Math.max(p[0], p[1], p[2]);
  if (k >= 0.9999) {
    out[0] = out[1] = out[2] = 0;
    out[3] = 1;
    return;
  }
  out[0] = (1 - p[0] - k) / (1 - k);
  out[1] = (1 - p[1] - k) / (1 - k);
  out[2] = (1 - p[2] - k) / (1 - k);
  out[3] = k;
}

/**
 * Dot gain as a curve: a dot of coverage c prints at 1 − (1 − c)^γ, with γ set so a 50% dot
 * prints at 50% + gain (how dot gain is quoted). Always increasing, at any gain.
 */
function gainExponent(dotGain: number) {
  const g = Math.min(Math.max(dotGain, 0), 45) / 100;
  return -Math.log2(0.5 - g);
}

/** How much of the shirt a dot of coverage c (0…1) covers once printed, after it spreads. */
export function printedCoverage(c: number, dotGain: number) {
  return c <= 0 ? 0 : c >= 1 ? 1 : 1 - Math.pow(1 - c, gainExponent(dotGain));
}

/**
 * Dot gain compensation, then the smallest and largest dot. Tones lighter than the smallest dot
 * print as some cells with the smallest dot and the rest with none: `dither` (0…1, per cell)
 * picks which, so the tone holds without a hard edge. Without `dither` they print no dot.
 */
export function finishCoverage(c: number, s: Pick<HalftoneSettings, "dotGain" | "minDot" | "maxDot">, dither?: number) {
  let v = c <= 0 ? 0 : c >= 1 ? 1 : 1 - Math.pow(1 - c, 1 / gainExponent(s.dotGain));
  const min = s.minDot / 100;
  if (v < min) return dither !== undefined && v / min > dither ? min : 0;
  if (v * 100 > s.maxDot) v = s.maxDot / 100;
  return clamp01(v);
}

/** A threshold (0…1) for each cell, evenly spread among neighbours (interleaved gradient noise). */
function cellDither(i: number, j: number) {
  const a = 0.06711056 * i + 0.00583715 * j;
  const b = 52.9829189 * (a - Math.floor(a));
  return b - Math.floor(b);
}

// ----- dot shapes ------------------------------------------------------------------------------

const SHAPES: DotShape[] = ["round", "ellipse", "square", "diamond", "line"];

/** The order in which a cell fills with ink, by shape (u, v: −0.5…0.5 across the cell). */
function spotValue(shape: number, u: number, v: number) {
  const au = u < 0 ? -u : u;
  const av = v < 0 ? -v : v;
  switch (shape) {
    case 0: // round: circles that grow until they touch, leaving star-shaped gaps that close last
      return u * u + v * v;
    case 1: // ellipse: dots that chain along the angle
      return u * u + v * v * 1.8;
    case 2: // square
      return au > av ? au : av;
    case 3: // diamond
      return au + av;
    default: // line
      return av;
  }
}

/** For each coverage 0…255, the spot value below which a pixel is inked: exact dot areas, any shape. */
const thresholdCache = new Map<number, Float64Array>();
function thresholds(shape: number) {
  const cached = thresholdCache.get(shape);
  if (cached) return cached;
  const n = 128;
  const values = new Float64Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) values[y * n + x] = spotValue(shape, (x + 0.5) / n - 0.5, (y + 0.5) / n - 0.5);
  }
  values.sort();
  const out = new Float64Array(256);
  out[0] = -Infinity;
  for (let c = 1; c < 256; c++) out[c] = values[Math.max(0, Math.ceil((c / 255) * values.length) - 1)];
  out[255] = Infinity;
  thresholdCache.set(shape, out);
  return out;
}

// ----- planes ----------------------------------------------------------------------------------

type PlaneSpec = Pick<Plane, "key" | "label" | "angle" | "ink" | "blend"> & { photo?: boolean };

/** Which inks the settings print, in printing order. */
export function planeSpecs(s: HalftoneSettings): PlaneSpec[] {
  if (s.colour === "single") {
    return [{ key: "ink", label: "Ink", angle: s.angle, ink: hexToRgb(s.ink), blend: "cover" }];
  }
  if (s.method === "dtf") {
    return [{ key: "photo", label: "Photo dots", angle: s.angle, ink: WHITE, blend: "cover", photo: true }];
  }
  return [
    ...(s.underbase ? [{ key: "w", label: "White underbase", angle: s.angles.w, ink: WHITE, blend: "cover" } as PlaneSpec] : []),
    { key: "y", label: "Yellow", angle: s.angles.y, ink: PROCESS_INKS.y, blend: "multiply" },
    { key: "m", label: "Magenta", angle: s.angles.m, ink: PROCESS_INKS.m, blend: "multiply" },
    { key: "c", label: "Cyan", angle: s.angles.c, ink: PROCESS_INKS.c, blend: "multiply" },
    { key: "k", label: "Black", angle: s.angles.k, ink: PROCESS_INKS.k, blend: "multiply" },
  ];
}

/** Every ink's dot grid, sized from the image. The slow part (but well under a second). */
export function buildPlanes(ps: PreparedSource, s: HalftoneSettings): Plane[] {
  const place = placementFor(ps, s);
  const cell = 1 / s.lpi;
  const curve = toneCurve(s);
  const sharpen = (s.sharpen / 100) * 1.5;
  const garment = hexToRgb(s.garment);
  const ink = hexToRgb(s.ink);
  const shirtLum = (WEIGHTS[0] * garment[0] + WEIGHTS[1] * garment[1] + WEIGHTS[2] * garment[2]) / 255;
  const half = Math.max(0.5, 0.5 * cell * place.pxPerIn);
  const wide = half * 3;
  const near = new Float64Array(4);
  const around = new Float64Array(4);
  const colour = new Float64Array(3);
  const dot = new Float64Array(3);
  const cmyk = new Float64Array(4);
  const choke = 1 - s.underbaseChoke / 100;

  return planeSpecs(s).map((spec) => {
    const rad = (spec.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // the cells covering the print area: its corners in grid units
    let umin = Infinity;
    let umax = -Infinity;
    let vmin = Infinity;
    let vmax = -Infinity;
    for (const [x, y] of [
      [0, 0],
      [s.widthIn, 0],
      [0, s.heightIn],
      [s.widthIn, s.heightIn],
    ]) {
      const u = (x * cos + y * sin) / cell;
      const v = (-x * sin + y * cos) / cell;
      umin = Math.min(umin, u);
      umax = Math.max(umax, u);
      vmin = Math.min(vmin, v);
      vmax = Math.max(vmax, v);
    }
    const i0 = Math.floor(umin) - 1;
    const j0 = Math.floor(vmin) - 1;
    const ni = Math.floor(umax) + 2 - i0;
    const nj = Math.floor(vmax) + 2 - j0;
    const cov = new Uint8Array(ni * nj);

    for (let j = 0; j < nj; j++) {
      for (let i = 0; i < ni; i++) {
        const u = (i0 + i + 0.5) * cell;
        const v = (j0 + j + 0.5) * cell;
        const x = u * cos - v * sin;
        const y = u * sin + v * cos;
        // outside the image (with a cell to spare): no dot
        if (x < place.x - cell || x > place.x + place.width + cell || y < place.y - cell || y > place.y + place.height + cell) {
          continue;
        }
        const sx = (x - place.x) * place.pxPerIn;
        const sy = (y - place.y) * place.pxPerIn;
        boxMean(ps, sx - half, sy - half, sx + half, sy + half, near);
        const alpha = near[3];
        if (alpha <= 0.002) continue;
        if (sharpen > 0) boxMean(ps, sx - wide, sy - wide, sx + wide, sy + wide, around);
        for (let k = 0; k < 3; k++) {
          const sharp = sharpen > 0 && around[3] > 0 ? near[k] + sharpen * (near[k] - around[k]) : near[k];
          colour[k] = curve(sharp);
        }

        let c = 0;
        const at = j * ni + i;
        switch (spec.key) {
          case "ink":
            c = toneRange(singleInkCoverage(colour, garment, ink), s) * alpha;
            break;
          case "photo": {
            // the dot's size from the area's lightness; its edge follows the photo's own (when drawn)
            const lum = WEIGHTS[0] * colour[0] + WEIGHTS[1] * colour[1] + WEIGHTS[2] * colour[2];
            c = toneRange(shirtDistance(lum, shirtLum), s);
            break;
          }
          case "w":
            c = knockout(colour, garment, dot) * alpha * choke;
            break;
          default: {
            // over the white underbase the inks make up the dot's colour; on a light shirt, the image's
            if (s.underbase) {
              if (knockout(colour, garment, dot) * alpha < 0.01) break;
              toCmyk(dot, cmyk);
            } else {
              toCmyk(colour, cmyk);
            }
            c = cmyk[spec.key === "c" ? 0 : spec.key === "m" ? 1 : spec.key === "y" ? 2 : 3] * alpha;
          }
        }
        cov[at] = Math.round(finishCoverage(c, s, cellDither(i0 + i, j0 + j)) * 255);
      }
    }

    const photo = spec.photo ? { source: ps, place, curve } : null;
    return { key: spec.key, label: spec.label, angle: spec.angle, cos, sin, cell, i0, j0, ni, nj, cov, photo, ink: spec.ink, blend: spec.blend };
  });
}

// ----- rendering -------------------------------------------------------------------------------

/**
 * Walks one row of pixels through a plane: calls `hit(x)` for each inked pixel.
 * x, y: the row's first pixel centre in inches; step: inches per pixel.
 * `spread`: maps each dot's coverage to a bigger one (the preview's dot gain).
 */
function walkRow(
  plane: Plane,
  shape: number,
  xIn: number,
  yIn: number,
  step: number,
  count: number,
  hit: (x: number) => void,
  spread?: Uint8Array
) {
  const thr = thresholds(shape);
  const inv = 1 / plane.cell;
  let u = (xIn * plane.cos + yIn * plane.sin) * inv;
  let v = (-xIn * plane.sin + yIn * plane.cos) * inv;
  const du = plane.cos * step * inv;
  const dv = -plane.sin * step * inv;
  const { i0, j0, ni, nj, cov } = plane;
  for (let x = 0; x < count; x++, u += du, v += dv) {
    const fi = Math.floor(u);
    const fj = Math.floor(v);
    const i = fi - i0;
    const j = fj - j0;
    if (i < 0 || j < 0 || i >= ni || j >= nj) continue;
    const at = j * ni + i;
    const c = spread ? spread[cov[at]] : cov[at];
    if (c === 0) continue;
    if (c === 255 || spotValue(shape, u - fi - 0.5, v - fj - 0.5) <= thr[c]) hit(x);
  }
}

const shapeIndex = (shape: DotShape) => Math.max(0, SHAPES.indexOf(shape));

export interface Region {
  /** Top-left of the region, inches from the print area's top-left. */
  xIn: number;
  yIn: number;
  width: number;
  height: number;
  dpi: number;
}

/**
 * The print for the preview: RGBA, transparent where the shirt shows (so it can be shown over
 * the shirt's colour or a checkerboard; over the shirt it's exactly the printed shirt). Also
 * reports how much of the image area gets ink. With `supersample` k > 1, each pixel is the
 * average of k×k dots' worth of pixels (the region's dpi is the shown resolution): how the print
 * looks from a little way off, without the moiré of a plain shrink. With `printed`, dots grow by
 * the dot gain, as they will on the shirt; without, they are the file's dots.
 */
export function renderComposite(
  planes: Plane[],
  s: HalftoneSettings,
  region: Region,
  place: Placement,
  { supersample = 1, printed = false }: { supersample?: number; printed?: boolean } = {}
) {
  const { width, height } = region;
  const k = Math.max(1, Math.floor(supersample));
  let spread: Uint8Array | undefined;
  if (printed && s.dotGain > 0) {
    spread = new Uint8Array(256);
    for (let c = 1; c < 256; c++) spread[c] = Math.max(1, Math.round(printedCoverage(c / 255, s.dotGain) * 255));
  }
  const subWidth = width * k;
  const step = 1 / (region.dpi * k);
  const out = new Uint8ClampedArray(width * height * 4);
  const garment = hexToRgb(s.garment);
  const shape = shapeIndex(s.shape);
  const row = new Float64Array(subWidth * 3);
  const inked = new Uint8Array(subWidth);
  const sums = new Float64Array(width * 4); // r, g, b of the inked sub-pixels, and how many
  const colour = new Float64Array(3);
  const xIn = region.xIn + 0.5 * step;
  let imagePixels = 0;
  let inkedPixels = 0;

  for (let y = 0; y < height; y++) {
    sums.fill(0);
    for (let sub = 0; sub < k; sub++) {
      for (let x = 0; x < subWidth; x++) {
        row[x * 3] = garment[0];
        row[x * 3 + 1] = garment[1];
        row[x * 3 + 2] = garment[2];
      }
      inked.fill(0);
      const yIn = region.yIn + (y * k + sub + 0.5) * step;
      if (yIn >= 0 && yIn <= s.heightIn) {
        for (const plane of planes) {
          walkRow(plane, shape, xIn, yIn, step, subWidth, (x) => {
            const px = xIn + x * step;
            if (px < 0 || px > s.widthIn) return;
            let r = plane.ink[0];
            let g = plane.ink[1];
            let b = plane.ink[2];
            if (plane.photo) {
              if (!samplePhoto(plane.photo, px, yIn, colour)) return;
              r = colour[0];
              g = colour[1];
              b = colour[2];
            }
            inked[x] = 1;
            if (plane.blend === "cover") {
              row[x * 3] = r;
              row[x * 3 + 1] = g;
              row[x * 3 + 2] = b;
            } else {
              row[x * 3] = (row[x * 3] * r) / 255;
              row[x * 3 + 1] = (row[x * 3 + 1] * g) / 255;
              row[x * 3 + 2] = (row[x * 3 + 2] * b) / 255;
            }
          }, spread);
        }
      }
      const inImageRow = yIn >= place.y && yIn <= place.y + place.height;
      for (let x = 0; x < subWidth; x++) {
        if (inked[x]) {
          const o = Math.floor(x / k) * 4;
          sums[o] += row[x * 3];
          sums[o + 1] += row[x * 3 + 1];
          sums[o + 2] += row[x * 3 + 2];
          sums[o + 3]++;
        }
        if (inImageRow) {
          const px = xIn + x * step;
          if (px >= place.x && px <= place.x + place.width) {
            imagePixels++;
            inkedPixels += inked[x];
          }
        }
      }
    }
    const area = k * k;
    for (let x = 0; x < width; x++) {
      const count = sums[x * 4 + 3];
      if (count === 0) continue;
      const p = (y * width + x) * 4;
      out[p] = sums[x * 4] / count;
      out[p + 1] = sums[x * 4 + 1] / count;
      out[p + 2] = sums[x * 4 + 2] / count;
      out[p + 3] = (count / area) * 255;
    }
  }
  return { data: out, inkCoverage: imagePixels ? inkedPixels / imagePixels : 0 };
}

const photoColour = new Float64Array(3);

/**
 * One row of the DTF file: where there's a dot, the photo's colour (full colour) or the ink's;
 * transparent elsewhere. Hard edges, no half-transparent pixels.
 */
export function dtfRow(plane: Plane, s: HalftoneSettings, y: number, width: number, out: Uint8Array) {
  out.fill(0);
  const step = 1 / s.dpi;
  const yIn = (y + 0.5) * step;
  walkRow(plane, shapeIndex(s.shape), 0.5 * step, yIn, step, width, (x) => {
    const p = x * 4;
    if (plane.photo) {
      if (!samplePhoto(plane.photo, (x + 0.5) * step, yIn, photoColour)) return;
      out[p] = Math.round(photoColour[0]);
      out[p + 1] = Math.round(photoColour[1]);
      out[p + 2] = Math.round(photoColour[2]);
    } else {
      out[p] = plane.ink[0];
      out[p + 1] = plane.ink[1];
      out[p + 2] = plane.ink[2];
    }
    out[p + 3] = 255;
  });
}

/** Films get a margin for registration marks and a label. */
export const FILM_MARGIN_IN = 0.5;

export interface FilmLabel {
  /** Top-left, pixels from the film's top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 1 = black. */
  mask: Uint8Array;
}

export function filmSize(s: HalftoneSettings) {
  return {
    width: Math.round((s.widthIn + 2 * FILM_MARGIN_IN) * s.dpi),
    height: Math.round((s.heightIn + 2 * FILM_MARGIN_IN) * s.dpi),
  };
}

/** Registration marks: a ring with a cross, centred in each margin. */
function registrationInk(xIn: number, yIn: number, s: HalftoneSettings, line: number) {
  const m = FILM_MARGIN_IN;
  const marks: [number, number][] = [
    [s.widthIn / 2, -m / 2],
    [s.widthIn / 2, s.heightIn + m / 2],
    [-m / 2, s.heightIn / 2],
    [s.widthIn + m / 2, s.heightIn / 2],
  ];
  for (const [cx, cy] of marks) {
    const dx = xIn - cx;
    const dy = yIn - cy;
    if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) continue;
    const ring = Math.abs(Math.sqrt(dx * dx + dy * dy) - 0.12);
    if (ring <= line / 2) return true;
    if ((Math.abs(dx) <= line / 2 && Math.abs(dy) <= 0.18) || (Math.abs(dy) <= line / 2 && Math.abs(dx) <= 0.18)) return true;
  }
  return false;
}

/**
 * One row of a film positive, packed 1 bit a pixel as PNG wants it (0 = black = ink, 1 = clear),
 * with the margin's registration marks and label.
 */
export function filmRow(plane: Plane, s: HalftoneSettings, y: number, width: number, out: Uint8Array, label: FilmLabel | null) {
  out.fill(255);
  const step = 1 / s.dpi;
  const yIn = (y + 0.5) * step - FILM_MARGIN_IN;
  const ink = (x: number) => {
    out[x >> 3] &= ~(0x80 >> (x & 7));
  };
  if (yIn >= 0 && yIn <= s.heightIn) {
    const first = Math.round(FILM_MARGIN_IN * s.dpi);
    const count = Math.round(s.widthIn * s.dpi);
    walkRow(plane, shapeIndex(s.shape), 0.5 * step, yIn, step, count, (x) => ink(first + x));
  }
  // marks and label only live in the margins
  const line = Math.max(2 / s.dpi, 0.008);
  const nearMarkRow =
    Math.abs(yIn + FILM_MARGIN_IN / 2) <= 0.2 ||
    Math.abs(yIn - s.heightIn - FILM_MARGIN_IN / 2) <= 0.2 ||
    Math.abs(yIn - s.heightIn / 2) <= 0.2;
  if (nearMarkRow) {
    for (let x = 0; x < width; x++) {
      if (registrationInk((x + 0.5) * step - FILM_MARGIN_IN, yIn, s, line)) ink(x);
    }
  }
  if (label && y >= label.y && y < label.y + label.height) {
    const ly = y - label.y;
    for (let x = 0; x < label.width && label.x + x < width; x++) {
      if (label.mask[ly * label.width + x]) ink(label.x + x);
    }
  }
}
