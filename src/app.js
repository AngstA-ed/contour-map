import * as maplibregl from 'maplibre-gl';
import workerCode from 'maplibre-worker-code';
import { DEM_MAXZOOM, elevationJob, elevationStatus } from './elevation.js';
import { FEET } from './elevation-core.js';
import { area, pathLength, walk } from './geo.js';
import { COLORS, readFile, writeFile } from './map-file.js';
import { mapStyle, peakLabel } from './map-style.js';
import { createMarks } from './marks.js';
import { drawProfile } from './profile.js';

const STRETCH = 1.5;
const CONTOUR_MINZOOM = 7;
const START = { center: [-73.9237, 44.1128], zoom: 13 }; // Mount Marcy, New York

const $ = (id) => document.getElementById(id);

// One contour interval for the whole view. Every fifth line is bold.
// Each row is [zoom, feet, meters]: the automatic interval from that zoom on.
const INTERVALS = [
  [14, 20, 5],
  [13, 40, 10],
  [11.6, 100, 20],
  [10, 200, 50],
  [9, 500, 100],
  [0, 1000, 200],
];
const CHOICES = { feet: [5, 10, 20, 40, 50, 80, 100, 200, 500, 1000], meters: [2, 5, 10, 20, 25, 50, 100, 200, 500] };
const settings = { feet: true, interval: null }; // interval null means automatic
const autoInterval = (zoom) => INTERVALS.find(([z]) => zoom >= z)[settings.feet ? 1 : 2];
// A chosen interval far finer than the zoom suits would be a solid block of lines, so it waits for a closer zoom.
const intervalFor = (zoom) => (settings.interval && settings.interval * 5 >= autoInterval(zoom) ? settings.interval : autoInterval(zoom));

maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' })));

const tileOf = (url) => url.split('://')[1].split('/').map(Number);
maplibregl.addProtocol('elevation', async ({ url }, abort) => {
  const [z, x, y] = tileOf(url);
  return { data: await elevationJob('image', { z, x, y }, abort) };
});
const tally = { drawn: 0, empty: 0 };
maplibregl.addProtocol('contours', async ({ url }, abort) => {
  const [interval, feet, z, x, y] = tileOf(url);
  const data = await elevationJob('contours', { z, x, y, interval, feet }, abort);
  tally[data.byteLength > 40 ? 'drawn' : 'empty']++;
  return { data };
});
const contourTiles = (interval) => [`contours://${interval}/${Number(settings.feet)}/{z}/{x}/{y}`];

// Some ad blockers block OpenFreeMap's /planet address by mistake, so its maintainer offers the same
// tiles at /backup_planet. https://github.com/hyperknot/openfreemap/issues/151
const BASEMAPS = ['https://tiles.openfreemap.org/backup_planet', 'https://tiles.openfreemap.org/planet'];
let basemapTiles; // promise for the tile address, which changes with each weekly data update
async function findBasemap() {
  let problem;
  for (const url of BASEMAPS) {
    try {
      const res = await fetch(url);
      if (res.ok) return (await res.json()).tiles[0];
      problem = new Error(`${url} returned ${res.status}`);
    } catch (err) { problem = err; }
  }
  setTimeout(() => { basemapTiles = undefined; }, 5000); // let later tiles try again
  throw problem;
}
maplibregl.addProtocol('basemap', async ({ url }, abort) => {
  const [z, x, y] = tileOf(url);
  const template = await (basemapTiles ??= findBasemap());
  const address = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(address, { signal: abort.signal }); // the browser's cache serves the second source
  if (res.status === 204 || res.status === 404) return { data: new ArrayBuffer(0) };
  if (!res.ok) throw new Error(`Base map tile returned ${res.status}`);
  return { data: await res.arrayBuffer() };
});

let interval = intervalFor(START.zoom);
let map;
try {
  map = new maplibregl.Map({
    container: 'map',
    style: mapStyle({ demTiles: ['elevation://{z}/{x}/{y}'], demMaxzoom: DEM_MAXZOOM, contourTiles: contourTiles(interval), contourMinzoom: CONTOUR_MINZOOM }),
    ...START,
    minZoom: 1.5,
    maxZoom: 16.5,
    maxPitch: 75,
    attributionControl: { compact: false },
  });
} catch (err) {
  showAlert('This browser can’t draw the map because WebGL is turned off or unsupported. Try another browser.');
  throw err;
}
window.contourMap = map;

