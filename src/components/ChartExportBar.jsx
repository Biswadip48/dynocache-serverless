import { useState } from "react";
import { toRows, buildFigures } from "../paperExport";

// Maps chart component names to the figure key produced by buildFigures()
export const CHART_FIG_MAP = {
  tier_split:  "fig1_tier_split",
  latency:     "fig2_latency",
  pool_size:   "fig3_pool_size",
  pod_memory:  "fig4_pod_memory",
};

// ── helpers ────────────────────────────────────────────────────────────────

function svgToPngBlob(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = 3;                          // 300 DPI equivalent (7 in wide)
      const W = 700, H = 360;
      const c = document.createElement("canvas");
      c.width = W * scale; c.height = H * scale;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("PNG render failed"))),
        "image/png"
      );
    };
    img.onerror = () => reject(new Error("SVG load failed"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getSvgForChart(history, figKey) {
  if (!history?.length) return null;
  const rows = toRows(history);
  const figs = buildFigures(rows);
  return figs.find((f) => f.name === figKey) ?? null;
}

// ── component ──────────────────────────────────────────────────────────────

/**
 * Drop-in export bar for chart cards.
 *
 * Props:
 *   history   — the full history array from App state
 *   figKey    — one of CHART_FIG_MAP values, e.g. "fig1_tier_split"
 *   label     — short label for filenames, e.g. "tier_split"
 */
export default function ChartExportBar({ history, figKey, label }) {
  const [busy, setBusy] = useState(null); // "png" | "svg" | null

  const hasData = history?.length > 0;

  const handleSvg = () => {
    if (!hasData || busy) return;
    setBusy("svg");
    try {
      const fig = getSvgForChart(history, figKey);
      if (!fig) { setBusy(null); return; }
      triggerDownload(new Blob([fig.svg], { type: "image/svg+xml" }), `dynocache_${label}.svg`);
    } finally {
      setBusy(null);
    }
  };

  const handlePng = async () => {
    if (!hasData || busy) return;
    setBusy("png");
    try {
      const fig = getSvgForChart(history, figKey);
      if (!fig) return;
      const blob = await svgToPngBlob(fig.svg);
      triggerDownload(blob, `dynocache_${label}.png`);
    } catch (e) {
      console.error("PNG export failed:", e);
    } finally {
      setBusy(null);
    }
  };

  const btnStyle = (active) => ({
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "3px 10px",
    borderRadius: 6,
    fontSize: 11,
    fontWeight: 600,
    fontFamily: "inherit",
    cursor: hasData && !busy ? "pointer" : "not-allowed",
    border: "1px solid rgba(255,255,255,0.1)",
    background: active
      ? "rgba(56,189,248,0.18)"
      : "rgba(255,255,255,0.05)",
    color: hasData && !busy ? "#94a3b8" : "#475569",
    transition: "all 0.15s ease",
  });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        marginLeft: "auto",
        paddingLeft: 12,
        flexShrink: 0,
      }}
      title={hasData ? "Export this chart" : "Run a workload first to export"}
    >
      <button
        style={btnStyle(busy === "svg")}
        onClick={handleSvg}
        disabled={!hasData || !!busy}
        aria-label="Download SVG"
      >
        {busy === "svg" ? "⏳" : "📊"} SVG
      </button>
      <button
        style={btnStyle(busy === "png")}
        onClick={handlePng}
        disabled={!hasData || !!busy}
        aria-label="Download PNG"
      >
        {busy === "png" ? "⏳" : "📷"} PNG
      </button>
    </div>
  );
}
