// The saved map: ordinary GeoJSON with one extra member, so other map tools can read it too.
export const COLORS = { red: '#c0341d', blue: '#1d5fb0', purple: '#7b3fa0', black: '#23302b' };
const TYPES = { pin: 'Point', text: 'Point', line: 'LineString', shape: 'Polygon' };
const LIMITS = { marks: 1000, points: 2000, label: 120, title: 100, bytes: 5e6 };

export function writeFile({ title, marks }, settings) {
  return JSON.stringify({
    type: 'FeatureCollection',
    contourMap: { version: 1, title, ...settings },
    features: marks.map(({ type, points, label, color }) => ({
      type: 'Feature',
      properties: { type, label, color },
      geometry: {
        type: TYPES[type],
        coordinates: TYPES[type] === 'Point' ? points[0] : type === 'line' ? points : [[...points, points[0]]],
      },
    })),
  }, null, 1);
}

// Files come from other people, so everything is checked and only known values are kept.
export function readFile(text) {
  if (text.length > LIMITS.bytes) throw new Error('That file is too big to be a saved map.');
  let file;
  try { file = JSON.parse(text); } catch { throw new Error('That file isn’t a saved map.'); }
  if (file?.type !== 'FeatureCollection' || !Array.isArray(file.features) || file.contourMap?.version !== 1) {
    throw new Error('That file isn’t a map saved from this page.');
  }
  if (file.features.length > LIMITS.marks) throw new Error('That map has too many marks to open.');
  const words = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
  const isPoint = (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 540 && Math.abs(p[1]) <= 85.06;
  const marks = [];
  for (const feature of file.features) {
    const type = feature?.properties?.type;
    if (!Object.hasOwn(TYPES, type) || feature.geometry?.type !== TYPES[type]) continue;
    const c = feature.geometry.coordinates;
    let points = TYPES[type] === 'Point' ? [c] : type === 'line' ? c : c?.[0]?.slice?.(0, -1);
    if (!Array.isArray(points) || points.length > LIMITS.points || !points.every(isPoint)) continue;
    if (points.length < { pin: 1, text: 1, line: 2, shape: 3 }[type]) continue;
    points = points.map(([lng, lat]) => [lng, lat]);
    const color = Object.hasOwn(COLORS, feature.properties.color) ? feature.properties.color : 'red';
    marks.push({ type, points, color, label: words(feature.properties.label, LIMITS.label) });
  }
  const { title, view, feet, interval } = file.contourMap;
  const v = view && isPoint(view.center) && [view.zoom, view.pitch, view.bearing].every(Number.isFinite) ? view : null;
  return {
    title: words(title, LIMITS.title),
    marks,
    skipped: file.features.length - marks.length,
    settings: {
      feet: feet !== false,
      interval: Number.isFinite(interval) && interval > 0 ? interval : null,
      view: v && { center: [v.center[0], v.center[1]], zoom: v.zoom, pitch: v.pitch, bearing: v.bearing, threeD: v.threeD === true },
    },
  };
}