map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
const scale = new maplibregl.ScaleControl({ unit: 'imperial' });
map.addControl(scale, 'bottom-right');
const styleReady = new Promise((resolve) => map.once('style.load', resolve));

/* ---------- Units, contour interval and key ---------- */
if (innerWidth <= 760) document.querySelector('.settings').open = false; // phones need the room for the map
const fmt = new Intl.NumberFormat('en-US');
const unit = () => (settings.feet ? 'ft' : 'm');
const height = (meters) => `${fmt.format(Math.round(settings.feet ? meters * FEET : meters))} ${unit()}`;
const round = (n) => n.toLocaleString('en-US', { maximumSignificantDigits: 3 });
const METERS_PER_MILE = 1609.344;
function length(meters) {
  if (settings.feet) return meters < METERS_PER_MILE / 10 ? `${fmt.format(Math.round(meters * FEET))} ft` : `${round(meters / METERS_PER_MILE)} mi`;
  return meters < 1000 ? `${fmt.format(Math.round(meters))} m` : `${round(meters / 1000)} km`;
}
function surface(m2) {
  if (settings.feet) return m2 < METERS_PER_MILE ** 2 / 10 ? `${round(m2 / 4046.856)} acres` : `${round(m2 / METERS_PER_MILE ** 2)} sq mi`;
  return m2 < 1e5 ? `${fmt.format(Math.round(m2))} m²` : `${round(m2 / 1e6)} km²`;
}

let drawnAs = `${interval}/true`;
function updateKey() {
  const shown = map.getZoom() >= CONTOUR_MINZOOM;
  $('interval').textContent = shown ? `Contour interval: ${fmt.format(interval)} ${unit()}` : 'Zoom in to see contour lines.';
  $('key-lines').hidden = !shown;
  $('index-text').textContent = `Every ${fmt.format(interval * 5)} ${unit()}`;
  $('minor-text').textContent = `Every ${fmt.format(interval)} ${unit()}`;
  $('too-fine').hidden = !shown || !settings.interval || settings.interval === interval;
  $('too-fine').textContent = `Zoom in closer for ${fmt.format(settings.interval)} ${unit()} lines.`;
}
function updateInterval() {
  interval = intervalFor(map.getZoom());
  if (drawnAs !== `${interval}/${settings.feet}`) {
    drawnAs = `${interval}/${settings.feet}`;
    for (const id of ['contours', 'contour-names']) map.getSource(id)?.setTiles(contourTiles(interval));
  }
  updateKey();
}
function applySettings() {
  const choices = CHOICES[settings.feet ? 'feet' : 'meters'];
  if (settings.interval && !choices.includes(settings.interval)) settings.interval = null;
  $('choose-interval').replaceChildren(new Option('Automatic', ''), ...choices.map((n) => new Option(`${fmt.format(n)} ${unit()}`, n)));
  $('choose-interval').value = settings.interval ?? '';
  $('feet').setAttribute('aria-pressed', String(settings.feet));
  $('meters').setAttribute('aria-pressed', String(!settings.feet));
  scale.setUnit(settings.feet ? 'imperial' : 'metric');
  map.setLayoutProperty('peak', 'text-field', peakLabel(settings.feet));
  updateInterval();
}
map.on('moveend', updateInterval);
updateKey();
function useUnits(feet) {
  if (settings.feet === feet) return;
  Object.assign(settings, { feet, interval: null }); // 40 ft has no matching round number of meters
  applySettings();
  popup?.remove();
  showMarks(marks.state());
  if (profile) showProfile();
}
$('feet').addEventListener('click', () => styleReady.then(() => useUnits(true)));
$('meters').addEventListener('click', () => styleReady.then(() => useUnits(false)));
$('choose-interval').addEventListener('change', (e) => { settings.interval = Number(e.target.value) || null; updateInterval(); });

/* ---------- Flat map and 3D terrain ---------- */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let is3d = false;
function setView(threeD) {
  if (threeD === is3d) return;
  popup?.remove();
  is3d = threeD;
  $('flat').setAttribute('aria-pressed', String(!threeD));
  $('terrain').setAttribute('aria-pressed', String(threeD));
  $('stretch').hidden = !threeD;
  $('stretch').textContent = `Heights are stretched ${STRETCH}× in 3D.`;
  map.setTerrain(threeD ? { source: 'dem-terrain', exaggeration: STRETCH } : null);
  map.easeTo({ pitch: threeD ? 62 : 0, bearing: threeD ? -20 : 0, duration: calm.matches ? 0 : 1200 });
}
$('flat').addEventListener('click', () => styleReady.then(() => setView(false)));
$('terrain').addEventListener('click', () => styleReady.then(() => setView(true)));

