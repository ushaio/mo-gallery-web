import { srgbToLab, deltaE76, type LabColor } from './colors'
import ExifReader from 'exifreader'
import sharp, { type Metadata } from 'sharp'

import { parseExifDate } from './exif-json'
import {
  SERVER_AVIF_DEFAULT_QUALITY,
  SERVER_AVIF_MAX_ROUNDS,
  SERVER_AVIF_MIN_LONG_EDGE,
  SERVER_AVIF_MIN_QUALITY,
  SERVER_AVIF_QUALITY_STEP,
  SERVER_MAX_IMAGE_DIMENSION,
  SERVER_SHARP_TIMEOUT_MS,
  THUMBNAIL_AVIF_QUALITY,
  THUMBNAIL_SIZE,
  THUMBNAIL_WEBP_QUALITY,
  type CompressionOutputFormat,
  type ExifData,
} from './types'

// ---------------------------------------------------------------------------
// EXIF 提取（exifreader）
// ---------------------------------------------------------------------------

function getGpsDateStampDescription(tags: unknown): string | undefined {
  if (!tags || typeof tags !== 'object') {
    return undefined
  }

  const maybeDateStamp = (tags as Record<string, unknown>).GPSDateStamp
  if (!maybeDateStamp || typeof maybeDateStamp !== 'object') {
    return undefined
  }

  const description = (maybeDateStamp as Record<string, unknown>).description
  return typeof description === 'string' ? description : undefined
}

/**
 * Extract EXIF data from image buffer
 */
export async function extractExifData(buffer: Buffer): Promise<ExifData> {
  try {
    const tags = ExifReader.load(buffer, { expanded: true })

    const exifData: ExifData = {}

    // Camera information
    if (tags.exif?.Make?.description) {
      exifData.cameraMake = tags.exif.Make.description
    }
    if (tags.exif?.Model?.description) {
      exifData.cameraModel = tags.exif.Model.description
    }
    if (tags.exif?.LensModel?.description) {
      exifData.lens = tags.exif.LensModel.description
    }

    // Shooting parameters
    if (tags.exif?.FocalLength?.description) {
      exifData.focalLength = tags.exif.FocalLength.description
    }
    if (tags.exif?.FNumber?.description) {
      exifData.aperture = `f/${tags.exif.FNumber.description}`
    }
    if (tags.exif?.ExposureTime?.description) {
      exifData.shutterSpeed = tags.exif.ExposureTime.description
    }
    if (tags.exif?.ISOSpeedRatings?.description) {
      const iso = parseInt(tags.exif.ISOSpeedRatings.description)
      if (!isNaN(iso)) {
        exifData.iso = iso
      }
    }

    // Date taken
    if (tags.exif?.DateTimeOriginal?.description) {
      try {
        const dateStr = tags.exif.DateTimeOriginal.description
        const parsedDate = parseExifDate(dateStr)
        if (parsedDate) {
          exifData.takenAt = parsedDate
        } else {
          console.warn('Ignoring invalid EXIF date:', dateStr)
        }
      } catch (e) {
        console.warn('Failed to parse EXIF date:', e)
      }
    }

    // GPS location
    if (tags.gps) {
      const gps: Record<string, unknown> = {}
      const gpsDateStamp = getGpsDateStampDescription(tags.gps)

      if (tags.gps.Latitude !== undefined) gps.latitude = tags.gps.Latitude
      if (tags.gps.Longitude !== undefined) gps.longitude = tags.gps.Longitude
      if (tags.gps.Altitude !== undefined) gps.altitude = tags.gps.Altitude
      if (gpsDateStamp) gps.dateStamp = gpsDateStamp

      if (Object.keys(gps).length > 0) {
        exifData.gps = JSON.stringify(gps)
      }
    }

    // Orientation
    if (tags.exif?.Orientation?.value) {
      exifData.orientation = tags.exif.Orientation.value
    }

    // Software
    if (tags.exif?.Software?.description) {
      exifData.software = tags.exif.Software.description
    }

    // Store complete EXIF data as JSON (for advanced features)
    // Only include essential fields to reduce storage
    const rawExif = {
      camera: {
        make: tags.exif?.Make?.description,
        model: tags.exif?.Model?.description,
        lens: tags.exif?.LensModel?.description,
      },
      settings: {
        focalLength: tags.exif?.FocalLength?.description,
        aperture: tags.exif?.FNumber?.description,
        shutterSpeed: tags.exif?.ExposureTime?.description,
        iso: tags.exif?.ISOSpeedRatings?.description,
        exposureMode: tags.exif?.ExposureMode?.description,
        exposureProgram: tags.exif?.ExposureProgram?.description,
        meteringMode: tags.exif?.MeteringMode?.description,
        flash: tags.exif?.Flash?.description,
        whiteBalance: tags.exif?.WhiteBalance?.description,
      },
      image: {
        width: tags.file?.['Image Width']?.value,
        height: tags.file?.['Image Height']?.value,
        orientation: tags.exif?.Orientation?.description,
        colorSpace: tags.exif?.ColorSpace?.description,
        compression: tags.exif?.Compression?.description,
      },
      other: {
        software: tags.exif?.Software?.description,
        copyright: tags.exif?.Copyright?.description,
        artist: tags.exif?.Artist?.description,
      },
    }

    exifData.exifRaw = JSON.stringify(rawExif)

    return exifData
  } catch (error) {
    console.warn('Failed to extract EXIF data:', error)
    return {}
  }
}

