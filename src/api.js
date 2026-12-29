const BASE = "http://localhost:8000";

// Wraps fetch with an AbortController timeout so the UI never hangs forever
// if the SSH tunnel drops mid-request.
const fetchWithTimeout = (url, opts = {}, timeoutMs = 15000) => {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: ctrl.signal })
    .finally(() => clearTimeout(id));
};

const checkStatus = async (res) => {
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return res.json();
};

export const startCluster   = () => fetchWithTimeout(`${BASE}/cluster/start`,  { method: "POST" }, 600000).then(checkStatus);
export const stopCluster    = () => fetchWithTimeout(`${BASE}/cluster/stop`,   { method: "POST" }, 120000).then(checkStatus);
export const getClusterStatus = () => fetchWithTimeout(`${BASE}/cluster/status`).then(checkStatus);
export const resetEnvironment = () => fetchWithTimeout(`${BASE}/control/reset`, { method: "POST" }, 30000).then(checkStatus);
export const setMode = (mode) => fetchWithTimeout(`${BASE}/control/mode`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }),
}, 20000).then(checkStatus);
export const startWorkload = (rps, duration_s) => fetchWithTimeout(`${BASE}/workload/start`, {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rps, duration_s }),
}, 15000).then(checkStatus);
export const stopWorkload = () => fetchWithTimeout(`${BASE}/workload/stop`, { method: "POST" }, 15000).then(checkStatus);

export const streamMetrics = (onData) => {
  const es = new EventSource(`${BASE}/metrics/stream`);
  es.onmessage = (e) => onData(JSON.parse(e.data));
  return () => es.close();
};
