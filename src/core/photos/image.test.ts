import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { toStoredPhoto, sniffFormat } from "./image";
import { MAX_PHOTO_UPLOAD_BYTES, PHOTO_SIZE } from "./rule";

const solid = (width: number, height: number, rgb = { r: 200, g: 120, b: 40 }) =>
  sharp({ create: { width, height, channels: 3, background: rgb } });

// A copy, not a view (#327): under Bun the native memory behind a Buffer sharp returns can be freed and reused
// while a view of it is still in use, so a view here made toStoredPhoto see garbage now and then under load.
const bytes = (buffer: Buffer) => new Uint8Array(buffer);

/** A PNG chunk: length, type, data, CRC-32 of type and data. */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array([...new TextEncoder().encode(type), ...data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(body, 4);
  view.setUint32(8 + data.length, crc);
  return out;
}

/** A tiny PNG whose header says it is width by height: what a decompression bomb looks like before it is decoded. */
function pngClaiming(width: number, height: number): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  return new Uint8Array([...signature, ...pngChunk("IHDR", ihdr), ...pngChunk("IDAT", new Uint8Array(16)), ...pngChunk("IEND", new Uint8Array())]);
}

describe("toStoredPhoto", () => {
  test("a JPEG, a PNG, and a WebP each come out a small square WebP", async () => {
    for (const input of [solid(1200, 800).jpeg(), solid(300, 900).png(), solid(640, 640).webp()]) {
      const made = await toStoredPhoto(bytes(await input.toBuffer()));
      expect(made.ok).toBe(true);
      if (!made.ok) continue;
      const meta = await sharp(made.value).metadata();
      expect(meta.format).toBe("webp");
      expect([meta.width, meta.height]).toEqual([PHOTO_SIZE, PHOTO_SIZE]);
      expect(made.value.byteLength).toBeLessThan(20_000);
    }
  });

  test("a phone photo's location and other metadata do not survive", async () => {
    const withGps = await solid(800, 600)
      .jpeg()
      .withExif({
        IFD0: { Make: "Potato Phone", Model: "Spud 15" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 30/1", GPSLongitudeRef: "W", GPSLongitude: "122/1 25/1 10/1" },
      })
      .toBuffer();
    // The input really carries them, so the check below means something.
    const before = await sharp(withGps).metadata();
    expect(before.exif).toBeDefined();
    expect(Buffer.from(before.exif!).includes(Buffer.from("Potato Phone"))).toBe(true);

    const made = await toStoredPhoto(bytes(withGps));
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const after = await sharp(made.value).metadata();
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.icc).toBeUndefined();
    expect(Buffer.from(made.value).includes(Buffer.from("Potato Phone"))).toBe(false);
    expect(Buffer.from(made.value).includes(Buffer.from("GPS"))).toBe(false);
  });

  test("the orientation a phone writes is applied to the pixels, not lost", async () => {
    // Left half red, right half blue, marked "rotate 90 degrees clockwise to view" (orientation 6).
    const red = await solid(200, 200, { r: 255, g: 0, b: 0 }).png().toBuffer();
    const blue = await solid(200, 200, { r: 0, g: 0, b: 255 }).png().toBuffer();
    const sideways = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#000" } })
      .composite([
        { input: red, left: 0, top: 0 },
        { input: blue, left: 200, top: 0 },
      ])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const made = await toStoredPhoto(bytes(sideways));
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const { data, info } = await sharp(made.value).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return { r: data[i], b: data[i + 2] };
    };
    // Turned upright, red is on top and blue below.
    expect(pixel(128, 20).r).toBeGreaterThan(200);
    expect(pixel(128, 235).b).toBeGreaterThan(200);
  });

  test("an SVG is refused, scripts and all, and never rendered", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>';
    expect(await toStoredPhoto(new TextEncoder().encode(svg))).toEqual({ ok: false, error: { code: "invalid_photo", reason: "not_an_image" } });
  });

  test("HTML named .jpg, a GIF, and bytes that start like a JPEG but are not one are refused", async () => {
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    const gif = bytes(await solid(10, 10).gif().toBuffer());
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, ...new TextEncoder().encode("not really a jpeg at all")]);
    for (const input of [html, gif, fakeJpeg]) {
      expect(await toStoredPhoto(input)).toEqual({ ok: false, error: { code: "invalid_photo", reason: "not_an_image" } });
    }
  });

  test("zero bytes, too many bytes, and not bytes are refused before anything reads them", async () => {
    expect(await toStoredPhoto(new Uint8Array())).toEqual({ ok: false, error: { code: "invalid_photo", reason: "empty" } });
    const huge = new Uint8Array(MAX_PHOTO_UPLOAD_BYTES + 1);
    huge.set([0xff, 0xd8, 0xff]);
    expect(await toStoredPhoto(huge)).toEqual({ ok: false, error: { code: "invalid_photo", reason: "too_big" } });
    expect(await toStoredPhoto("a string")).toEqual({ ok: false, error: { code: "invalid_photo", reason: "not_bytes" } });
  });

  test("a small file that claims a huge image (a decompression bomb) is refused as too big, without decoding it", async () => {
    const bomb = pngClaiming(30_000, 30_000);
    expect(bomb.byteLength).toBeLessThan(100);
    expect(await toStoredPhoto(bomb)).toEqual({ ok: false, error: { code: "invalid_photo", reason: "too_big" } });
  });
});

describe("sniffFormat", () => {
  test("reads only the signatures", () => {
    expect(sniffFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffFormat(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(sniffFormat(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
    expect(sniffFormat(new TextEncoder().encode("<svg"))).toBeNull();
    expect(sniffFormat(new Uint8Array([0xff]))).toBeNull();
  });
});