// ---------------------------------------------------------------------------
// CIELAB 主色提取
// ---------------------------------------------------------------------------

/**
 * CIELAB-based dominant color extraction algorithm.
 *
 * Fully identical to the desktop Go implementation in `emulsion-desktop/local_library/media.go`:
 * 1. Multi-pass threshold filtering (filtering extreme shadows, highlights and desaturated noise).
 * 2. CIELAB perceptual color space quantisation with LUT acceleration.
 * 3. Spatial center weighting (center bonus up to 2.6x) + Chroma boosting.
 * 4. DeltaE-76 perceptual deduplication (collapsing swatches closer than dE=12.0 to avoid duplicate backgrounds).
 */

const DOMINANT_COLOR_CENTER_BONUS = 1.6
const DOMINANT_COLOR_MIN_DELTA_E = 12.0

/**
 * 色卡数量的上下限。数量不再固定：提取器只看这张图自己有多少「站得住的颜色」，
 * 结果永远落在 [MIN, MAX] 之内（图片本身可辨识颜色不足时会更少，但不会强行凑色）。
 */
export const DOMINANT_COLOR_COUNT_MIN = 3
export const DOMINANT_COLOR_COUNT_MAX = 7

/**
 * 一个候选色要占多大权重份额，才算「这张图真有这个颜色」。
 * 低于该份额的候选只在凑够下限时才补进来，避免把画面里零星几个像素当成主色。
 */
const DOMINANT_COLOR_SHARE_FLOOR = 0.03

interface DominantColorPass {
  minL: number
  maxL: number
  minChroma: number
  ignoreAlpha?: boolean
}

// Tried in order until one yields a palette. The relaxed passes ensure dark or monochrome images still produce colors.
const DOMINANT_COLOR_PASSES: DominantColorPass[] = [
  { minL: 25, maxL: 95, minChroma: 8 },
  { minL: 8, maxL: 98, minChroma: 3 },
  { minL: 0, maxL: 101, minChroma: 0 },
  { minL: 0, maxL: 101, minChroma: 0, ignoreAlpha: true },
]

interface DominantColorBucket {
  weight: number
  r: number
  g: number
  b: number
}

/** 一个通过感知去重的主色候选，weight 是该色桶在一趟采样里的累计权重。 */
interface DominantColorCandidate {
  hex: string
  weight: number
}

/** 一趟采样的结果：候选色（已按权重降序、已去重）与参与比较的总权重。 */
interface DominantColorPalette {
  candidates: DominantColorCandidate[]
  totalWeight: number
}

function getChroma(c: LabColor): number {
  return Math.sqrt(c.a * c.a + c.b * c.b)
}

function clampInt(value: number, low: number, high: number): number {
  if (value < low) return low
  if (value > high) return high
  return Math.floor(value)
}

