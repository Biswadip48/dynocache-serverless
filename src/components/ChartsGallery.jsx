import { useState, useEffect } from "react";
import { toRows, buildFigures } from "../paperExport";

// ── small helpers ──────────────────────────────────────────────────────────

function svgToPngBlob(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = 3;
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
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── FigureCard ─────────────────────────────────────────────────────────────

function FigureCard({ fig, runLabel }) {
  const [busyPng, setBusyPng] = useState(false);
  const [copiedSvg, setCopiedSvg] = useState(false);
  const [busySvg, setBusySvg] = useState(false);

  const svgDataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(fig.svg);

  const handlePng = async () => {
    setBusyPng(true);
    try {
      const blob = await svgToPngBlob(fig.svg);
      triggerDownload(blob, `${fig.name}.png`);
    } catch (e) {
      console.error("PNG export error:", e);
    } finally {
      setBusyPng(false);
    }
  };

  const handleSvg = () => {
    setBusySvg(true);
    try {
      triggerDownload(
        new Blob([fig.svg], { type: "image/svg+xml" }),
        `${fig.name}.svg`
      );
    } finally {
      setBusySvg(false);
    }
  };

  const handleCopySvg = async () => {
    try {
      await navigator.clipboard.writeText(fig.svg);
      setCopiedSvg(true);
      setTimeout(() => setCopiedSvg(false), 2000);
    } catch (_) {}
  };

  return (
    <div className="fig-card">
      {/* Preview */}
      <div className="fig-preview">
        <img src={svgDataUrl} alt={fig.name} className="fig-img" />
      </div>

      {/* Info + buttons */}
      <div className="fig-footer">
        <div className="fig-meta">
          <span className="fig-name">{fig.name}</span>
          {runLabel && <span className="fig-run-label">{runLabel}</span>}
          <p className="fig-caption">{fig.caption}</p>
        </div>
        <div className="fig-btns">
          <button
            className="btn btn-primary fig-dl-btn"
            onClick={handlePng}
            disabled={busyPng}
            title="Download 300 DPI PNG (2100×1080 px)"
          >
            {busyPng ? "⏳" : "📷"} PNG
          </button>
          <button
            className="btn btn-accent fig-dl-btn"
            onClick={handleSvg}
            disabled={busySvg}
            title="Download vector SVG (best for LaTeX / Word)"
          >
            {busySvg ? "⏳" : "📊"} SVG
          </button>
          <button
            className="btn fig-dl-btn"
            style={{
              background: copiedSvg
                ? "rgba(52,211,153,0.15)"
                : "rgba(255,255,255,0.05)",
              border: "1px solid rgba(255,255,255,0.1)",
              color: copiedSvg ? "#34d399" : "#94a3b8",
            }}
            onClick={handleCopySvg}
            title="Copy SVG markup to clipboard"
          >
            {copiedSvg ? "✓ Copied" : "📋 Copy SVG"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── ChartsGallery ──────────────────────────────────────────────────────────

/**
 * Renders a grid of publication-ready figure cards for a given history slice.
 * Props:
 *   history   — array of SSE snapshots
 *   mode      — e.g. "tier1_only" | "run_all_combined"
 *   runLabel  — human-readable label (shown on each card)
 */
export default function ChartsGallery({ history, mode, runLabel }) {
  const [figs, setFigs] = useState([]);
  const [busyAll, setBusyAll] = useState(false);

  useEffect(() => {
    if (!history?.length) { setFigs([]); return; }
    try {
      const rows = toRows(history);
      setFigs(buildFigures(rows));
    } catch (e) {
      console.error("Figure build error:", e);
      setFigs([]);
    }
  }, [history]);

  const handleDownloadAll = async () => {
    setBusyAll(true);
    for (const fig of figs) {
      try {
        // download SVG
        triggerDownload(
          new Blob([fig.svg], { type: "image/svg+xml" }),
          `${fig.name}.svg`
        );
        // slight stagger so browser doesn't block multiple simultaneous downloads
        await new Promise((r) => setTimeout(r, 300));
        // download PNG
        const blob = await svgToPngBlob(fig.svg);
        triggerDownload(blob, `${fig.name}.png`);
        await new Promise((r) => setTimeout(r, 300));
      } catch (e) {
        console.error(`Failed to export ${fig.name}:`, e);
      }
    }
    setBusyAll(false);
  };

  if (!history?.length) {
    return (
      <div className="export-empty-banner" style={{ marginTop: 0 }}>
        <span>📊</span>
        <div>
          <strong>No data yet</strong>
          <p>Run a workload first — charts will appear here automatically.</p>
        </div>
      </div>
    );
  }

  if (!figs.length) {
    return (
      <div style={{ color: "#94a3b8", padding: "20px 0", textAlign: "center", fontSize: 13 }}>
        Building charts…
      </div>
    );
  }

  return (
    <div className="charts-gallery">
      {/* Gallery header */}
      <div className="gallery-header">
        <div>
          <div className="gallery-title">
            📐 {figs.length} Publication-Ready Figure{figs.length !== 1 ? "s" : ""}
          </div>
          <div className="gallery-subtitle">
            300 DPI PNG · Vector SVG · White background · Print-safe colours
          </div>
        </div>
        <button
          className="btn btn-primary"
          onClick={handleDownloadAll}
          disabled={busyAll}
          style={{ whiteSpace: "nowrap", minWidth: 180 }}
        >
          {busyAll ? "⏳ Exporting…" : `⬇ Download All (${figs.length * 2} files)`}
        </button>
      </div>

      {/* Figure grid */}
      <div className="fig-grid">
        {figs.map((fig) => (
          <FigureCard key={fig.name} fig={fig} runLabel={runLabel} />
        ))}
      </div>

      <div className="gallery-note">
        ℹ️ PNGs are 2100 × 1080 px (7 in wide at 300 DPI). SVGs are vector and render at any
        size — ideal for LaTeX / Overleaf. Use the <b>Paper Bundle (.zip)</b> above for a
        single-file download including CSV data.
      </div>
    </div>
  );
}
