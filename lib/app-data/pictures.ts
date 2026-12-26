/**
 * Files that the pages show as pictures. SVG is not one of them: it is a document that can keep a browser busy, so it is read as
 * text. Neither is GIF, whose frames can be larger than the size it states.
 */
export const isPicture = (path: string) => /\.(png|jpe?g|webp)$/i.test(path);

/** What decoding may cost. A few kilobytes can state a size that takes gigabytes of memory. */
const MAX_PIXELS = 50_000_000;

/** The kind and the size that the first bytes of a picture state, read without decoding it. */
function stated(bytes: Uint8Array): { type: string; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return { type: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    const [kind, type] = [text(12, 4), "image/webp"];
    if (kind === "VP8X") return { type, width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(26, true) >>> 8) };
    if (kind === "VP8L") return { type, width: 1 + (view.getUint32(21, true) & 0x3fff), height: 1 + ((view.getUint32(21, true) >>> 14) & 0x3fff) };
    if (kind === "VP8 ") return { type, width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  // JPEG: the size is in the first frame, behind segments that each state their length.
  for (let at = 2; bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: "image/jpeg", width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
  }
  return null;
}

/** What to show of a file that is named like a picture, or why it is not shown. */
export function readPicture(bytes: Uint8Array): { type: string; width: number; height: number } | { reason: string } {
  let found = null;
  try { found = stated(bytes); } catch { /* It ends before it says how large it is. */ }
  if (!found?.width || !found.height) return { reason: "This file is not the picture that its name promises. Download it to look at it." };
  if (found.width * found.height > MAX_PIXELS) return { reason: `This picture is ${found.width.toLocaleString("en-US")} × ${found.height.toLocaleString("en-US")} pixels, too large to show here. Download it instead.` };
  return found;
}
