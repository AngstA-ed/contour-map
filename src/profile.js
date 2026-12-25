// The elevation profile: a cross-section of the land along one line.
const NS = 'http://www.w3.org/2000/svg';
const node = (name, attrs, text) => {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text != null) el.textContent = text;
  return el;
};
// Round steps that give about `count` gridlines.
function steps(low, high, count) {
  const rough = (high - low) / count || 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const out = [];
  for (let v = Math.ceil(low / step - 1e-9) * step; v <= high + step * 1e-9; v += step) out.push(Number(v.toFixed(9)) || 0); // drops rounding noise and minus zero
  return { step, ticks: out };
}

// samples: [{ d, h, at }] in the chart's own units (miles and feet, or kilometers and meters).
export function drawProfile(svg, samples, { distanceUnit, heightUnit, onPoint }) {
  const width = Math.max(280, svg.clientWidth || 600), height = 190;
  const box = { left: 62, right: 14, top: 12, bottom: 38 };
  const w = width - box.left - box.right, h = height - box.top - box.bottom;
  const length = samples.at(-1).d;
  const lowest = Math.min(...samples.map((s) => s.h)), highest = Math.max(...samples.map((s) => s.h));
  const pad = Math.max((highest - lowest) * 0.12, heightUnit === 'ft' ? 10 : 3);
  const y = steps(lowest - pad, highest + pad, 4);
  const low = Math.floor((lowest - pad) / y.step) * y.step, high = Math.ceil((highest + pad) / y.step) * y.step;
  const px = (d) => box.left + (d / length) * w;
  const py = (v) => box.top + (1 - (v - low) / (high - low)) * h;
  const number = (v, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits });

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.replaceChildren();
  const levels = steps(low, high, 4).ticks;
  for (const v of levels) {
    svg.append(node('line', { x1: box.left, x2: width - box.right, y1: py(v), y2: py(v), class: 'grid' }));
    svg.append(node('text', { x: box.left - 7, y: py(v) + 4, class: 'tick', 'text-anchor': 'end' }, v === levels.at(-1) ? `${number(v)} ${heightUnit}` : number(v)));
  }
  const x = steps(0, length, Math.max(3, Math.floor(w / 95)));
  for (const d of x.ticks) {
    svg.append(node('line', { x1: px(d), x2: px(d), y1: height - box.bottom, y2: height - box.bottom + 4, class: 'axis' }));
    svg.append(node('text', { x: px(d), y: height - box.bottom + 17, class: 'tick', 'text-anchor': 'middle' }, number(d, 3)));
  }
  svg.append(node('line', { x1: box.left, x2: width - box.right, y1: height - box.bottom, y2: height - box.bottom, class: 'axis' }));
  svg.append(node('text', { x: box.left + w / 2, y: height - 4, class: 'tick', 'text-anchor': 'middle' }, `Distance along the line (${distanceUnit})`));
  const line = samples.map((s, i) => `${i ? 'L' : 'M'}${px(s.d).toFixed(1)} ${py(s.h).toFixed(1)}`).join('');
  svg.append(node('path', { d: `${line}L${px(length)} ${height - box.bottom}L${box.left} ${height - box.bottom}Z`, class: 'land' }));
  svg.append(node('path', { d: line, class: 'surface' }));

  const cross = node('g', { class: 'cross', visibility: 'hidden' });
  const rule = node('line', { y1: box.top, y2: height - box.bottom, class: 'rule' });
  const dot = node('circle', { r: 5, class: 'dot' });
  cross.append(rule, dot);
  svg.append(cross);
  let at = -1;
  const show = (i) => {
    at = Math.max(0, Math.min(samples.length - 1, i));
    const s = samples[at];
    cross.setAttribute('visibility', 'visible');
    rule.setAttribute('x1', px(s.d)); rule.setAttribute('x2', px(s.d));
    dot.setAttribute('cx', px(s.d)); dot.setAttribute('cy', py(s.h));
    onPoint(s);
  };
  const hide = () => { at = -1; cross.setAttribute('visibility', 'hidden'); onPoint(null); };
  svg.onpointermove = svg.onpointerdown = (e) => {
    const r = svg.getBoundingClientRect();
    show(Math.round((((e.clientX - r.left) / r.width) * width - box.left) / w * (samples.length - 1)));
  };
  svg.onpointerleave = hide;
  svg.onblur = hide;
  svg.onkeydown = (e) => {
    const move = { ArrowRight: 4, ArrowLeft: -4, PageUp: 20, PageDown: -20 }[e.key];
    if (!move) return;
    e.preventDefault();
    show(at < 0 ? 0 : at + move);
  };
}
