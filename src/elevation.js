// Sends elevation jobs to a worker, and does them on the page when the worker doesn't start.
import workerCode from 'elevation-worker-code';
import { jobs } from './elevation-core.js';

export { DEM_MAXZOOM } from './elevation-core.js';
export const elevationStatus = { mode: 'starting' };

const waiting = new Map();
let nextId = 1;

const worker = new Promise((resolve) => {
  const giveUp = (why) => { elevationStatus.mode = `on the page (${why})`; resolve(null); };
  try {
    const w = new Worker(URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' })));
    const timer = setTimeout(() => giveUp('worker was too slow to start'), 4000);
    w.onerror = (e) => {
      clearTimeout(timer);
      giveUp(e.message || 'worker failed');
      for (const { reject } of waiting.values()) reject(new Error('Elevation worker stopped'));
      waiting.clear();
    };
    w.onmessage = ({ data }) => {
      if (data.ready) { clearTimeout(timer); elevationStatus.mode = 'in a worker'; resolve(w); return; }
      const call = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) call?.reject(new Error(data.error)); else call?.resolve(data.result);
    };
  } catch (err) { giveUp(err.message); }
});

export async function elevationJob(job, args, abort) {
  const w = await worker;
  abort.signal.throwIfAborted();
  if (!w) return jobs[job](args, abort);
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    abort.signal.addEventListener('abort', () => {
      if (!waiting.delete(id)) return;
      w.postMessage({ id, cancel: true });
      reject(abort.signal.reason);
    }, { once: true });
    w.postMessage({ id, job, args });
  });
}
