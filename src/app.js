import * as maplibregl from 'maplibre-gl';
import workerCode from 'maplibre-worker-code';
import { DEM_MAXZOOM, elevationJob, elevationStatus } from './elevation.js';
import { mapStyle } from './map-style.js';

const STRETCH = 1.5;
const CONTOUR_MINZOOM = 7;
const START = { center: [-73.9237, 44.1128], zoom: 13 }; // Mount Marcy, New York

const $ = (id) => document.getElementById(id);

// One contour interval for the whole view, in feet. Every fifth line is bold.
const INTERVALS = [
  [14, 20],
  [13, 40],
  [11.6, 100],
  [10, 200],
  [9, 500],
  [0, 1000],
];
const intervalFor = (zoom) => INTERVALS.find(([z]) => zoom >= z)[1];

maplibregl.setWorkerUrl(URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' })));

const tileOf = (url) => url.split('://')[1].split('/').map(Number);
maplibregl.addProtocol('elevation', async ({ url }, abort) => {
  const [z, x, y] = tileOf(url);
  return { data: await elevationJob('image', { z, x, y }, abort) };
});
const tally = { drawn: 0, empty: 0 };
maplibregl.addProtocol('contours', async ({ url }, abort) => {
  const [interval, z, x, y] = tileOf(url);
  const data = await elevationJob('contours', { z, x, y, interval }, abort);
  tally[data.byteLength > 40 ? 'drawn' : 'empty']++;
  return { data };
});
const contourTiles = (interval) => [`contours://${interval}/{z}/{x}/{y}`];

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
map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-right');

/* ---------- Contour interval and key ---------- */
const fmt = new Intl.NumberFormat('en-US');
function updateKey() {
  const shown = map.getZoom() >= CONTOUR_MINZOOM;
  $('interval').textContent = shown ? `Contour interval: ${fmt.format(interval)} ft` : 'Zoom in to see contour lines.';
  $('key-lines').hidden = !shown;
  $('index-text').textContent = `Every ${fmt.format(interval * 5)} ft`;
  $('minor-text').textContent = `Every ${fmt.format(interval)} ft`;
}
function updateInterval(zoom = map.getZoom()) {
  const next = intervalFor(zoom);
  if (next !== interval) {
    interval = next;
    for (const id of ['contours', 'contour-names']) map.getSource(id)?.setTiles(contourTiles(interval));
  }
  updateKey();
}
map.on('moveend', () => updateInterval());
updateKey();

/* ---------- Flat map and 3D terrain ---------- */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let is3d = false;
function setView(threeD) {
  if (threeD === is3d) return;
  is3d = threeD;
  $('flat').setAttribute('aria-pressed', String(!threeD));
  $('terrain').setAttribute('aria-pressed', String(threeD));
  $('stretch').hidden = !threeD;
  $('stretch').textContent = `Heights are stretched ${STRETCH}× in 3D.`;
  map.setTerrain(threeD ? { source: 'dem-terrain', exaggeration: STRETCH } : null);
  map.easeTo({ pitch: threeD ? 62 : 0, bearing: threeD ? -20 : 0, duration: calm.matches ? 0 : 1200 });
}
const styleReady = new Promise((resolve) => map.once('style.load', resolve));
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