function dominantColorKey(c: LabColor): number {
  const lBin = clampInt(c.l / 8, 0, 15)
  const aBin = clampInt((c.a + 128) / 12, 0, 31)
  const bBin = clampInt((c.b + 128) / 12, 0, 31)
  return (lBin << 10) | (aBin << 5) | bBin
}

function roundToByte(value: number): number {
  const rounded = Math.floor(value + 0.5)
  return clampInt(rounded, 0, 255)
}

function collectDominantColorPalette(
  data: Buffer,
  width: number,
  height: number,
  step: number,
  pass: DominantColorPass,
): DominantColorPalette {
  const centerX = width / 2
  const centerY = height / 2
  const halfW = width / 2
  const halfH = height / 2
  let maxDistance = Math.sqrt(halfW * halfW + halfH * halfH)
  if (maxDistance <= 0) {
    maxDistance = 1
  }

  const buckets = new Map<number, DominantColorBucket>()

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const offset = (y * width + x) * 4
      const r = data[offset]
      const g = data[offset + 1]
      const b = data[offset + 2]
      const a = data[offset + 3]

      if (a < 125 && !pass.ignoreAlpha) {
        continue
      }

      const lab = srgbToLab(r, g, b)
      if (lab.l < pass.minL || lab.l > pass.maxL) {
        continue
      }

      const chroma = getChroma(lab)
      if (chroma < pass.minChroma) {
        continue
      }

      const dx = x - centerX
      const dy = y - centerY
      const distance = Math.sqrt(dx * dx + dy * dy) / maxDistance
      const weight = (1 + DOMINANT_COLOR_CENTER_BONUS * (1 - distance)) * (0.25 + chroma / 60)

      const key = dominantColorKey(lab)
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = { weight: 0, r: 0, g: 0, b: 0 }
        buckets.set(key, bucket)
      }

      bucket.weight += weight
      bucket.r += r * weight
      bucket.g += g * weight
      bucket.b += b * weight
    }
  }

  if (buckets.size === 0) {
    return { candidates: [], totalWeight: 0 }
  }

  let totalWeight = 0
  for (const bucket of buckets.values()) {
    totalWeight += bucket.weight
  }

  const values = Array.from(buckets.values()).sort((a, b) => b.weight - a.weight)
  const candidates: DominantColorCandidate[] = []
  const seen: LabColor[] = []

  for (const bucket of values) {
    const r = roundToByte(bucket.r / bucket.weight)
    const g = roundToByte(bucket.g / bucket.weight)
    const b = roundToByte(bucket.b / bucket.weight)

    const lab = srgbToLab(r, g, b)
    let duplicate = false
    for (const other of seen) {
      if (deltaE76(lab, other) < DOMINANT_COLOR_MIN_DELTA_E) {
        duplicate = true
        break
      }
    }

    if (duplicate) {
      continue
    }

    seen.push(lab)
    const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`
    candidates.push({ hex, weight: bucket.weight })

    // 上限之外的颜色不参与挑选：再往里收只会把边缘杂色当主色。
    if (candidates.length >= DOMINANT_COLOR_COUNT_MAX) {
      break
    }
  }

  return { candidates, totalWeight }
}

/** 把调用方要求 / 图片自适应得出的数量收进 [MIN, MAX]。 */
function clampDominantColorCount(value: number): number {
  if (!Number.isFinite(value)) {
    return DOMINANT_COLOR_COUNT_MIN
  }
  const rounded = Math.round(value)
  if (rounded < DOMINANT_COLOR_COUNT_MIN) return DOMINANT_COLOR_COUNT_MIN
  if (rounded > DOMINANT_COLOR_COUNT_MAX) return DOMINANT_COLOR_COUNT_MAX
  return rounded
}

/**
 * 决定这次到底出几个色块。
 *
 * - `requested > 0`：调用方点名要的数量，仍然被钳制在 [MIN, MAX]，且不超过实际候选数。
 * - `requested <= 0`：按图片自适应。先数「权重份额达到 floor」的候选（候选已按权重降序，
 *   所以这些就是排名靠前的那些），再钳制进 [MIN, MAX]；图片本身可辨识颜色不足时，
 *   取到下限为止就不再往下凑，宁可少也不塞杂色。
 */
function dominantColorCount(
  candidates: readonly DominantColorCandidate[],
  totalWeight: number,
  requested: number,
): number {
  let upper = candidates.length
  if (upper > DOMINANT_COLOR_COUNT_MAX) {
    upper = DOMINANT_COLOR_COUNT_MAX
  }
  if (upper <= 0) {
    return 0
  }

  const floorCount = Math.min(DOMINANT_COLOR_COUNT_MIN, upper)

  if (requested > 0) {
    return Math.min(clampDominantColorCount(requested), upper)
  }

  if (totalWeight <= 0) {
    return floorCount
  }

  let meaningful = 0
  for (const candidate of candidates) {
    if (candidate.weight / totalWeight >= DOMINANT_COLOR_SHARE_FLOOR) {
      meaningful += 1
    }
  }

  if (meaningful < floorCount) {
    return floorCount
  }
  return Math.min(meaningful, upper)
}

/**
 * Extract dominant colors from an image buffer using the CIELAB multi-pass perceptual algorithm.
 *
 * 色块数量不再写死：默认由这张图自己决定（`requested <= 0`），画面里有多少站得住的
 * 颜色就出几块，结果恒定落在 [DOMINANT_COLOR_COUNT_MIN, DOMINANT_COLOR_COUNT_MAX]。
 * 图片本身可辨识颜色不足时会更少，宁缺勿塞杂色。
 *
 * @param buffer - Raw image file buffer
 * @param requested - 可选：点名要的数量；仍会被钳制到 [MIN, MAX]，且不超过实际候选数。传 0 / 省略 = 自适应
 * @returns Array of hex color strings (e.g. ['#3d2b1f', '#d5a86a', ...])
 */
export async function extractDominantColors(
  buffer: Buffer,
  requested: number = 0,
): Promise<string[]> {
  try {
    if (!buffer || buffer.length === 0) {
      return []
    }

    const { data, info } = await sharp(buffer)
      .resize(200, 200, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    const width = info.width
    const height = info.height
    if (width <= 0 || height <= 0) {
      return []
    }

    let step = 1
    while (width / step > 200 || height / step > 200) {
      step++
    }

    for (const pass of DOMINANT_COLOR_PASSES) {
      const palette = collectDominantColorPalette(data, width, height, step, pass)
      if (palette.candidates.length === 0) {
        continue
      }
      const take = dominantColorCount(palette.candidates, palette.totalWeight, requested)
      return palette.candidates.slice(0, take).map((candidate) => candidate.hex)
    }

    return []
  } catch (error) {
    console.error('Failed to extract dominant colors:', error)
    return []
  }
}

// ---------------------------------------------------------------------------
// 缩略图与压缩（sharp）
// ---------------------------------------------------------------------------

/**
 * 按目标格式编码缩略图。AVIF 体积更小、WebP 解码更快；调用方决定用哪种，
 * 默认 AVIF 以保持自部署上传（mo-gallery-web）的既有行为不变。
 */
function encodeThumbnail(
  pipeline: ReturnType<typeof sharp>,
  format: CompressionOutputFormat,
): ReturnType<typeof sharp> {
  return format === 'webp'
    ? pipeline.webp({ quality: THUMBNAIL_WEBP_QUALITY })
    : pipeline.avif({ quality: THUMBNAIL_AVIF_QUALITY })
}

/**
 * Generate an 800px thumbnail (AVIF by default, WebP on request) from an
 * image buffer. Used by the main upload, reupload, and generate-thumbnail
 * endpoints, plus the cloud thumbnail backfill script.
 */
export async function generateThumbnailBuffer(
  buffer: Buffer,
  format: CompressionOutputFormat = 'avif',
): Promise<Buffer> {
  const resized = sharp(buffer).rotate().resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, {
    fit: 'inside',
    withoutEnlargement: true,
  })
  return encodeThumbnail(resized, format).toBuffer()
}

/**
 * Read metadata and optionally generate a thumbnail from the same buffer,
 * reusing a single sharp input decode via clone() to avoid decoding twice.
 */
export async function getMetadataAndThumbnail(
  buffer: Buffer,
  options: { generateThumbnail: boolean; thumbnailFormat?: CompressionOutputFormat },
): Promise<{ metadata: Metadata; thumbnailBuffer: Buffer | null }> {
  const sharpInstance = sharp(buffer)
  const [metadata, thumbnailBuffer] = await Promise.all([
    sharpInstance.metadata(),
    options.generateThumbnail
      ? encodeThumbnail(
          sharpInstance
            .clone()
            .rotate()
            .resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'inside', withoutEnlargement: true }),
          options.thumbnailFormat ?? 'avif',
        ).toBuffer()
      : Promise.resolve(null),
  ])
  return { metadata, thumbnailBuffer }
}

/**
 * Iteratively compress an image buffer toward a target size while preserving
 * the requested modern output format.
 *
 * Strategy: lower quality first (step 8, floor 40), then shrink the long edge
 * once quality bottoms out. Each round re-encodes from the original buffer to
 * avoid cumulative artifacting. Capped at 4 rounds to stay within serverless
 * timeouts.
 */
export async function compressToTargetSize(
  buffer: Buffer,
  targetSizeMB: number,
  options: { maxRounds?: number; minQuality?: number; format?: CompressionOutputFormat } = {},
): Promise<Buffer> {
  const targetBytes = targetSizeMB * 1024 * 1024
  if (buffer.length <= targetBytes) return buffer

  const maxRounds = Math.min(options.maxRounds ?? SERVER_AVIF_MAX_ROUNDS, SERVER_AVIF_MAX_ROUNDS)
  const minQuality = options.minQuality ?? SERVER_AVIF_MIN_QUALITY
  const format = options.format ?? 'avif'

  let current = buffer
  let quality = SERVER_AVIF_DEFAULT_QUALITY
  let longEdge: number | null = null // null = not yet downscaled

  for (let round = 0; round < maxRounds; round++) {
    if (current.length <= targetBytes) break

    if (quality > minQuality) {
      quality = Math.max(minQuality, quality - SERVER_AVIF_QUALITY_STEP)
    } else if (longEdge === null) {
      // Quality floored — start shrinking dimensions
      const meta = await sharp(current).metadata()
      const maxSide = Math.max(meta.width ?? 0, meta.height ?? 0)
      if (maxSide <= SERVER_AVIF_MIN_LONG_EDGE) break
      longEdge = Math.max(SERVER_AVIF_MIN_LONG_EDGE, Math.floor(maxSide * 0.8))
    } else if (longEdge > SERVER_AVIF_MIN_LONG_EDGE) {
      longEdge = Math.max(SERVER_AVIF_MIN_LONG_EDGE, Math.floor(longEdge * 0.8))
    } else {
      break // Hit the floor on both quality and dimensions
    }

    let pipeline = sharp(buffer).rotate()
    if (longEdge !== null) {
      pipeline = pipeline.resize(longEdge, longEdge, { fit: 'inside', withoutEnlargement: true })
    }
    current = await (format === 'webp' ? pipeline.webp({ quality }) : pipeline.avif({ quality })).toBuffer()
  }

  return current
}

/**
 * Wrap a sharp operation with a timeout to avoid hanging inside a serverless
 * function. Vercel maxDuration is 60s; we reserve 25s for sharp and leave the
 * rest for formData parsing, DB writes, and storage uploads.
 */
export async function withSharpTimeout<T>(
  promise: Promise<T>,
  timeoutMs = SERVER_SHARP_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Sharp operation timed out')), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Downscale images whose longest edge exceeds maxDimension.
 * EXIF is not preserved here — callers extract EXIF before calling this.
 */
export async function enforceDimensionLimit(
  buffer: Buffer,
  maxDimension = SERVER_MAX_IMAGE_DIMENSION,
): Promise<Buffer> {
  const meta = await sharp(buffer).metadata()
  const maxSide = Math.max(meta.width ?? 0, meta.height ?? 0)
  if (maxSide <= maxDimension) return buffer
  return sharp(buffer)
    .rotate()
    .resize(maxDimension, maxDimension, { fit: 'inside', withoutEnlargement: true })
    .toBuffer()
}
