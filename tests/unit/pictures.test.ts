/** Pictures are shown by the kind and size that their bytes state, never by their name alone. */
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { isPicture, readPicture } from "../../lib/app-data/pictures";

const bytes = (...parts: (string | number[] | Buffer)[]) => new Uint8Array(Buffer.concat(parts.map(part => typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))));
const big = (value: number) => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };
const png = (width: number, height: number) => bytes("\x89PNG\r\n\x1a\n", big(13), "IHDR", big(width), big(height), [8, 6, 0, 0, 0], big(0), big(4), "IDAT", deflateSync(Buffer.alloc(4)));
/** A JPEG as cameras write them: a segment with details first, whose content even looks like a frame. */
const jpeg = (width: number, height: number) => bytes([0xff, 0xd8, 0xff, 0xe1, 0, 8], [0xff, 0xc0, 0, 1, 0, 1], [0xff, 0xc4, 0, 4, 1, 2], [0xff, 0xc2, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3], Buffer.alloc(9));

describe("pictures", () => {
  it("knows them by name, and leaves out what is a document or can hide its size", () => {
    expect(["a.png", "b/C.JPG", "d.jpeg", "e.webp"].map(isPicture)).toEqual([true, true, true, true]);
    expect(["a.svg", "b.gif", "png", "c.png.txt"].map(isPicture)).toEqual([false, false, false, false]);
  });

  it("reads the size of each kind", () => {
    expect(readPicture(png(640, 480))).toEqual({ type: "image/png", width: 640, height: 480 });
    expect(readPicture(jpeg(1200, 630))).toEqual({ type: "image/jpeg", width: 1200, height: 630 });
    expect(readPicture(bytes("RIFF", big(0), "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0], [0x7f, 0x07, 0], [0x37, 0x04, 0]))).toEqual({ type: "image/webp", width: 1920, height: 1080 });
    expect(readPicture(bytes("RIFF", big(0), "WEBPVP8L", [5, 0, 0, 0, 0x2f], [0x3f, 0xc0, 0x0f, 0], [0]))).toEqual({ type: "image/webp", width: 64, height: 64 });
    expect(readPicture(bytes("RIFF", big(0), "WEBPVP8 ", [9, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a], [0x40, 0x01], [0xf0, 0x00]))).toEqual({ type: "image/webp", width: 320, height: 240 });
  });

  it("shows nothing that needs too much memory or is something else", () => {
    const reason = (value: Uint8Array) => (readPicture(value) as { reason: string }).reason;
    expect(reason(png(60_000, 60_000))).toBe("This picture is 60,000 × 60,000 pixels, too large to show here. Download it instead.");
    expect(reason(png(0, 10))).toContain("not the picture that its name promises");
    for (const other of [bytes(""), bytes("<svg onload=alert(1)>"), png(10, 10).subarray(0, 20), jpeg(10, 10).subarray(0, 12), bytes([0xff, 0xd8, 0xff, 0xd8, 0, 0]), bytes("RIFF", big(0), "WEBPEXIF", big(0)), bytes("GIF89a", [255, 255, 255, 255])]) {
      expect(reason(other)).toContain("not the picture that its name promises");
    }
  });
});
