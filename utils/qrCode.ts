import QRCode from 'qrcode';

/**
 * The single QR generator for the app.
 *
 * WHY IT LIVES HERE: this logic was written once inside QRPaymentSystem to
 * replace "hash-seeded decorative noise that LOOKED like a QR but encoded
 * nothing". CartDrawer had the same defect and never got the fix -- it drew 36
 * Math.random() squares inside a heavy black frame with the brand mark centred,
 * under the caption "Show this to merchant". It was different on every render
 * and encoded nothing, on the screen a neighbour holds up at the counter.
 *
 * One copy, imported by both, so a fix in one place cannot miss the other --
 * the same reasoning that moved the entity-screening confidence scale into a
 * single helper after two call sites drifted apart.
 */

const QR_DARK = '#1e293b';
const QR_BADGE_TEXT = '#7851A9';

/**
 * Render `data` as a real, scannable QR code in SVG.
 *
 * Error-correction level H (≈30% recovery) leaves enough headroom for the small
 * centre badge to be overlaid safely, and a 4-module quiet zone is included
 * because scanners need it.
 */
export function generateQRSvg(data: string, size: number = 200): string {
  let rects = '';
  try {
    const qr = QRCode.create(data, { errorCorrectionLevel: 'H' });
    const count = qr.modules.size;
    const margin = 4; // standard QR quiet zone, in modules
    const cell = size / (count + margin * 2);
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.modules.get(row, col)) {
          const x = (col + margin) * cell;
          const y = (row + margin) * cell;
          rects += `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${cell.toFixed(2)}" height="${cell.toFixed(2)}" fill="${QR_DARK}"/>`;
        }
      }
    }
  } catch {
    // Over-long payloads can exceed QR capacity. Return a blank code rather than
    // throwing, and never fall back to decorative noise.
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="white"/></svg>`;
  }

  const badge = size * 0.16;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">
    <rect width="${size}" height="${size}" fill="white"/>
    ${rects}
    <rect x="${(size - badge) / 2}" y="${(size - badge) / 2}" width="${badge}" height="${badge}" fill="white" rx="3"/>
    <text x="${size / 2}" y="${size / 2 + badge * 0.18}" text-anchor="middle" font-family="Arial" font-weight="800" font-size="${badge * 0.5}" fill="${QR_BADGE_TEXT}">GC</text>
  </svg>`;
}
