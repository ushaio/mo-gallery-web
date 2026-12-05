export interface LabColor {
  l: number
  a: number
  b: number
}

const srgbToLinearLUT = new Float64Array(256)
for (let i = 0; i < 256; i++) {
  const u = i / 255
  srgbToLinearLUT[i] = u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4)
}

const LAB_TRANSFER_STEPS = 8192
const labTransferLUT = new Float64Array(LAB_TRANSFER_STEPS)

function labTransferExact(t: number): number {
  if (t > 0.008856) {
    return Math.cbrt(t)
  }
  return 7.787 * t + 16.0 / 116.0
}

for (let i = 0; i < LAB_TRANSFER_STEPS; i++) {
  labTransferLUT[i] = labTransferExact(i / (LAB_TRANSFER_STEPS - 1))
}

function labTransfer(t: number): number {
  let index = Math.floor(t * (LAB_TRANSFER_STEPS - 1))
  if (index < 0) {
    index = 0
  } else if (index >= LAB_TRANSFER_STEPS) {
    index = LAB_TRANSFER_STEPS - 1
  }
  return labTransferLUT[index]
}

export function srgbToLab(r: number, g: number, b: number): LabColor {
  const linearR = srgbToLinearLUT[r]
  const linearG = srgbToLinearLUT[g]
  const linearB = srgbToLinearLUT[b]

  const x = (linearR * 0.4124564 + linearG * 0.3575761 + linearB * 0.1804375) / 0.95047
  const y = linearR * 0.2126729 + linearG * 0.7151522 + linearB * 0.0721750
  const z = (linearR * 0.0193339 + linearG * 0.1191920 + linearB * 0.9503041) / 1.08883

  const fx = labTransfer(x)
  const fy = labTransfer(y)
  const fz = labTransfer(z)

  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  }
}

export function deltaE76(c1: LabColor, c2: LabColor): number {
  const dl = c1.l - c2.l
  const da = c1.a - c2.a
  const db = c1.b - c2.b
  return Math.sqrt(dl * dl + da * da + db * db)
}

export const PALETTE_TOLERANCE_MIN = 0
export const PALETTE_TOLERANCE_MAX = 100
export const PALETTE_TOLERANCE_DEFAULT = 30

export interface PaletteFilter {
  color: string
  tolerance: number
}

export function isPaletteColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value)
}

export function parsePaletteFilter(color?: string, tolerance?: string | number): PaletteFilter | undefined {
  if (color === undefined && tolerance === undefined) return undefined
  const threshold = typeof tolerance === 'string' && /^\d+$/.test(tolerance) ? Number(tolerance) : tolerance
  if (!color || !isPaletteColor(color) || typeof threshold !== 'number' || !Number.isInteger(threshold)
    || threshold < PALETTE_TOLERANCE_MIN || threshold > PALETTE_TOLERANCE_MAX) {
    throw new Error('Invalid palette color or tolerance')
  }
  return { color: color.toLowerCase(), tolerance: threshold }
}

export function hexToLab(hex: string): LabColor {
  const rgb = Number.parseInt(hex.slice(1), 16)
  return srgbToLab((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255)
}

export function createPaletteMatcher(filter: PaletteFilter): (colors: readonly string[] | null | undefined) => boolean {
  parsePaletteFilter(filter.color, filter.tolerance)
  const target = hexToLab(filter.color)
  const threshold = filter.tolerance
  return (colors) => colors?.some((color) => isPaletteColor(color) && deltaE76(hexToLab(color), target) <= threshold) ?? false
}
