// Turns elevation tiles into contour lines. Runs in a worker, or on the page if the worker can't start.
// It reads the PNG bytes itself. Browsers can block or blur pixels read back from a canvas (Safari's
// fingerprinting protection, some extensions), and that would silently ruin the elevations.
import mlcontour from 'maplibre-contour';
import { unzlibSync } from 'fflate';

const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const DEM_MAXZOOM = 14;
export const FEET = 3.28084;

// Decodes an 8-bit RGB or RGBA PNG, which is all this source uses, into elevations in meters.
export function decodeElevation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x89504e47) throw new Error('Elevation tile is not a PNG');
  const width = view.getUint32(16), height = view.getUint32(20);
  const depth = bytes[24], color = bytes[25], interlace = bytes[28];
  const bpp = { 2: 3, 6: 4 }[color];
  if (depth !== 8 || !bpp || interlace) throw new Error(`Unsupported elevation PNG (${depth}/${color}/${interlace})`);
  const parts = [];
  for (let p = 8; p < bytes.length;) {
    const length = view.getUint32(p);
    if (view.getUint32(p + 4) === 0x49444154) parts.push(bytes.subarray(p + 8, p + 8 + length)); // IDAT
    p += length + 12;
  }
  const packed = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { packed.set(part, at); at += part.length; }
  const stride = width * bpp;
  const raw = unzlibSync(packed, { out: new Uint8Array((stride + 1) * height) });

  const data = new Float32Array(width * height);
  let prev = new Uint8Array(stride), line = new Uint8Array(stride);
  for (let y = 0, i = 0, o = 0; y < height; y++) {
    const filter = raw[i++];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? line[x - bpp] : 0, b = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = raw[i++] + guess;
    }
    for (let x = 0; x < stride; x += bpp) data[o++] = line[x] * 256 + line[x + 1] + line[x + 2] / 256 - 32768;
    [prev, line] = [line, prev];
  }
  return { width, height, data };
}

const manager = new mlcontour.LocalDemManager({
  demUrlPattern: DEM_URL, cacheSize: 120, encoding: 'terrarium', maxzoom: DEM_MAXZOOM, timeoutMs: 20000,
  getTile: async (url, abort) => {
    const res = await fetch(url, { signal: abort.signal });
    if (!res.ok) throw new Error(`Elevation tile returned ${res.status}`);
    return { data: new Uint8Array(await res.arrayBuffer()) };
  },
  decodeImage: async (bytes) => decodeElevation(bytes),
});

// Elevation in meters at each [lng, lat], blended from the four nearest cells of the zoom z tiles.
async function heights(points, z, abort) {
  const cells = 256 * 2 ** z;
  const spots = points.map(([lng, lat]) => {
    const sin = Math.sin(lat * Math.PI / 180);
    return [((lng + 180) / 360) * cells - 0.5, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * cells - 0.5];
  });
  const wrap = (x) => ((x % cells) + cells) % cells;
  const clamp = (y) => Math.max(0, Math.min(cells - 1, y));
  const corners = ([x, y]) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([i, j]) => [wrap(Math.floor(x) + i), clamp(Math.floor(y) + j)]);
  const tiles = new Map();
  for (const spot of spots) for (const [x, y] of corners(spot)) tiles.set(`${x >> 8}/${y >> 8}`, [x >> 8, y >> 8]);
  await Promise.all([...tiles].map(async ([key, [x, y]]) => tiles.set(key, await manager.fetchAndParseTile(z, x, y, abort))));
  const cell = ([x, y]) => tiles.get(`${x >> 8}/${y >> 8}`).data[(y & 255) * 256 + (x & 255)];
  return Float32Array.from(spots, (spot) => {
    const [a, b, c, d] = corners(spot).map(cell);
    const fx = spot[0] - Math.floor(spot[0]), fy = spot[1] - Math.floor(spot[1]);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  });
}

// Each job answers with an ArrayBuffer the caller may keep.
export const jobs = {
  image: async ({ z, x, y }, abort) => (await manager.fetchTile(z, x, y, abort)).data.slice().buffer,
  contours: async ({ z, x, y, interval, feet }, abort) => (await manager.fetchContourTile(z, x, y, {
    levels: [interval, interval * 5], multiplier: feet ? FEET : 1, contourLayer: 'contours', elevationKey: 'ele', levelKey: 'level', extent: 4096, buffer: 1,
  }, abort)).arrayBuffer,
  heights: async ({ points, z }, abort) => (await heights(points, z, abort)).buffer,
};
