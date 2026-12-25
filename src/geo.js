// Distances and areas on a sphere the size of the Earth. Points are [lng, lat].
const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

export function distance([lng1, lat1], [lng2, lat2]) {
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const pathLength = (points) => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);

export function area(ring) {
  let sum = 0;
  ring.forEach(([lng, lat], i) => {
    const [nextLng, nextLat] = ring[(i + 1) % ring.length];
    sum += rad(nextLng - lng) * (2 + Math.sin(rad(lat)) + Math.sin(rad(nextLat)));
  });
  return Math.abs((sum * R * R) / 2);
}

// `count` points evenly spaced along a path, each with its distance from the start.
export function walk(points, count) {
  const total = pathLength(points);
  const out = [];
  let leg = 0, before = 0, legLength = distance(points[0], points[1]);
  for (let i = 0; i < count; i++) {
    const d = (total * i) / (count - 1);
    while (leg < points.length - 2 && d > before + legLength) {
      before += legLength;
      leg++;
      legLength = distance(points[leg], points[leg + 1]);
    }
    const t = legLength ? Math.min(1, (d - before) / legLength) : 0;
    const [a, b] = [points[leg], points[leg + 1]];
    out.push({ d, at: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] });
  }
  return out;
}

// Where to put a mark's label: the middle of a line, or the middle of a shape.
export function middle(type, points) {
  if (type === 'line') return walk(points, 3)[1].at;
  if (type !== 'shape') return points[0];
  let twice = 0, x = 0, y = 0;
  const [ox, oy] = points[0]; // working from a corner keeps the sums accurate for small shapes
  points.forEach(([ax, ay], i) => {
    const [bx, by] = points[(i + 1) % points.length];
    const cross = (ax - ox) * (by - oy) - (bx - ox) * (ay - oy);
    twice += cross; x += (ax + bx - 2 * ox) * cross; y += (ay + by - 2 * oy) * cross;
  });
  return Math.abs(twice) < 1e-14 ? points[0] : [ox + x / (3 * twice), oy + y / (3 * twice)];
}
