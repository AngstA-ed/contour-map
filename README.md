# Contour Map Explorer

Search for a place, read its contour lines, and switch between a flat map and 3D terrain. It runs entirely in the browser, with no account, key or server.

## Change it

`src/` holds the page, styles, map style and code. After a change, run:

```
npm install
npm run build
```

That bundles everything into one file, `docs/index.html`, which GitHub Pages serves. You can also open that file directly by double-clicking it.

- `INTERVALS` in `src/app.js` sets the contour interval, in feet, for each zoom level. The whole view always uses one interval.
- `START` in `src/app.js` sets the opening location.
- `src/map-style.js` sets colors and labels.

## Data and limits

- Elevation comes from [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles). Detail varies by country, and a few places have false spikes when zoomed out.
- Roads, water and names come from [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, with data from OpenStreetMap.
- Place search uses the public [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) service, which allows one search per second across everyone using the map.

The map is for learning, not for navigation or surveying.