/* ---------- Place search ---------- */
let lastSearch = 0;
let marker;
const cache = new Map();

function say(text) { $('search-msg').textContent = text; $('search-msg').hidden = !text; }
function clearResults() { $('results').replaceChildren(); $('results').hidden = true; }

function parseCoords(text) {
  const m = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!m) return null;
  const lat = Number(m[1]), lng = Number(m[2]);
  return Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

function goTo({ lng, lat, bounds }) {
  let camera = { center: [lng, lat], zoom: 13 };
  if (bounds) {
    const fit = map.cameraForBounds(bounds, { padding: 60, maxZoom: 14 });
    // A named peak has a tiny box and a state has a huge one, so keep the zoom where contours are readable.
    if (fit) camera.zoom = Math.max(8, Math.min(13, fit.zoom));
  }
  marker ??= new maplibregl.Marker({ color: '#b3401f' });
  marker.setLngLat([lng, lat]).addTo(map);
  popup?.remove();
  map.jumpTo(camera);
}

async function askNominatim(params) {
  // The service allows one request per second.
  const wait = lastSearch + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastSearch = Date.now();
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.search = new URLSearchParams({ format: 'jsonv2', limit: '6', 'accept-language': 'en', ...params });
  const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Search returned ${res.status}`);
  return (await res.json()).map((p) => {
    const [name, ...rest] = p.display_name.split(', ');
    const [s, n, w, e] = p.boundingbox.map(Number);
    return { name, detail: rest.join(', '), lat: Number(p.lat), lng: Number(p.lon), bounds: [[w, s], [e, n]] };
  });
}

// The service needs every word to match, so a town plus part of a street name can find nothing even
// when the street is close by. Set the last or first word aside, find the town, then look for that word near it.
async function findNearby(query) {
  const words = query.split(/[\s,]+/).filter(Boolean);
  if (words.length < 2) return [];
  for (const [town, rest] of [[words.slice(0, -1), words.at(-1)], [words.slice(1), words[0]]]) {
    const [anchor] = await askNominatim({ q: town.join(' '), limit: '1' });
    if (!anchor) continue;
    const { lat, lng } = anchor;
    const near = await askNominatim({ q: rest, viewbox: [lng - 0.08, lat + 0.06, lng + 0.08, lat - 0.06].join(','), bounded: '1' });
    if (near.length || words.length > 2) return [...near, anchor];
  }
  return [];
}

async function findPlaces(query) {
  const key = query.toLowerCase();
  if (!cache.has(key)) {
    const exact = await askNominatim({ q: query });
    cache.set(key, exact.length ? { places: exact, exact: true } : { places: await findNearby(query), exact: false });
  }
  return cache.get(key);
}

function choose(place) {
  goTo(place);
  clearResults();
  say(`Showing ${place.name}.`);
}

$('search-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('go').disabled) return;
  const query = $('q').value.trim();
  clearResults();
  if (!query) { say('Type a place name first.'); return; }
  const coords = parseCoords(query);
  if (coords) { goTo(coords); say(`Showing ${coords.lat}, ${coords.lng}.`); return; }

  $('go').disabled = true;
  say('Searching…');
  try {
    const { places, exact } = await findPlaces(query);
    if (!places.length) say(`No places found for “${query}”. Check the spelling, or add a state or country.`);
    else if (exact && places.length === 1) choose(places[0]);
    else {
      say(exact ? 'Choose a place:' : `No exact match for “${query}”. Closest matches:`);
      for (const place of places) {
        const button = document.createElement('button');
        button.type = 'button';
        const strong = document.createElement('strong');
        strong.textContent = place.name;
        const span = document.createElement('span');
        span.textContent = place.detail;
        button.append(strong, span);
        button.addEventListener('click', () => choose(place));
        const li = document.createElement('li');
        li.append(button);
        $('results').append(li);
      }
      $('results').hidden = false;
    }
  } catch (err) {
    console.warn(err);
    say('Place search isn’t answering. Your network may be blocking it. You can still type a latitude and longitude, such as 44.11, -73.92.');
  } finally {
    $('go').disabled = false;
  }
});

/* ---------- Elevation at a click ---------- */
let popup;
let asking;
const heightsAt = async (points, z, abort = new AbortController()) => new Float32Array(await elevationJob('heights', { points, z }, abort));
async function showElevation({ lng, lat }) {
  popup?.remove();
  asking?.abort();
  const abort = asking = new AbortController();
  const box = document.createElement('p');
  box.className = 'spot';
  box.textContent = 'Reading elevation…';
  popup = new maplibregl.Popup({ closeButton: true, maxWidth: '240px' }).setLngLat([lng, lat]).setDOMContent(box).addTo(map);
  try {
    const [meters] = await heightsAt([[lng, lat]], DEM_MAXZOOM, abort);
    const strong = document.createElement('strong');
    strong.textContent = height(meters);
    box.replaceChildren(strong, `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(4)}° ${lng < 0 ? 'W' : 'E'}`);
  } catch (err) {
    if (!abort.signal.aborted) { console.warn(err); box.textContent = 'Elevation isn’t loading here. Try again in a moment.'; }
  }
}

/* ---------- Drawing ---------- */
const HINTS = {
  pin: 'Click the map to drop a pin.',
  text: 'Click the map where the text should go.',
  line: 'Click along the line. Double-click or press Finish to end it.',
  shape: 'Click each corner. Double-click or press Finish to close it.',
  change: 'Click a mark to change it. Drag its dots to move it.',
};
if (matchMedia('(pointer: coarse)').matches) {
  for (const key in HINTS) HINTS[key] = HINTS[key].replace('Double-click', 'Double-tap').replace('Click', 'Tap');
}
const NAMES = { pin: 'Pin', line: 'Line', shape: 'Shape', text: 'Text' };
let unsaved = false;
let profile = null; // { id, points, samples }

const marks = createMarks(map, {
  onPlainClick: showElevation,
  onChange(state, changed) {
    if (changed) { unsaved = true; keepDraft(); }
    showMarks(state);
    if (state.tool || state.selected) popup?.remove();
    const line = profile && state.marks.find((m) => m.id === profile.id);
    if (profile && !line) closeProfile();
    else if (profile && line.points !== profile.points) openProfile(line);
  },
});

let describing;
let lastSelected;
function showMarks(state) {
  const { tool, selected } = state;
  for (const button of document.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  $('hint').textContent = tool ? HINTS[tool] : state.marks.length ? HINTS.change : 'Pick a tool to start your map.';
  $('drawing').hidden = !tool;
  document.body.classList.toggle('drawing', Boolean(tool));
  $('finish').hidden = $('drop-point').hidden = tool !== 'line' && tool !== 'shape';
  $('finish').disabled = !state.canFinish;
  $('drop-point').disabled = !state.draft;
  $('undo').disabled = !state.canUndo;
  $('redo').disabled = !state.canRedo;
  $('save').disabled = $('clear').disabled = !state.marks.length && !state.title;
  if ($('map-title').value !== state.title) $('map-title').value = state.title;
  $('selected').hidden = !selected;
  $('colors').hidden = !selected && !tool;
  for (const input of $('colors').querySelectorAll('input')) input.checked = input.value === (selected?.color ?? state.color);
  if (selected) {
    $('selected-name').textContent = NAMES[selected.type];
    $('label-name').textContent = selected.type === 'text' ? 'Text' : 'Label';
    if ($('label').value !== selected.label) $('label').value = selected.label;
    $('show-profile').hidden = selected.type !== 'line';
    describe(selected);
    // On phones the panel is short, so bring the label box into view.
    if (selected.id !== lastSelected && innerWidth <= 760) $('tools').scrollTop = $('selected').offsetTop - 8;
  }
  lastSelected = selected?.id;
  $('list').replaceChildren(...state.marks.map((m) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(m.id === selected?.id));
    const dot = document.createElement('i');
    dot.style.background = COLORS[m.color];
    button.append(dot, m.label ? `${m.label} (${NAMES[m.type].toLowerCase()})` : NAMES[m.type]);
    button.addEventListener('click', () => {
      marks.select(m.id);
      const box = m.points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(m.points[0], m.points[0]));
      if (!map.getBounds().contains(box.getCenter())) map.jumpTo({ center: box.getCenter() });
    });
    const li = document.createElement('li');
    li.append(button);
    return li;
  }));
  $('list-title').hidden = !state.marks.length;
}
async function describe(mark) {
  describing?.abort();
  const abort = describing = new AbortController();
  const facts = $('facts');
  if (mark.type === 'line') { facts.textContent = `Length: ${length(pathLength(mark.points))}`; return; }
  if (mark.type === 'shape') { facts.textContent = `Area: ${surface(area(mark.points))}. Distance around: ${length(pathLength([...mark.points, mark.points[0]]))}`; return; }
  facts.textContent = '';
  try {
    const [meters] = await heightsAt(mark.points, DEM_MAXZOOM, abort);
    if (!abort.signal.aborted) facts.textContent = `Elevation: ${height(meters)}`;
  } catch { /* the label and color still work without it */ }
}

function toggleTools(open) {
  $('tools').hidden = !open;
  $('tools-open').setAttribute('aria-expanded', String(open));
  $('tools-open').querySelector('span').textContent = open ? 'Done' : 'Edit map';
  document.body.classList.toggle('editing', open);
  if (!open) marks.cancel();
}
$('tools-open').addEventListener('click', () => styleReady.then(() => toggleTools($('tools').hidden)));
for (const button of document.querySelectorAll('[data-tool]')) {
  button.addEventListener('click', () => { closeProfile(); marks.use(button.dataset.tool); });
}
$('finish').addEventListener('click', () => marks.finish());
$('drop-point').addEventListener('click', () => marks.dropLastPoint());
$('stop').addEventListener('click', () => marks.cancel());
$('undo').addEventListener('click', () => marks.undo());
$('redo').addEventListener('click', () => marks.redo());
$('remove').addEventListener('click', () => marks.remove());
$('clear').addEventListener('click', () => { marks.clear(); fileSay('Map cleared. Undo brings it back.'); });
$('label').addEventListener('input', (e) => marks.setLabel(e.target.value));
$('label').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.target.blur(); marks.select(null); } });
$('map-title').addEventListener('input', (e) => marks.setTitle(e.target.value));
$('colors').addEventListener('change', (e) => marks.setColor(e.target.value));
$('show-profile').addEventListener('click', () => openProfile(marks.state().selected));

document.addEventListener('keydown', (e) => {
  if ($('about').open || $('tools').hidden || e.target.closest('input, select, textarea, summary')) return;
  const { tool, selected } = marks.state();
  const onMap = e.target === map.getCanvas() || e.target === document.body;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) marks.redo(); else marks.undo(); return; }
  if (e.key === 'Escape') marks.cancel();
  else if (!onMap) return;
  else if (tool && e.key === ' ') { e.preventDefault(); marks.placeAtCenter(); }
  else if (tool && e.key === 'Enter') { e.preventDefault(); marks.finish(); }
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (tool) marks.dropLastPoint(); else if (selected) marks.remove(); }
});
// Keyboard users aim with a crosshair at the center of the map.
const canvas = map.getCanvas();
const aim = () => { $('crosshair').hidden = !marks.state().tool || document.activeElement !== canvas || !canvas.matches(':focus-visible'); };
canvas.addEventListener('focus', aim);
canvas.addEventListener('blur', aim);
canvas.addEventListener('keydown', () => setTimeout(aim));
canvas.addEventListener('pointerdown', () => { $('crosshair').hidden = true; });

/* ---------- Elevation profile ---------- */
let profiling;
async function openProfile(line) {
  profiling?.abort();
  const abort = profiling = new AbortController();
  const opening = profile?.id !== line.id;
  if (opening) { $('profile-stats').textContent = 'Reading elevations…'; $('chart').replaceChildren(); $('profile-table').replaceChildren(); }
  profile = { id: line.id, points: line.points, samples: null };
  $('profile-title').textContent = line.label ? `Elevation profile: ${line.label}` : 'Elevation profile';
  $('profile').hidden = false;
  document.body.classList.add('profiling');
  if (opening) keepInView(line.points);
  const path = walk(line.points, 161);
  // The coarsest tiles that still have a cell for every sample.
  const gap = path.at(-1).d / 160, cell = 156543 * Math.cos((line.points[0][1] * Math.PI) / 180);
  const z = Math.max(4, Math.min(DEM_MAXZOOM, Math.ceil(Math.log2(cell / Math.max(gap, 1)))));
  try {
    const found = await heightsAt(path.map((p) => p.at), z, abort);
    if (abort.signal.aborted || !profile) return;
    profile.samples = path.map((p, i) => ({ ...p, meters: found[i] }));
    showProfile();
  } catch (err) {
    if (abort.signal.aborted) return;
    console.warn(err);
    $('profile-stats').textContent = 'Elevations aren’t loading. Close this and try again in a moment.';
  }
}
// Moves the map only when the panels would cover part of the line.
function keepInView(points) {
  const beside = innerWidth > 760 && !$('tools').hidden;
  const search = document.querySelector('.top').getBoundingClientRect();
  const right = (beside ? $('tools').offsetLeft : innerWidth) - 24, bottom = $('profile').getBoundingClientRect().top - 24;
  // The larger of the two clear areas: beside the search box or below it.
  const next = { left: search.right + 24, top: 24, right, bottom }, below = { left: 24, top: search.bottom + 36, right, bottom };
  const room = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
  const free = room(next) > room(below) ? next : below;
  if (room(free) < 4000) return;
  const covered = points.some((at) => {
    const { x, y } = map.project(at);
    return x < free.left || x > free.right || y < free.top || y > free.bottom;
  });
  if (!covered) return;
  const bounds = points.reduce((box, at) => box.extend(at), new maplibregl.LngLatBounds(points[0], points[0]));
  map.fitBounds(bounds, {
    padding: { left: free.left, top: free.top, right: innerWidth - free.right, bottom: innerHeight - free.bottom },
    bearing: map.getBearing(), pitch: map.getPitch(), maxZoom: map.getZoom(), duration: 500,
  });
}
function showProfile() {
  if (!profile?.samples) return;
  const mi = settings.feet;
  const samples = profile.samples.map(({ d, meters, at }) => ({ d: mi ? d / METERS_PER_MILE : d / 1000, h: mi ? meters * FEET : meters, at, meters }));
  const [first, last] = [samples[0], samples.at(-1)];
  const all = samples.map((s) => s.meters);
  const facts = `Lowest ${height(Math.min(...all))}. Highest ${height(Math.max(...all))}. Gradient from start to end: ${round(Math.abs(last.h - first.h) / last.d)} ${mi ? 'ft per mile' : 'm per km'}.`;
  $('profile-stats').textContent = facts;
  drawProfile($('chart'), samples, {
    distanceUnit: mi ? 'miles' : 'kilometers',
    heightUnit: unit(),
    onPoint(s) {
      $('profile-stats').textContent = s ? `${s.d.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${mi ? 'mi' : 'km'} from the start: ${height(s.meters)}` : facts;
      if (s) spot.setLngLat(s.at).addTo(map); else spot.remove();
    },
  });
  const rows = Array.from({ length: 11 }, (_, i) => samples[i * 16]).map((s) => {
    const tr = document.createElement('tr');
    for (const text of [s.d.toFixed(2), fmt.format(Math.round(s.h))]) tr.append(Object.assign(document.createElement('td'), { textContent: text }));
    return tr;
  });
  const head = document.createElement('tr');
  for (const text of [`Distance (${mi ? 'mi' : 'km'})`, `Elevation (${unit()})`]) head.append(Object.assign(document.createElement('th'), { textContent: text, scope: 'col' }));
  $('profile-table').replaceChildren(head, ...rows);
}
const spot = new maplibregl.Marker({ element: Object.assign(document.createElement('div'), { className: 'profile-spot' }) });
function closeProfile() {
  profiling?.abort();
  profile = null;
  spot.remove();
  $('profile').hidden = true;
  document.body.classList.remove('profiling');
}
$('profile-close').addEventListener('click', closeProfile);
addEventListener('resize', showProfile);

/* ---------- Saving and opening ---------- */
// Work stays on the person's own device. A copy lives in this tab only, so a reload doesn't lose it,
// and closing the tab removes it from a shared computer.
const DRAFT = 'contour-map-draft';
const pack = () => writeFile(marks.state(), {
  feet: settings.feet,
  interval: settings.interval,
  view: { center: map.getCenter().toArray(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), threeD: is3d },
});
function keepDraft() { try { sessionStorage.setItem(DRAFT, pack()); } catch { /* storage is off or full; saving to a file still works */ } }
function fileSay(text) { $('file-msg').textContent = text; }
function unpack(text) {
  const saved = readFile(text);
  marks.load(saved);
  Object.assign(settings, { feet: saved.settings.feet, interval: saved.settings.interval });
  applySettings();
  const { view } = saved.settings;
  if (view) {
    setView(view.threeD);
    map.jumpTo({ center: view.center, zoom: view.zoom, pitch: view.pitch, bearing: view.bearing });
  }
  showMarks(marks.state());
  return saved;
}
$('save').addEventListener('click', () => {
  const { title } = marks.state();
  const name = title.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'my-map';
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([pack()], { type: 'application/json' }));
  link.download = `${name}.contourmap.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  unsaved = false;
  fileSay(`Saved as ${link.download}. Look in your downloads.`);
});
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (!file) return;
  try {
    if (file.size > 5e6) throw new Error('That file is too big to be a saved map.');
    const { title, skipped } = unpack(await file.text());
    unsaved = false;
    fileSay(`Opened ${title ? `“${title}”` : file.name}.${skipped ? ` ${skipped} marks couldn’t be read.` : ''} Undo brings back what you had.`);
  } catch (err) {
    console.warn(err);
    fileSay(err.message);
  }
});
addEventListener('beforeunload', (e) => { if (unsaved && marks.state().marks.length) e.preventDefault(); });
styleReady.then(() => {
  applySettings();
  let draft;
  try { draft = sessionStorage.getItem(DRAFT); } catch { /* storage is off */ }
  if (!draft) return;
  try {
    if (unpack(draft).marks.length) { toggleTools(true); fileSay('Your marks from before the page reloaded are back.'); }
  } catch (err) { console.warn(err); }
});

