// Paper-ready export: builds publication-style figures (SVG + 300 DPI PNG),
// CSV tables and the Markdown report, and downloads them as one .zip.
// Everything runs in the browser, so no extra dependencies or server calls.

// Okabe–Ito palette (colour-blind safe) + dash patterns so figures survive B/W print.
const PALETTE = ["#0072B2", "#D55E00", "#009E73", "#E69F00", "#CC79A7", "#56B4E9"];
const DASHES = ["", "6 3", "2 2", "8 3 2 3", "4 4", "1 3"];
const FONT = "Arial, Helvetica, sans-serif";
const W = 700, H = 360;            // SVG units; PNG is rendered at 3x (2100x1080 px, 7in @ 300 DPI)
const PNG_SCALE = 3;

const MODE_LABELS = {
  tier1_only: "B1: Redis only",
  tier2_static: "B2: Static pool",
  dynocache: "B3: DynoCache",
};
const modeLabel = (m) => MODE_LABELS[m] || m || "unknown";

// "worker-5d8c7b9f6-x2k4q   3m   41Mi" -> { worker: 41 } (summed per deployment)
function podMemoryByDeployment(raw) {
  const out = {};
  for (const line of (raw || "").trim().split("\n")) {
    const [pod, , mem] = line.trim().split(/\s+/);
    if (!mem) continue;
    const name = pod.replace(/-[a-z0-9]{6,10}-[a-z0-9]{5}$/, "");
    out[name] = (out[name] || 0) + parseFloat(mem.replace(/[^0-9.]/g, ""));
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (v) => (Math.abs(v) >= 100 || Number.isInteger(v) ? String(Math.round(v * 100) / 100) : v.toFixed(Math.abs(v) < 1 ? 2 : 1));

function niceTicks(min, max, count = 5) {
  if (!(max > min)) max = min + 1;
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

// ---------------------------------------------------------------- data ----

export function toRows(history) {
  if (!history.length) return [];
  const t0 = history[0].ts;
  return history.map((h) => ({
    time_s: Math.round((h.ts - t0) * 10) / 10,
    timestamp: new Date(h.ts * 1000).toISOString(),
    mode: h.proxy?.mode ?? "",
    tier1_pct: h.proxy?.tier1_pct ?? null,
    tier2_pct: h.proxy?.tier2_pct ?? null,
    tier1_count: h.proxy?.tier1_count ?? null,
    tier2_count: h.proxy?.tier2_count ?? null,
    p50_latency_ms: h.proxy?.p50_latency_ms ?? null,
    p95_latency_ms: h.proxy?.p95_latency_ms ?? null,
    wss_ema_mb: h.proxy?.wss_ema_bytes != null ? h.proxy.wss_ema_bytes / 1048576 : null,
    aps_replicas: h.aps_history?.replicas ?? null,
    aps_wss_mb: h.aps_history?.wss_bytes != null ? h.aps_history.wss_bytes / 1048576 : null,
    pod_memory_mi: podMemoryByDeployment(h.pod_memory_raw),
  }));
}

function modeSegments(rows) {
  const segs = [];
  for (const r of rows) {
    const last = segs[segs.length - 1];
    if (r.mode && (!last || last.mode !== r.mode)) segs.push({ mode: r.mode, x0: r.time_s, x1: r.time_s });
    else if (last) last.x1 = r.time_s;
  }
  return segs;
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const pick = (rows, k) => rows.map((r) => r[k]).filter((v) => v != null && !Number.isNaN(v));

export function summarize(rows) {
  const modes = [...new Set(rows.map((r) => r.mode).filter(Boolean))];
  const groups = modes.length ? modes.map((m) => [m, rows.filter((r) => r.mode === m)]) : [["all", rows]];
  return groups.map(([m, rs]) => {
    const rep = pick(rs, "aps_replicas");
    const p95 = pick(rs, "p95_latency_ms");
    return {
      mode: m,
      snapshots: rs.length,
      avg_tier1_pct: mean(pick(rs, "tier1_pct")),
      avg_tier2_pct: mean(pick(rs, "tier2_pct")),
      avg_p50_ms: mean(pick(rs, "p50_latency_ms")),
      avg_p95_ms: mean(p95),
      max_p95_ms: p95.length ? Math.max(...p95) : null,
      avg_replicas: mean(rep),
      min_replicas: rep.length ? Math.min(...rep) : null,
      max_replicas: rep.length ? Math.max(...rep) : null,
      avg_wss_ema_mb: mean(pick(rs, "wss_ema_mb")),
    };
  });
}

function toCSV(objs, cols) {
  const cell = (v) => {
    if (v == null) return "";
    if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...objs.map((o) => cols.map((c) => cell(o[c])).join(","))].join("\n") + "\n";
}

// ------------------------------------------------------------- figures ----

function frame(title, inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${FONT}">` +
    `<rect width="${W}" height="${H}" fill="#ffffff"/>` +
    `<text x="${W / 2}" y="22" text-anchor="middle" font-size="15" font-weight="bold" fill="#000">${esc(title)}</text>` +
    inner + `</svg>`;
}

function legend(items, y) {
  // centred row: line sample + label
  const widths = items.map((it) => 34 + it.name.length * 6.6 + 16);
  let x = (W - widths.reduce((a, b) => a + b, 0)) / 2;
  return items.map((it, i) => {
    const g = `<line x1="${x}" y1="${y}" x2="${x + 26}" y2="${y}" stroke="${it.color}" stroke-width="${it.bar ? 9 : 2.5}"${it.dash ? ` stroke-dasharray="${it.dash}"` : ""}/>` +
      `<text x="${x + 32}" y="${y + 4}" font-size="12" fill="#000">${esc(it.name)}</text>`;
    x += widths[i];
    return g;
  }).join("");
}

/**
 * Line chart with optional right axis and mode-segment bands.
 * series: [{ name, values: [[x, y|null]], step?, right? }]
 */
function lineChart({ title, xLabel, yLabel, yLabelRight, series, segments = [], yMin, yMax }) {
  const m = { l: 64, r: yLabelRight ? 64 : 20, t: 58, b: 50 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const xs = series.flatMap((s) => s.values.map((v) => v[0]));
  const xMax = Math.max(1, ...xs);
  const xt = niceTicks(0, xMax, 6).filter((v) => v <= xMax);
  const sx = (x) => m.l + (x / xMax) * pw;

  const axis = (ss, lo, hi) => {
    const ys = ss.flatMap((s) => s.values.map((v) => v[1]).filter((v) => v != null));
    const t = niceTicks(lo ?? Math.min(0, ...ys), hi ?? Math.max(1, ...ys), 5);
    return { t, s: (y) => m.t + ph - ((y - t[0]) / (t[t.length - 1] - t[0])) * ph };
  };
  const left = axis(series.filter((s) => !s.right), yMin, yMax);
  const right = yLabelRight ? axis(series.filter((s) => s.right), 0) : null;

  let g = "";
  // mode bands (combined runs)
  segments.forEach((sg, i) => {
    const x0 = sx(sg.x0), x1 = sx(Math.max(sg.x1, sg.x0));
    if (i % 2 === 1) g += `<rect x="${x0}" y="${m.t}" width="${x1 - x0}" height="${ph}" fill="#f0f0f0"/>`;
    if (i > 0) g += `<line x1="${x0}" y1="${m.t}" x2="${x0}" y2="${m.t + ph}" stroke="#777" stroke-dasharray="3 3"/>`;
    g += `<text x="${(x0 + x1) / 2}" y="${m.t + 13}" text-anchor="middle" font-size="11" fill="#333">${esc(modeLabel(sg.mode))}</text>`;
  });
  // grid + ticks
  left.t.forEach((v) => {
    const y = left.s(v);
    g += `<line x1="${m.l}" y1="${y}" x2="${m.l + pw}" y2="${y}" stroke="#e3e3e3"/>`;
    g += `<text x="${m.l - 7}" y="${y + 4}" text-anchor="end" font-size="11" fill="#000">${fmt(v)}</text>`;
  });
  if (right) right.t.forEach((v) => {
    g += `<text x="${m.l + pw + 7}" y="${right.s(v) + 4}" font-size="11" fill="#000">${fmt(v)}</text>`;
  });
  xt.forEach((v) => {
    const x = sx(v);
    g += `<line x1="${x}" y1="${m.t + ph}" x2="${x}" y2="${m.t + ph + 5}" stroke="#000"/>`;
    g += `<text x="${x}" y="${m.t + ph + 18}" text-anchor="middle" font-size="11" fill="#000">${fmt(v)}</text>`;
  });
  // series
  series.forEach((s, i) => {
    const ys = s.right ? right.s : left.s;
    let d = "", pen = false;
    s.values.forEach(([x, y]) => {
      if (y == null) { pen = false; return; }
      const X = sx(x).toFixed(1), Y = ys(y).toFixed(1);
      if (!pen) d += `M${X},${Y}`;
      else d += s.step ? `H${X}V${Y}` : `L${X},${Y}`;
      pen = true;
    });
    if (d) g += `<path d="${d}" fill="none" stroke="${s.color ?? PALETTE[i]}" stroke-width="2"${(s.dash ?? DASHES[i]) ? ` stroke-dasharray="${s.dash ?? DASHES[i]}"` : ""} stroke-linejoin="round"/>`;
  });
  // axes box + labels
  g += `<rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="none" stroke="#000"/>`;
  g += `<text x="${m.l + pw / 2}" y="${H - 10}" text-anchor="middle" font-size="12.5" fill="#000">${esc(xLabel)}</text>`;
  g += `<text transform="translate(16 ${m.t + ph / 2}) rotate(-90)" text-anchor="middle" font-size="12.5" fill="#000">${esc(yLabel)}</text>`;
  if (yLabelRight) g += `<text transform="translate(${W - 14} ${m.t + ph / 2}) rotate(90)" text-anchor="middle" font-size="12.5" fill="#000">${esc(yLabelRight)}</text>`;
  g += legend(series.map((s, i) => ({ name: s.name, color: s.color ?? PALETTE[i], dash: s.dash ?? DASHES[i] })), 40);
  return frame(title, g);
}

/** Three side-by-side bar panels comparing baselines. */
function comparisonChart(summary) {
  const panels = [
    { key: "avg_p95_ms", title: "Avg P95 latency (ms)" },
    { key: "avg_replicas", title: "Avg worker replicas" },
    { key: "avg_tier2_pct", title: "Avg Tier-2 share (%)" },
  ];
  const m = { t: 62, b: 40 }, gap = 34, pw = (W - 40 - gap * 2) / 3, ph = H - m.t - m.b;
  let g = "";
  panels.forEach((p, pi) => {
    const x0 = 30 + pi * (pw + gap) + 10;
    const vals = summary.map((s) => s[p.key] ?? 0);
    const t = niceTicks(0, Math.max(1, ...vals) * 1.15, 4); // headroom for value labels
    const sy = (v) => m.t + ph - (v / t[t.length - 1]) * ph;
    g += `<text x="${x0 + pw / 2}" y="${m.t - 10}" text-anchor="middle" font-size="12" font-weight="bold" fill="#000">${esc(p.title)}</text>`;
    t.forEach((v) => {
      g += `<line x1="${x0}" y1="${sy(v)}" x2="${x0 + pw}" y2="${sy(v)}" stroke="#e3e3e3"/>`;
      g += `<text x="${x0 - 5}" y="${sy(v) + 4}" text-anchor="end" font-size="10" fill="#000">${fmt(v)}</text>`;
    });
    const bw = pw / summary.length;
    summary.forEach((s, i) => {
      const v = s[p.key];
      const bx = x0 + i * bw + bw * 0.15;
      if (v != null) {
        g += `<rect x="${bx}" y="${sy(v)}" width="${bw * 0.7}" height="${m.t + ph - sy(v)}" fill="${PALETTE[i]}" stroke="#000" stroke-width="0.6"/>`;
        g += `<text x="${bx + bw * 0.35}" y="${sy(v) - 4}" text-anchor="middle" font-size="10" fill="#000">${fmt(v)}</text>`;
      }
      g += `<text x="${bx + bw * 0.35}" y="${m.t + ph + 15}" text-anchor="middle" font-size="10" fill="#000">${esc(modeLabel(s.mode).split(":")[0])}</text>`;
    });
    g += `<line x1="${x0}" y1="${m.t + ph}" x2="${x0 + pw}" y2="${m.t + ph}" stroke="#000"/>`;
    g += `<line x1="${x0}" y1="${m.t}" x2="${x0}" y2="${m.t + ph}" stroke="#000"/>`;
  });
  g += legend(summary.map((s, i) => ({ name: modeLabel(s.mode), color: PALETTE[i], bar: true })), H - 8);
  return frame("Baseline comparison", g);
}

export function buildFigures(rows) {
  const segments = modeSegments(rows);
  const bands = segments.length > 1 ? segments : [];
  const t = (k) => rows.map((r) => [r.time_s, r[k]]);
  const xLabel = "Time since start of run (s)";

  const pods = [...new Set(rows.flatMap((r) => Object.keys(r.pod_memory_mi)))].slice(0, 6);
  const figs = [
    { name: "fig1_tier_split", caption: "Share of requests routed to Tier-1 (Redis) and Tier-2 (worker pool) over time.",
      svg: lineChart({ title: "Request split: Tier-1 (Redis) vs Tier-2 (workers)", xLabel, yLabel: "Requests (%)", yMin: 0, yMax: 100, segments: bands,
        series: [{ name: "Tier-1 (Redis)", values: t("tier1_pct") }, { name: "Tier-2 (workers)", values: t("tier2_pct") }] }) },
    { name: "fig2_latency", caption: "Proxy-measured P50 and P95 request latency over time.",
      svg: lineChart({ title: "Request latency", xLabel, yLabel: "Latency (ms)", segments: bands,
        series: [{ name: "P50", values: t("p50_latency_ms") }, { name: "P95", values: t("p95_latency_ms") }] }) },
    { name: "fig3_pool_size", caption: "Tier-2 worker replica count set by the Adaptive Pool Scaler, against the working-set size EMA.",
      svg: lineChart({ title: "Adaptive pool size vs working-set size", xLabel, yLabel: "Worker replicas", yLabelRight: "WSS EMA (MB)", segments: bands,
        series: [{ name: "Worker replicas", values: t("aps_replicas"), step: true }, { name: "WSS EMA (MB)", values: t("aps_wss_mb"), right: true }] }) },
  ];
  if (pods.length) figs.push({ name: "fig4_pod_memory", caption: "Resident memory per pod group (kubectl top).",
    svg: lineChart({ title: "Pod memory usage", xLabel, yLabel: "Memory (MiB)", segments: bands,
      series: pods.map((p) => ({ name: p, values: rows.map((r) => [r.time_s, r.pod_memory_mi[p] ?? null]) })) }) });
  const summary = summarize(rows);
  if (summary.length > 1) figs.push({ name: "fig5_baseline_comparison", caption: "Average P95 latency, worker replicas and Tier-2 share per baseline.",
    svg: comparisonChart(summary) });
  return figs;
}

function svgToPng(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = W * PNG_SCALE; c.height = H * PNG_SCALE;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? b.arrayBuffer().then((a) => resolve(new Uint8Array(a))) : reject(new Error("PNG render failed"))), "image/png");
    };
    img.onerror = () => reject(new Error("SVG load failed"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

// ----------------------------------------------------------------- zip ----
// Minimal ZIP writer (stored, no compression): enough for a handful of files.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
const crc32 = (d) => { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [], centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    locals.push(new Uint8Array(lh.buffer), name, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    centrals.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...locals, ...centrals, new Uint8Array(end.buffer)], { type: "application/zip" });
}

// -------------------------------------------------------------- bundle ----

const ROW_COLS = ["time_s", "timestamp", "mode", "tier1_pct", "tier2_pct", "tier1_count", "tier2_count",
  "p50_latency_ms", "p95_latency_ms", "wss_ema_mb", "aps_replicas", "aps_wss_mb"];
const SUM_COLS = ["mode", "snapshots", "avg_tier1_pct", "avg_tier2_pct", "avg_p50_ms", "avg_p95_ms", "max_p95_ms",
  "avg_replicas", "min_replicas", "max_replicas", "avg_wss_ema_mb"];

export async function buildPaperBundle({ history, mode, runLabel, reportMarkdown }) {
  const rows = toRows(history);
  const figs = buildFigures(rows);
  const summary = summarize(rows);
  const pods = [...new Set(rows.flatMap((r) => Object.keys(r.pod_memory_mi)))];
  const flat = rows.map((r) => ({ ...r, ...Object.fromEntries(pods.map((p) => [`mem_mi_${p}`, r.pod_memory_mi[p]])) }));

  const files = [];
  for (const f of figs) {
    files.push({ name: `figures/${f.name}.png`, data: await svgToPng(f.svg) });
    files.push({ name: `figures/${f.name}.svg`, data: f.svg });
  }
  files.push({ name: "data/results_timeseries.csv", data: toCSV(flat, [...ROW_COLS, ...pods.map((p) => `mem_mi_${p}`)]) });
  files.push({ name: "data/summary_by_mode.csv", data: toCSV(summary, SUM_COLS) });
  files.push({ name: "data/raw_metrics.ndjson", data: history.map((h) => JSON.stringify(h)).join("\n") + "\n" });
  if (reportMarkdown) files.push({ name: "report.md", data: reportMarkdown });
  files.push({ name: "README.txt", data: [
    `DynoCache results bundle`,
    `Run: ${runLabel || mode}`,
    `Generated: ${new Date().toISOString()}`,
    `Snapshots: ${history.length} (one every ~2 s)`,
    ``,
    `figures/  Paper-ready charts. PNG = 2100x1080 px (7 in wide at 300 DPI),`,
    `          SVG = vector (best for LaTeX/Word; convert to PDF if needed).`,
    ...figs.map((f) => `  ${f.name}: ${f.caption}`),
    ``,
    `data/results_timeseries.csv  every snapshot as a table (open in Excel)`,
    `data/summary_by_mode.csv     averages per baseline, ready for a results table`,
    `data/raw_metrics.ndjson      untouched raw stream`,
    `report.md                    methodology + summary statistics`,
    ``,
  ].join("\r\n") });
  return makeZip(files);
}

export async function downloadPaperBundle(opts) {
  const blob = await buildPaperBundle(opts);
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `dynocache-results-${opts.mode}-${ts}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
