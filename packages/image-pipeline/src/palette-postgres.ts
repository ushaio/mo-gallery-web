export const POSTGRES_PALETTE_MATCH = `
CROSS JOIN LATERAL (
  SELECT decode(substring(CASE WHEN swatch.hex ~ '^#[0-9a-fA-F]{6}$' THEN swatch.hex END FROM 2), 'hex') AS rgb
) bytes
CROSS JOIN LATERAL (
  SELECT get_byte(rgb, 0) / 255.0 AS r, get_byte(rgb, 1) / 255.0 AS g, get_byte(rgb, 2) / 255.0 AS b
) srgb
CROSS JOIN LATERAL (
  SELECT
    CASE WHEN srgb.r <= 0.04045 THEN srgb.r / 12.92 ELSE power((srgb.r + 0.055) / 1.055, 2.4) END AS r,
    CASE WHEN srgb.g <= 0.04045 THEN srgb.g / 12.92 ELSE power((srgb.g + 0.055) / 1.055, 2.4) END AS g,
    CASE WHEN srgb.b <= 0.04045 THEN srgb.b / 12.92 ELSE power((srgb.b + 0.055) / 1.055, 2.4) END AS b
) linear
CROSS JOIN LATERAL (
  SELECT
    (linear.r * 0.4124564 + linear.g * 0.3575761 + linear.b * 0.1804375) / 0.95047 AS x,
    linear.r * 0.2126729 + linear.g * 0.7151522 + linear.b * 0.0721750 AS y,
    (linear.r * 0.0193339 + linear.g * 0.1191920 + linear.b * 0.9503041) / 1.08883 AS z
) xyz
CROSS JOIN LATERAL (
  SELECT floor(least(1, greatest(0, x)) * 8191) / 8191 AS x,
         floor(least(1, greatest(0, y)) * 8191) / 8191 AS y,
         floor(least(1, greatest(0, z)) * 8191) / 8191 AS z
) quantized
CROSS JOIN LATERAL (
  SELECT CASE WHEN quantized.x > 0.008856 THEN power(quantized.x, 1.0 / 3) ELSE 7.787 * quantized.x + 16.0 / 116 END AS x,
         CASE WHEN quantized.y > 0.008856 THEN power(quantized.y, 1.0 / 3) ELSE 7.787 * quantized.y + 16.0 / 116 END AS y,
         CASE WHEN quantized.z > 0.008856 THEN power(quantized.z, 1.0 / 3) ELSE 7.787 * quantized.z + 16.0 / 116 END AS z
) transformed
WHERE swatch.hex ~ '^#[0-9a-fA-F]{6}$'
  AND CASE WHEN target.threshold = 0 THEN lower(swatch.hex) = target.hex ELSE
    power(116 * transformed.y - 16 - target.l, 2)
    + power(500 * (transformed.x - transformed.y) - target.a, 2)
    + power(200 * (transformed.y - transformed.z) - target.b, 2) <= target.threshold * target.threshold END
`