/* ---------- Loading problems ---------- */
function showAlert(text) { $('alert-text').textContent = text; $('alert').hidden = false; }
$('alert-close').addEventListener('click', () => { $('alert').hidden = true; });
const problems = {
  contours: 'Contour lines aren’t loading. Your network may be blocking s3.amazonaws.com. “Map check” under “About the data” has details.',
  'dem-shade': 'Hill shading and 3D terrain aren’t loading. “Map check” under “About the data” has details.',
  basemap: 'Roads and water aren’t loading. An ad blocker or your network may be blocking tiles.openfreemap.org. Contour lines still work.',
  names: 'Names aren’t loading. “Map check” under “About the data” has details.',
  'contour-names': 'Contour labels aren’t loading. “Map check” under “About the data” has details.',
};
const loaded = {}, failed = {}, lastError = {};
map.on('sourcedata', ({ tile, sourceId }) => {
  if (tile?.state !== 'loaded') return;
  loaded[sourceId] = (loaded[sourceId] || 0) + 1;
  if ($('alert').dataset.source === sourceId) $('alert').hidden = true;
});
map.on('error', ({ error, sourceId }) => {
  console.warn(sourceId || '', error);
  failed[sourceId] = (failed[sourceId] || 0) + 1;
  lastError[sourceId] = String(error?.message || error).slice(0, 160);
  if (!problems[sourceId] || loaded[sourceId] || failed[sourceId] < 3) return;
  const order = Object.keys(problems);
  const showing = $('alert').hidden ? order.length : order.indexOf($('alert').dataset.source);
  if (order.indexOf(sourceId) >= showing) return;
  $('alert').dataset.source = sourceId;
  showAlert(problems[sourceId]);
});

// Plain facts to read out or copy when something is missing on a particular device.
function mapCheck() {
  const count = (layers) => map.queryRenderedFeatures({ layers }).length;
  const c = map.getCenter();
  return [
    `Place: ${c.lat.toFixed(3)}, ${c.lng.toFixed(3)}, zoom ${map.getZoom().toFixed(1)}`,
    `Contour lines in view: ${count(['contour-minor', 'contour-index'])}. Contour labels: ${count(['contour-label', 'contour-label-minor'])}. Names: ${count(['road-name', 'place', 'peak', 'water-name', 'park-name', 'stream-name'])}`,
    `Contours computed ${elevationStatus.mode}: ${tally.drawn} drawn, ${tally.empty} empty`,
    ...Object.keys(problems).map((id) => `${id}: ${loaded[id] || 0} loaded, ${failed[id] || 0} failed${lastError[id] ? ` (${lastError[id]})` : ''}`),
    navigator.userAgent,
  ].join('\n');
}

$('about-open').addEventListener('click', () => { $('check').textContent = mapCheck(); $('about').showModal(); });
