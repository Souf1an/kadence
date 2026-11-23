// QR codes for table URLs, rendered from the module matrix as one SVG path.
// Server-side only (imported by server components and scripts).
import QRCode from "qrcode";

export const QUIET_ZONE = 4; // modules of white margin required around a QR code

// The customer URL a table's QR code opens. Unprefixed: the proxy adds the visitor's locale.
export function tableUrl(baseUrl: string, slug: string, code: string): string {
  return `${baseUrl}/r/${encodeURIComponent(slug)}/t/${encodeURIComponent(code)}`;
}

// The raw module matrix (true = dark), error correction level M, without quiet zone.
export function qrMatrix(text: string): boolean[][] {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  return Array.from({ length: modules.size }, (_, row) =>
    Array.from({ length: modules.size }, (_, col) => modules.get(row, col) === 1),
  );
}

// `size` is the full side length in modules (quiet zone included), for the SVG viewBox.
// `path` draws every dark module; horizontal runs are merged into one rectangle each.
export function qrSvgPath(text: string): { size: number; path: string } {
  const matrix = qrMatrix(text);
  let path = "";
  matrix.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < row.length && row[x]) x++;
      const len = x - start;
      path += `M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${len}v1h-${len}z`;
    }
  });
  return { size: matrix.length + 2 * QUIET_ZONE, path };
}
