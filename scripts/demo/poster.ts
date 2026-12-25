/** Covers drawn here, so the demo carries nobody's artwork. */
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const WIDTH = 200;
const HEIGHT = 300;
type Colour = [number, number, number];

function hsl(hue: number, saturation: number, light: number): Colour {
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const amount = saturation * Math.min(light, 1 - light);
    return Math.round(
      255 * (light - amount * Math.max(-1, Math.min(k - 3, 9 - k, 1))),
    );
  };
  return [channel(0), channel(8), channel(4)];
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A night, a moon and two lines of hills; always the same for one seed. */
export function poster(seed: string): Buffer {
  const random = createHash("sha256").update(seed).digest();
  const hue = (random[0] / 256) * 360;
  const moonX = 45 + (random[1] / 256) * 110;
  const moonY = 60 + (random[2] / 256) * 70;
  const radius = 20 + (random[3] / 256) * 26;
  const phase = (random[4] / 256) * Math.PI * 2;
  const moon = hsl(hue + 40, 0.75, 0.78);
  const far = hsl(hue + 15, 0.4, 0.24);
  const near = hsl(hue, 0.45, 0.12);

  const pixels = Buffer.alloc(HEIGHT * (WIDTH * 3 + 1));
  for (let y = 0; y < HEIGHT; y += 1) {
    const sky = hsl(hue + (y / HEIGHT) * 50, 0.5, 0.18 + (y / HEIGHT) * 0.38);
    for (let x = 0; x < WIDTH; x += 1) {
      const farHill = 205 + 18 * Math.sin(x / 31 + phase);
      const nearHill = 245 + 22 * Math.sin(x / 47 + phase * 2);
      const colour =
        y > nearHill
          ? near
          : y > farHill
            ? far
            : Math.hypot(x - moonX, y - moonY) < radius
              ? moon
              : sky;
      pixels.set(colour, y * (WIDTH * 3 + 1) + 1 + x * 3);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  // 8 bits per channel, RGB.
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
