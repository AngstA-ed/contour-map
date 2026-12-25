// Drawing on the map: pins, lines, shapes and text. Holds the marks, undo history and mouse handling.
// It knows nothing about the panel; app.js listens through onChange.
import { COLORS } from './map-file.js';
import { middle } from './geo.js';

const NEEDS = { line: 2, shape: 3 };
const HIT_LAYERS = ['mark-pin', 'mark-name', 'mark-line', 'mark-fill'];

export function createMarks(map, { onChange, onPlainClick }) {
  let doc = { title: '', marks: [] };
  let undo = [], redo = [];
  let nextId = 1;
  let selected = null; // id
  let tool = null; // pin, line, shape, text, or null for looking around
  let draft = [];
  let cursor = null;
  let color = 'red';
  let typing = null; // id whose label is being typed, so one undo removes the whole edit

  const find = (id) => doc.marks.find((m) => m.id === id);
  const state = () => ({ ...doc, selected: find(selected) || null, tool, draft: draft.length, canFinish: draft.length >= NEEDS[tool], canUndo: undo.length > 0, canRedo: redo.length > 0, color });

  function draw() {
    const shape = (m, extra) => ({
      type: 'Feature',
      properties: { id: m.id, type: m.type, color: COLORS[m.color], selected: m.id === selected, ...extra },
      geometry: m.type === 'line' ? { type: 'LineString', coordinates: m.points }
        : m.type === 'shape' ? { type: 'Polygon', coordinates: [[...m.points, m.points[0]]] }
          : { type: 'Point', coordinates: m.points[0] },
    });
    const point = (at, properties) => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: at } });
    const set = (id, features) => map.getSource(id)?.setData({ type: 'FeatureCollection', features });

    const drawn = doc.marks.map((m) => shape(m));
    const path = cursor && draft.length ? [...draft, cursor] : draft;
    if (path.length > 1) drawn.push(shape({ id: 0, type: tool === 'shape' && path.length > 2 ? 'shape' : 'line', color, points: path }));
    set('marks', drawn);
    set('mark-names', doc.marks
      .map((m) => ({ m, label: m.label || (m.type === 'text' ? 'Text' : '') }))
      .filter(({ label }) => label)
      .map(({ m, label }) => point(middle(m.type, m.points), { id: m.id, type: m.type, label, color: COLORS[m.color] })));
    const chosen = find(selected);
    set('mark-handles', draft.length
      ? draft.map((p) => point(p, { color: COLORS[color] }))
      : chosen && NEEDS[chosen.type] ? chosen.points.map((p, index) => point(p, { id: chosen.id, index, color: COLORS[chosen.color] })) : []);
  }
  const refresh = (changed = false) => { draw(); onChange(state(), changed); };

  function commit(next) {
    undo.push(doc);
    if (undo.length > 100) undo.shift();
    redo = [];
    doc = { ...doc, ...next };
  }
  function edit(id, change, { typingLabel = false } = {}) {
    const marks = doc.marks.map((m) => (m.id === id ? { ...m, ...change } : m));
    if (typingLabel && typing === id) doc = { ...doc, marks };
    else commit({ marks });
    typing = typingLabel ? id : null;
    refresh(true);
  }
  function add(type, points) {
    const mark = { id: nextId++, type, points, color, label: '' };
    typing = null;
    commit({ marks: [...doc.marks, mark] });
    selected = mark.id;
  }
  function stopDrawing() { tool = null; draft = []; cursor = null; map.doubleClickZoom.enable(); map.getCanvas().style.cursor = ''; }

  // A double click arrives as two clicks in the same spot, so repeated points are dropped.
  function finish() {
    const apart = (a, b) => { const p = map.project(a), q = map.project(b); return Math.hypot(p.x - q.x, p.y - q.y) > 5; };
    const points = draft.filter((p, i) => !i || apart(draft[i - 1], p));
    if (tool === 'shape' && points.length > 3 && !apart(points[0], points.at(-1))) points.pop();
    if (points.length < NEEDS[tool]) { draft = points; refresh(); return; }
    const type = tool;
    stopDrawing();
    add(type, points);
    refresh(true);
  }
  function place(lngLat) {
    const at = [lngLat.lng, lngLat.lat];
    if (NEEDS[tool]) { draft = [...draft, at]; refresh(); return; }
    const type = tool;
    stopDrawing();
    add(type, [at]);
    refresh(true);
  }

  function hit(point, layers, reach) {
    const box = [[point.x - reach, point.y - reach], [point.x + reach, point.y + reach]];
    const found = map.queryRenderedFeatures(box, { layers });
    return layers.map((layer) => found.find((f) => f.layer.id === layer)).find(Boolean); // in order of preference
  }

  map.on('click', (e) => {
    if (tool) { place(e.lngLat); return; }
    const found = hit(e.point, HIT_LAYERS, 6);
    selected = found ? found.properties.id : null;
    typing = null;
    refresh();
    if (!found) onPlainClick(e.lngLat);
  });
  map.on('dblclick', (e) => { if (NEEDS[tool]) { e.preventDefault(); finish(); } });
  map.on('mousemove', (e) => {
    if (NEEDS[tool] && draft.length) { cursor = [e.lngLat.lng, e.lngLat.lat]; draw(); return; }
    if (tool || dragging) return;
    map.getCanvas().style.cursor = doc.marks.length && hit(e.point, ['mark-handle', ...HIT_LAYERS], 6) ? 'pointer' : '';
  });

  /* Dragging a corner of the selected line or shape, or a selected pin or text. */
  let dragging = null;
  function startDrag(e) {
    if (tool || !selected || e.points?.length > 1) return;
    const mark = find(selected);
    const reach = e.type === 'touchstart' ? 16 : 6;
    const found = NEEDS[mark.type] ? hit(e.point, ['mark-handle'], reach) : hit(e.point, ['mark-pin', 'mark-name'], reach);
    if (!found || found.properties.id !== selected) return;
    e.preventDefault(); // keeps the map still
    dragging = { id: selected, index: found.properties.index ?? 0, before: doc, moved: false };
    map.on(e.type === 'touchstart' ? 'touchmove' : 'mousemove', drag);
    map.once(e.type === 'touchstart' ? 'touchend' : 'mouseup', endDrag);
  }
  function drag(e) {
    dragging.moved = true;
    const { id, index } = dragging;
    doc = { ...doc, marks: doc.marks.map((m) => (m.id === id ? { ...m, points: m.points.map((p, i) => (i === index ? [e.lngLat.lng, e.lngLat.lat] : p)) } : m)) };
    draw();
  }
  function endDrag() {
    map.off('mousemove', drag);
    map.off('touchmove', drag);
    const { before, moved } = dragging;
    dragging = null;
    if (!moved) return;
    const after = doc;
    doc = before;
    typing = null;
    commit(after);
    refresh(true);
  }
  map.on('mousedown', startDrag);
  map.on('touchstart', startDrag);

  const step = (from, to) => {
    if (!from.length) return;
    to.push(doc);
    doc = from.pop();
    typing = null;
    if (!find(selected)) selected = null;
    refresh(true);
  };
  return {
    state,
    redraw: draw,
    use(next) {
      stopDrawing();
      tool = tool === next ? null : next;
      selected = null;
      if (tool) { map.getCanvas().style.cursor = 'crosshair'; if (NEEDS[tool]) map.doubleClickZoom.disable(); }
      refresh();
    },
    start(next) { stopDrawing(); selected = null; tool = next; map.getCanvas().style.cursor = 'crosshair'; if (NEEDS[next]) map.doubleClickZoom.disable(); refresh(); },
    cancel() { if (tool) stopDrawing(); else selected = null; refresh(); },
    finish,
    placeAtCenter() { if (tool) place(map.getCenter()); },
    dropLastPoint() { draft = draft.slice(0, -1); refresh(); },
    select(id) { stopDrawing(); selected = id; typing = null; refresh(); },
    setColor(next) { color = next; if (selected) edit(selected, { color: next }); else refresh(); },
    setLabel(label) { if (selected) edit(selected, { label }, { typingLabel: true }); },
    setTitle(title) { if (typing === 'title') doc = { ...doc, title }; else commit({ title }); typing = 'title'; refresh(true); },
    remove() { if (!selected) return; commit({ marks: doc.marks.filter((m) => m.id !== selected) }); selected = null; typing = null; refresh(true); },
    clear() { stopDrawing(); commit({ title: '', marks: [] }); selected = null; typing = null; refresh(true); },
    load({ title, marks }) {
      stopDrawing();
      commit({ title, marks: marks.map((m) => ({ ...m, id: nextId++ })) });
      selected = null; typing = null;
      refresh(true);
    },
    undo: () => step(undo, redo),
    redo: () => step(redo, undo),
  };
}
