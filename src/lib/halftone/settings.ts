/**
 * Halftone Studio settings (Admin → Halftone Studio). Everything runs in the admin's browser; the
 * image never leaves it.
 */

export type PrintMethod = "dtf" | "screen";
export type ColourMode = "single" | "full";
export type DotShape = "round" | "ellipse" | "square" | "diamond" | "line";
export type SizeUnit = "in" | "cm";

/** The CMYK films' screen angles (and the white underbase's), in degrees. */
export interface FilmAngles {
  c: number;
  m: number;
  y: number;
  k: number;
  w: number;
}

export interface HalftoneSettings {
  method: PrintMethod;
  colour: ColourMode;
  /** The shirt's colour: it shows through between the dots. "#rrggbb". */
  garment: string;
  /** Single ink: the ink's colour. "#rrggbb". */
  ink: string;
  /** The print area, in inches (the image fits inside it, centred). */
  widthIn: number;
  heightIn: number;
  /** Pixels per inch of the downloaded file. */
  dpi: number;
  /** Halftone lines (rows of dots) per inch. */
  lpi: number;
  /** The screen angle for DTF and single-ink films, in degrees. */
  angle: number;
  /** Screen printing in full colour: each film's angle. */
  angles: FilmAngles;
  shape: DotShape;
  /** -100…100 */
  brightness: number;
  /** -100…100 */
  contrast: number;
  /** -100…100: lifts (+) or deepens (−) the midtones. */
  midtones: number;
  /** 0…100 */
  sharpen: number;
  /**
   * Tones this close to the shirt's lightness (% of the way to the farthest) get no ink, so the
   * shirt shows through: on a black shirt, the darks. Not used by full-colour screen printing.
   */
  knockout: number;
  /** Tones this far from the shirt (%) print solid: the dots have grown until they join. */
  solid: number;
  /** No dot is smaller than this (%): lighter tones get fewer dots of this size (tiny dots don't hold). */
  minDot: number;
  /** Dots never grow past this (%): 100 lets the lightest areas print solid. */
  maxDot: number;
  /** Shrinks midtone dots (%) to make up for dots spreading when printed. */
  dotGain: number;
  /** Screen printing in full colour: a white film printed first, under the colours (for dark shirts). */
  underbase: boolean;
  /** How much smaller (%) the underbase's dots are than the colours above it, so no white peeks out. */
  underbaseChoke: number;
}

export const LIMITS = {
  sizeIn: { min: 1, max: 24 },
  lpi: { min: 10, max: 85 },
  dpi: [300, 600, 720] as const,
};

export const SCREEN_ANGLES: FilmAngles = { c: 22.5, m: 52.5, y: 7.5, k: 82.5, w: 22.5 };

export const SHIRT_COLOURS: { name: string; hex: string }[] = [
  { name: "Black", hex: "#111111" },
  { name: "White", hex: "#ffffff" },
  { name: "Navy", hex: "#1c2541" },
  { name: "Grey", hex: "#9a9da3" },
  { name: "Maroon", hex: "#5c1a24" },
  { name: "Bottle green", hex: "#1f3b2d" },
  { name: "Beige", hex: "#d8c8a8" },
];

export const INK_COLOURS: { name: string; hex: string }[] = [
  { name: "White", hex: "#ffffff" },
  { name: "Black", hex: "#111111" },
  { name: "Lime", hex: "#d9ff3f" },
  { name: "Red", hex: "#d7263d" },
];

export const LPI_PRESETS: Record<PrintMethod, number[]> = {
  dtf: [25, 35, 45],
  screen: [35, 45, 55, 65],
};

/** The "Make it realistic" sliders' starting points for each method. */
export function adjustmentsFor(method: PrintMethod) {
  const dtf = method === "dtf";
  return {
    brightness: 0,
    midtones: 0,
    // DTF: the classic DTF halftone look (photo colours in round dots, darks left to the shirt,
    // highlights solid, any dot size). Screen: dots that hold on the mesh and allow for the press.
    contrast: dtf ? 0 : 10,
    sharpen: dtf ? 0 : 30,
    knockout: 10,
    solid: 80,
    minDot: dtf ? 0 : 10,
    maxDot: dtf ? 100 : 95,
    dotGain: dtf ? 0 : 15,
  };
}

/** Starting points from DTF and screen printing guides; tune them with a test print. */
export function defaultsFor(method: PrintMethod, base?: Partial<HalftoneSettings>): HalftoneSettings {
  const dtf = method === "dtf";
  return {
    colour: "full",
    garment: "#111111",
    ink: "#ffffff",
    widthIn: 10,
    heightIn: 12,
    shape: "round",
    underbase: true,
    underbaseChoke: 8,
    angles: { ...SCREEN_ANGLES },
    ...base,
    ...adjustmentsFor(method),
    method,
    dpi: dtf ? 300 : 600,
    lpi: dtf ? 35 : 45,
    angle: 22.5,
  };
}

/** "#1c2541" → [28, 37, 65]; anything else is black. */
export function hexToRgb(hex: string): [number, number, number] {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return [0, 0, 0];
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Perceived lightness 0…1 of a "#rrggbb" colour. */
export function lightness(hex: string) {
  const [r, g, b] = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** A dark shirt needs the white underbase (screen printing) and light ink (single ink). */
export function isDarkShirt(hex: string) {
  return lightness(hex) < 0.5;
}

export function clampNumber(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

/** The download's size in pixels. */
export function outputPixels(settings: Pick<HalftoneSettings, "widthIn" | "heightIn" | "dpi">) {
  return { width: Math.round(settings.widthIn * settings.dpi), height: Math.round(settings.heightIn * settings.dpi) };
}

/** Screen printing: a mesh of about 4–5 × the LPI holds the dots. */
export function meshFor(lpi: number) {
  return { from: Math.round((lpi * 4) / 10) * 10, to: Math.round((lpi * 5) / 10) * 10 };
}
