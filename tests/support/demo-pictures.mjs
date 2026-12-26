/**
 * Pictures for the design task of the demo and its journey: four proposals for a symbol, and the plan it goes on. Each is drawn from
 * a few shapes, once as a PNG and once as the SVG that a designer would hand over with it.
 */
import { crc32, deflateSync } from "node:zlib";

const [BLUE, CREAM, RED, YELLOW] = ["#1f3a5f", "#f6efe0", "#c8372d", "#f2b63d"];

const circle = (colour, x, y, r) => ({ colour, svg: `<circle cx="${x}" cy="${y}" r="${r}" fill="${colour}"/>`, covers: (px, py) => (px - x) ** 2 + (py - y) ** 2 <= r * r });
const area = (colour, ...points) => ({ colour, svg: `<polygon points="${points.map(point => point.join(",")).join(" ")}" fill="${colour}"/>`,
  covers: (px, py) => points.reduce((inside, [x, y], index) => {
    const [x2, y2] = points.at(index - 1);
    return (y > py) !== (y2 > py) && px < (x2 - x) * (py - y) / (y2 - y) + x ? !inside : inside;
  }, false) });
const box = (colour, x, y, width, height) => area(colour, [x, y], [x + width, y], [x + width, y + height], [x, y + height]);

/** The shapes in order, each over the ones before it. A pixel on an edge gets the mean of nine samples. */
function drawing(width, height, shapes) {
  const colours = shapes.map(({ colour }) => [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16)));
  const top = (x, y) => shapes.findLastIndex(shape => shape.covers(x, y));
  const corners = Uint8Array.from({ length: (width + 1) * (height + 1) }, (_, at) => top(at % (width + 1) + 0.01, Math.floor(at / (width + 1)) + 0.01));
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width + 1) + x;
    const plain = [1, width + 1, width + 2].every(next => corners[at] === corners[at + next]);
    const samples = plain ? [corners[at]] : Array.from({ length: 9 }, (_, index) => top(x + (index % 3 + 0.5) / 3, y + (Math.floor(index / 3) + 0.5) / 3));
    for (let part = 0; part < 3; part++) rows[y * (width * 3 + 1) + 1 + x * 3 + part] = Math.round(samples.reduce((sum, index) => sum + colours[index][part], 0) / samples.length);
  }
  const chunk = (name, content) => {
    const body = Buffer.concat([Buffer.from(name), content]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(content.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return { png: Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]),
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">\n  ${shapes.map(shape => shape.svg).join("\n  ")}\n</svg>\n` };
}

const ring = background => [box(background, 0, 0, 512, 512), circle(RED, 256, 256, 240), circle(background, 256, 256, 198)];
const face = (skin, lines, finger) => [circle(skin, 256, 250, 136), circle(lines, 208, 212, 15), circle(lines, 304, 212, 15), box(lines, 200, 296, 112, 14),
  box(lines, 230, 246, 52, 160), box(finger, 238, 254, 36, 160), circle(finger, 256, 254, 18)];

/** Somebody with a book. Two colours, as asked. */
export const reading = () => drawing(512, 512, [box(BLUE, 0, 0, 512, 512), circle(CREAM, 256, 142, 66), area(CREAM, [84, 236], [244, 286], [244, 430], [84, 380]), area(CREAM, [268, 286], [428, 236], [428, 380], [268, 430])]);
/** A finger on the lips, first in the red ring of a prohibition, then without it but in a third colour. */
export const hush = () => drawing(512, 512, [...ring(CREAM), ...face(BLUE, CREAM, BLUE)]);
export const hushWithoutRing = () => drawing(512, 512, [box(BLUE, 0, 0, 512, 512), ...face(YELLOW, BLUE, CREAM)]);
/** What was not asked for: no telephones. */
export const forbidden = () => drawing(512, 512, [...ring(CREAM), box(BLUE, 192, 126, 128, 260), box(CREAM, 206, 156, 100, 186), area(RED, [78, 120], [120, 78], [434, 392], [392, 434])]);
/** Where the symbol goes: one carriage from above, with an empty field on the door. */
export const seatPlan = () => drawing(720, 240, [box(CREAM, 0, 0, 720, 240), box(BLUE, 20, 20, 680, 200), box(CREAM, 28, 28, 664, 184), box(BLUE, 28, 78, 92, 84), box(CREAM, 32, 82, 84, 76),
  ...Array.from({ length: 11 }, (_, row) => [36, 72, 134, 170].map(y => box(BLUE, 144 + row * 49, y, 34, 28))).flat()]);
