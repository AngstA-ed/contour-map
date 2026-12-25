import { jobs } from './elevation-core.js';

const running = new Map();
self.onmessage = async ({ data: { id, job, args, cancel } }) => {
  if (cancel) { running.get(id)?.abort(); running.delete(id); return; }
  const abort = new AbortController();
  running.set(id, abort);
  try {
    const result = await jobs[job](args, abort);
    if (running.has(id)) self.postMessage({ id, result }, [result]);
  } catch (err) {
    if (running.has(id)) self.postMessage({ id, error: String(err?.message || err) });
  } finally { running.delete(id); }
};
self.postMessage({ ready: true });
