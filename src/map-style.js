// A plain topographic look, so the brown contour lines are the strongest thing on the map.
// Base map tiles follow the OpenMapTiles schema.
const name = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];
const regular = ['Noto Sans Regular'];
const bold = ['Noto Sans Bold'];
const italic = ['Noto Sans Italic'];
const halo = { 'text-halo-color': 'rgba(251,250,245,0.92)', 'text-halo-width': 1.6 };
const bigRoads = ['motorway', 'trunk', 'primary', 'secondary'];
const contourText = { 'symbol-placement': 'line', 'text-field': ['number-format', ['get', 'ele'], { locale: 'en-US' }], 'text-max-angle': ['step', ['zoom'], 80, 13, 50], 'text-padding': 4 };
const byZoom = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];

export function mapStyle({ demTiles, demMaxzoom, contourTiles, contourMinzoom }) {
  const demSource = { type: 'raster-dem', encoding: 'terrarium', tiles: demTiles, maxzoom: demMaxzoom, tileSize: 256 };
  // Text gets its own copy of each source. If labels can't be drawn on some device, the map
  // library drops the whole tile, and this way lines, roads and water stay.
  const base = { source: 'basemap' };
  const names = { source: 'names' };
  return {
    version: 8,
    // If these fonts can't be reached, the map library draws labels with the device's own fonts.
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      basemap: {
        type: 'vector', tiles: ['basemap://{z}/{x}/{y}'], maxzoom: 14,
        attribution: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      },
      names: { type: 'vector', tiles: ['basemap://{z}/{x}/{y}'], maxzoom: 14 },
      'dem-shade': { ...demSource, attribution: '<a href="https://registry.opendata.aws/terrain-tiles" target="_blank" rel="noopener">Terrain Tiles</a>' },
      'dem-terrain': demSource,
      contours: { type: 'vector', tiles: contourTiles, minzoom: contourMinzoom, maxzoom: 15 },
      'contour-names': { type: 'vector', tiles: contourTiles, minzoom: contourMinzoom, maxzoom: 15 },
    },
    sky: { 'sky-color': '#a9cbe0', 'horizon-color': '#eef1ea', 'fog-color': '#eef1ea', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': '#f4f1e6' } },
      { id: 'grass', type: 'fill', ...base, 'source-layer': 'landcover', filter: ['in', ['get', 'class'], ['literal', ['grass', 'wetland']]], paint: { 'fill-color': '#e6ebd0', 'fill-antialias': false } },
      { id: 'wood', type: 'fill', ...base, 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': '#d2e2bd', 'fill-antialias': false } },
      { id: 'ice', type: 'fill', ...base, 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'ice'], paint: { 'fill-color': '#eef5f8', 'fill-antialias': false } },
      { id: 'town', type: 'fill', ...base, 'source-layer': 'landuse', filter: ['in', ['get', 'class'], ['literal', ['residential', 'commercial', 'industrial', 'retail']]], paint: { 'fill-color': '#e8e1d6', 'fill-opacity': 0.7 } },
      { id: 'shade', type: 'hillshade', source: 'dem-shade', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#4b4a3a', 'hillshade-highlight-color': '#fffdf2', 'hillshade-accent-color': '#6d6a55' } },
      { id: 'contour-minor', type: 'line', source: 'contours', 'source-layer': 'contours', filter: ['==', ['get', 'level'], 0], paint: { 'line-color': '#8f5524', 'line-opacity': 0.75, 'line-width': byZoom(9, 0.5, 14, 0.9) } },
      { id: 'contour-index', type: 'line', source: 'contours', 'source-layer': 'contours', filter: ['>', ['get', 'level'], 0], paint: { 'line-color': '#7d4517', 'line-width': byZoom(9, 1.1, 14, 1.9) } },
      // Water sits above the contours, so sea-floor lines don't show.
      { id: 'water', type: 'fill', ...base, 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': '#b9d9ea' } },
      { id: 'river', type: 'line', ...base, 'source-layer': 'waterway', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'line-color': '#6fafd2', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, ['match', ['get', 'class'], 'river', 0.8, 0.2], 14, ['match', ['get', 'class'], 'river', 2.6, 1.2]] } },
      { id: 'path', type: 'line', ...base, 'source-layer': 'transportation', minzoom: 12.5, filter: ['in', ['get', 'class'], ['literal', ['path', 'track']]], paint: { 'line-color': '#5f5f58', 'line-width': 1, 'line-dasharray': [3, 2] } },
      { id: 'road-minor', type: 'line', ...base, 'source-layer': 'transportation', minzoom: 12, filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'tertiary']]], paint: { 'line-color': '#a9a79c', 'line-width': byZoom(12, 0.5, 16, 3) } },
      { id: 'road-major', type: 'line', ...base, 'source-layer': 'transportation', minzoom: 7, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary']]], paint: { 'line-color': '#77766e', 'line-width': byZoom(7, 0.5, 11, 1.2, 16, 5) } },
      { id: 'border', type: 'line', ...base, 'source-layer': 'boundary', filter: ['all', ['==', ['typeof', ['get', 'admin_level']], 'number'], ['<=', ['get', 'admin_level'], 4], ['!=', ['get', 'maritime'], 1], ['!', ['has', 'claimed_by']]], paint: { 'line-color': '#6b6277', 'line-width': ['match', ['get', 'admin_level'], 2, 1.4, 0.8], 'line-dasharray': [4, 2] } },
      // Labels. Later layers win when two labels want the same spot.
      { id: 'contour-label-minor', type: 'symbol', source: 'contour-names', 'source-layer': 'contours', minzoom: 14.5, filter: ['==', ['get', 'level'], 0], layout: { ...contourText, 'symbol-spacing': 420, 'text-font': regular, 'text-size': 11 }, paint: { 'text-color': '#7d4517', ...halo } },
      { id: 'road-name', type: 'symbol', ...names, 'source-layer': 'transportation_name', minzoom: 12.5, filter: ['step', ['zoom'], ['in', ['get', 'class'], ['literal', bigRoads]], 14, ['in', ['get', 'class'], ['literal', [...bigRoads, 'tertiary', 'minor', 'service']]], 14.5, ['has', 'name']], layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': name, 'text-font': regular, 'text-size': byZoom(13, 11, 16, 13), 'text-max-angle': 35, 'symbol-sort-key': ['match', ['get', 'class'], bigRoads, 0, 'tertiary', 1, 2] }, paint: { 'text-color': '#45443e', ...halo } },
      { id: 'stream-name', type: 'symbol', ...names, 'source-layer': 'waterway', minzoom: 12.5, filter: ['has', 'name'], layout: { 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-field': name, 'text-font': italic, 'text-size': 11.5 }, paint: { 'text-color': '#245f82', ...halo } },
      { id: 'contour-label', type: 'symbol', source: 'contour-names', 'source-layer': 'contours', filter: ['>', ['get', 'level'], 0], layout: { ...contourText, 'symbol-spacing': ['step', ['zoom'], 140, 13, 250], 'text-font': bold, 'text-size': 11.5 }, paint: { 'text-color': '#6a380f', ...halo } },
      { id: 'park-name', type: 'symbol', ...names, 'source-layer': 'park', minzoom: 11, filter: ['all', ['has', 'name'], ['==', ['geometry-type'], 'Point']], layout: { 'text-field': name, 'text-font': italic, 'text-size': 11.5, 'text-max-width': 8, 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': '#3f6630', ...halo } },
      { id: 'water-name', type: 'symbol', ...names, 'source-layer': 'water_name', layout: { 'text-field': name, 'text-font': italic, 'text-size': 12.5, 'text-max-width': 7 }, paint: { 'text-color': '#245f82', ...halo } },
      { id: 'peak', type: 'symbol', ...names, 'source-layer': 'mountain_peak', minzoom: 10, filter: ['all', ['in', ['get', 'class'], ['literal', ['peak', 'volcano']]], ['has', 'name']], layout: { 'text-field': ['concat', '▲\n', name, ['case', ['has', 'ele_ft'], ['concat', '\n', ['number-format', ['to-number', ['get', 'ele_ft'], 0], { locale: 'en-US' }], ' ft'], '']], 'text-font': bold, 'text-size': 12, 'symbol-sort-key': ['get', 'rank'], 'text-max-width': 9 }, paint: { 'text-color': '#33261a', ...halo } },
      { id: 'place', type: 'symbol', ...names, 'source-layer': 'place', filter: ['step', ['zoom'], ['in', ['get', 'class'], ['literal', ['city', 'town', 'village']]], 12, ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'island']]]], layout: { 'text-field': name, 'text-font': bold, 'text-size': ['match', ['get', 'class'], 'city', 16, 'town', 14, 'village', 13, 12], 'symbol-sort-key': ['get', 'rank'], 'text-max-width': 8 }, paint: { 'text-color': '#23302b', ...halo } },
      { id: 'region', type: 'symbol', ...names, 'source-layer': 'place', maxzoom: 7, filter: ['in', ['get', 'class'], ['literal', ['country', 'state']]], layout: { 'text-field': name, 'text-font': regular, 'text-size': ['match', ['get', 'class'], 'country', 14, 11], 'symbol-sort-key': ['get', 'rank'] }, paint: { 'text-color': '#4a4456', ...halo } },
    ],
  };
}
