import { useState } from "react";
import { downloadPaperBundle } from "../paperExport";
import ChartsGallery from "./ChartsGallery";

const RESEARCH_OBJECTIVE = `## Research Objective

DynoCache investigates the hypothesis that an **Adaptive Multi-Tier Object Router** can simultaneously:
1. Reduce idle-replica cost by 30–50% compared to a static serverless pool (Baseline 2)
2. Maintain sub-100ms P95 latency under Zipfian traffic (matching Azure Functions invocation patterns)
3. Prevent Redis OOM by offloading large objects (>1 MB) and cold-path data to the Tier-2 ephemeral pool

The system routes PUT/GET requests by object size and access hotness, dynamically resizing the Tier-2 worker pool via the Adaptive Pool Scaler (APS) controller that reacts to the working-set size EMA in real time.`;

const METHODOLOGY = `## Methodology

### System Architecture
- **Tier-1 (Redis)**: Handles small objects (<1 MB) and hot objects (≥100 rpm per object). Capped at 256 MB.
- **Tier-2 (Worker Pool)**: Ephemeral FastAPI pods acting as λ-function workers. Scaled by the APS controller.
- **Proxy**: Bifurcates every request. Tracks per-object access timestamps for hotness promotion.
- **APS Controller**: Polls proxy /internal/wss every 5 s. Computes N(t) = ceil(WSS_EMA × 1.33 / 64 MB) + 1.
- **Workload Generator**: Zipfian-distributed (α=1.2) GET/PUT traffic, 15% large-object fraction.

### Evaluation Baselines
| Baseline | Mode | Pool Configuration |
|---|---|---|
| B1 — Redis Only | tier1_only | All traffic → Redis (256 MB cap) |
| B2 — Static Pool | tier2_static | All traffic → fixed-size worker pool |
| B3 — DynoCache | dynocache | APS-driven routing + dynamic sizing |

### Metrics Collected
- **tier1_pct / tier2_pct**: Fraction of requests routed to each tier
- **wss_ema_bytes**: Exponential moving average of working-set bytes in Tier-2
- **p50_latency_ms / p95_latency_ms**: Proxy-measured end-to-end latency
- **replicas**: Actual Kubernetes Deployment replica count at each timestep
- **pod_memory_raw**: Real RSS from kubectl top pods`;

function formatTimestamp(ts) {
  return new Date(ts * 1000).toISOString();
}

const computeStatsForSubset = (historySubset) => {
  const proxies = historySubset.map((h) => h.proxy).filter(Boolean);
  const avg = (arr, key) => {
    const vals = arr.map((x) => x[key]).filter((v) => v != null);
    return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2) : "N/A";
  };
  const max = (arr, key) => {
    const vals = arr.map((x) => x[key]).filter((v) => v != null);
    return vals.length ? Math.max(...vals).toFixed(2) : "N/A";
  };
  const apss = historySubset.map((h) => h.aps_history).filter((h) => h?.replicas != null);
  const replicaVals = apss.map((h) => h.replicas);

  return {
    snapshots: historySubset.length,
    tier1Avg: avg(proxies, "tier1_pct"),
    tier2Avg: avg(proxies, "tier2_pct"),
    p50Avg: avg(proxies, "p50_latency_ms"),
    p95Avg: avg(proxies, "p95_latency_ms"),
    p95Max: max(proxies, "p95_latency_ms"),
    wssEmaAvg: avg(proxies, "wss_ema_bytes"),
    replicaMin: replicaVals.length ? Math.min(...replicaVals) : "N/A",
    replicaMax: replicaVals.length ? Math.max(...replicaVals) : "N/A",
    replicaAvg: replicaVals.length ? (replicaVals.reduce((a, b) => a + b, 0) / replicaVals.length).toFixed(2) : "N/A"
  };
};

const buildStatsTable = (stats) => {
  const lines = [];
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(`| Snapshots Captured | ${stats.snapshots} |`);
  lines.push(`| Avg Tier-1 % | ${stats.tier1Avg}% |`);
  lines.push(`| Avg Tier-2 % | ${stats.tier2Avg}% |`);
  lines.push(`| Avg P50 Latency | ${stats.p50Avg} ms |`);
  lines.push(`| Avg P95 Latency | ${stats.p95Avg} ms |`);
  lines.push(`| Max P95 Latency | ${stats.p95Max} ms |`);
  lines.push(`| Avg WSS EMA | ${stats.wssEmaAvg} bytes |`);
  if (stats.replicaMin !== "N/A") {
    lines.push(`| Min Replicas | ${stats.replicaMin} |`);
    lines.push(`| Max Replicas | ${stats.replicaMax} |`);
    lines.push(`| Avg Replicas | ${stats.replicaAvg} |`);
  }
  return lines;
};

export function buildReport(history, mode, runLabel) {
  const lines = [
    "# DynoCache Experiment Report",
    `**Generated**: ${new Date().toISOString()}`,
    `**Run Label**: ${runLabel || "Unnamed Run"}`,
    `**Mode**: ${mode}`,
    `**Total Snapshots**: ${history.length}`,
    "",
    "---",
    "",
    RESEARCH_OBJECTIVE,
    "",
    "---",
    "",
    METHODOLOGY,
    "",
    "---",
    "",
    "## Summary Statistics",
    "",
  ];

  if (history.length > 0) {
    if (mode === "run_all_combined") {
      const modesFound = [...new Set(history.map(h => h.proxy?.mode).filter(Boolean))];
      lines.push("This run contains combined data across multiple modes. Statistics are broken down per mode below:");
      lines.push("");
      for (const m of modesFound) {
        lines.push(`### Mode: ${m}`);
        const subset = history.filter(h => h.proxy?.mode === m);
        const stats = computeStatsForSubset(subset);
        lines.push(...buildStatsTable(stats));
        lines.push("");
      }
    } else {
      const stats = computeStatsForSubset(history);
      lines.push(...buildStatsTable(stats));
      lines.push("");
    }

    lines.push("---");
    lines.push("");
    lines.push("## LLM Verification Prompt");
    lines.push("");
    lines.push("Use the following prompt to verify the experiment results with an LLM:");
    lines.push("");
    lines.push("\`\`\`");
    lines.push("You are a research evaluator for a distributed caching systems paper.");
    lines.push("Below is a DynoCache experiment result. Please:");
    lines.push("1. Confirm whether the tier-split percentages are consistent with the selected mode(s).");
    lines.push("2. Evaluate whether the P95 latency meets the <100ms target.");
    lines.push("3. Assess whether the APS replica scaling behavior is rational given the WSS EMA values.");
    lines.push("4. Identify any anomalies or data quality issues.");
    lines.push("5. Suggest whether this run is suitable for inclusion in the paper's evaluation section.");
    lines.push("");
    lines.push(`Run Mode: ${mode}`);
    lines.push(`Total snapshots: ${history.length} (at 2s intervals)`);
    lines.push("\`\`\`");
    lines.push("");
    lines.push("---");
    lines.push("");
    lines.push("## Raw Metrics (NDJSON)");
    lines.push("");
    lines.push("Each line is one 2-second SSE snapshot from \`/metrics/stream\`.");
    lines.push("");
    lines.push("\`\`\`json");
    lines.push(...history.map((h) => JSON.stringify({
      ts: formatTimestamp(h.ts),
      mode: h.proxy?.mode ?? mode,
      tier1_pct: h.proxy?.tier1_pct,
      tier2_pct: h.proxy?.tier2_pct,
      tier1_count: h.proxy?.tier1_count,
      tier2_count: h.proxy?.tier2_count,
      wss_ema_bytes: h.proxy?.wss_ema_bytes,
      p50_latency_ms: h.proxy?.p50_latency_ms,
      p95_latency_ms: h.proxy?.p95_latency_ms,
      aps_replicas: h.aps_history?.replicas,
      aps_wss_bytes: h.aps_history?.wss_bytes,
      pod_memory_raw: h.pod_memory_raw,
    })));
    lines.push("\`\`\`");

  } else {
    lines.push("> **No metrics captured yet.** Start a workload run before downloading.");
  }

  return lines.join("\n");
}


/** Collapsible wrapper around ChartsGallery so users can hide it if they only want the data files. */
function ChartsSectionToggle({ history, mode, runLabel }) {
  const [open, setOpen] = useState(true);
  const hasData = history?.length > 0;
  return (
    <div style={{ marginBottom: 16 }}>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          background: "rgba(56,189,248,0.06)",
          border: "1px solid rgba(56,189,248,0.15)",
          borderRadius: 10,
          padding: "10px 16px",
          color: "#38bdf8",
          fontFamily: "inherit",
          fontSize: 13,
          fontWeight: 600,
          cursor: "pointer",
          textAlign: "left",
          transition: "background 0.15s",
        }}
      >
        <span style={{ fontSize: 16 }}>📐</span>
        Charts &amp; Graphs
        {hasData && (
          <span style={{
            marginLeft: "auto",
            fontSize: 11,
            color: "#94a3b8",
            fontWeight: 400,
          }}>
            PNG · SVG · Copy SVG
          </span>
        )}
        <span style={{ marginLeft: hasData ? 8 : "auto", fontSize: 12 }}>
          {open ? "▲" : "▼"}
        </span>
      </button>
      {open && (
        <div style={{ marginTop: 12 }}>
          <ChartsGallery history={history} mode={mode} runLabel={runLabel} />
        </div>
      )}
    </div>
  );
}

function ReportCard({ report, isCurrent }) {
  const { history, mode, runLabel: defaultLabel } = report;
  const [runLabel, setRunLabel] = useState(defaultLabel || "");
  const [downloaded, setDownloaded] = useState(false);
  const [bundling, setBundling] = useState(false);

  const handleDownloadBundle = async () => {
    setBundling(true);
    try {
      await downloadPaperBundle({ history, mode, runLabel, reportMarkdown: buildReport(history, mode, runLabel) });
    } finally {
      setBundling(false);
    }
  };

  const handleDownload = (format) => {
    const content = buildReport(history, mode, runLabel);
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.href = url;
    a.download = `dynocache-report-${mode}-${ts}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setDownloaded(true);
    setTimeout(() => setDownloaded(false), 3000);
  };

  const handleDownloadNDJSON = () => {
    const lines = history.map((h) =>
      JSON.stringify({
        ts: formatTimestamp(h.ts),
        mode: h.proxy?.mode ?? mode,
        tier1_pct: h.proxy?.tier1_pct,
        tier2_pct: h.proxy?.tier2_pct,
        tier1_count: h.proxy?.tier1_count,
        tier2_count: h.proxy?.tier2_count,
        wss_ema_bytes: h.proxy?.wss_ema_bytes,
        p50_latency_ms: h.proxy?.p50_latency_ms,
        p95_latency_ms: h.proxy?.p95_latency_ms,
        aps_replicas: h.aps_history?.replicas,
        aps_wss_bytes: h.aps_history?.wss_bytes,
        pod_memory_raw: h.pod_memory_raw,
      })
    );
    const blob = new Blob([lines.join("\n")], { type: "application/x-ndjson" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.href = url;
    a.download = `dynocache-metrics-${mode}-${ts}.ndjson`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const stats = (() => {
    if (!history.length) return null;
    return computeStatsForSubset(history);
  })();

  return (
    <div style={{ marginBottom: "32px", padding: "24px", background: "var(--bg-surface)", borderRadius: "var(--radius-card)", border: isCurrent ? "1px dashed var(--accent-blue)" : "1px solid var(--border)" }}>
      <h3 style={{ marginTop: 0, marginBottom: "16px", color: isCurrent ? "var(--accent-blue)" : "var(--text-primary)", display: 'flex', alignItems: 'center', gap: '8px' }}>
        {isCurrent ? "🟢 Current Active Session" : `💾 Saved Report: ${mode === "run_all_combined" ? "Combined Run All" : mode}`}
        {!isCurrent && <span style={{ fontSize: '11px', background: 'rgba(255,255,255,0.1)', padding: '2px 8px', borderRadius: '4px', fontWeight: 'normal', color: 'var(--text-muted)' }}>{history.length} snapshots</span>}
      </h3>
      
      {/* Run Label */}
      <div className="export-section" style={{ marginBottom: "16px" }}>
        <label className="export-label">Run Label (optional)</label>
        <input
          className="export-input"
          type="text"
          placeholder={`e.g. "Baseline 1 — Redis Only"`}
          value={runLabel}
          onChange={(e) => setRunLabel(e.target.value)}
        />
      </div>

      {/* Current stats preview */}
      {stats ? (
        <div className="export-stats-grid" style={{ marginBottom: "16px" }}>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#38bdf8" }}>{stats.snapshots}</div>
            <div className="export-stat-label">Snapshots captured</div>
          </div>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#34d399" }}>{stats.snapshots * 2}s</div>
            <div className="export-stat-label">Run duration</div>
          </div>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#38bdf8" }}>{stats.tier1Avg}%</div>
            <div className="export-stat-label">Avg Tier-1</div>
          </div>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#f472b6" }}>{stats.tier2Avg}%</div>
            <div className="export-stat-label">Avg Tier-2</div>
          </div>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#fbbf24" }}>{stats.p95Avg} ms</div>
            <div className="export-stat-label">Avg P95 latency</div>
          </div>
          <div className="export-stat-card">
            <div className="export-stat-value" style={{ color: "#a78bfa" }}>{stats.replicaMin}–{stats.replicaMax}</div>
            <div className="export-stat-label">Replica range</div>
          </div>
        </div>
      ) : (
        <div className="export-empty-banner" style={{ marginBottom: "16px" }}>
          <span>⚠️</span>
          <div>
            <strong>No metrics captured yet.</strong>
            <p>Wait for data to stream in.</p>
          </div>
        </div>
      )}

      {/* ── Charts Gallery ── */}
      <ChartsSectionToggle history={history} mode={mode} runLabel={runLabel} />

      {/* Download buttons */}
      <div className="export-actions" style={{ marginBottom: "16px" }}>
        <div className="export-action-card">
          <div className="export-action-icon">📦</div>
          <div className="export-action-info">
            <div className="export-action-title">Paper Bundle (.zip): graphs + results</div>
            <div className="export-action-desc">
              Paper-ready figures (300 DPI PNG + vector SVG), CSV tables, raw metrics and the report, in one file.
            </div>
          </div>
          <button
            className="btn btn-primary export-dl-btn"
            onClick={handleDownloadBundle}
            disabled={!history.length || bundling}
          >
            {bundling ? "⏳ Building…" : "⬇ Download .zip"}
          </button>
        </div>
        <div className="export-action-card">
          <div className="export-action-icon">📝</div>
          <div className="export-action-info">
            <div className="export-action-title">Full Report (Markdown)</div>
            <div className="export-action-desc">
              Research objective + methodology + raw metrics + LLM verification prompt.
            </div>
          </div>
          <button
            className={`btn btn-primary export-dl-btn ${downloaded ? "downloaded" : ""}`}
            onClick={() => handleDownload("md")}
            disabled={!history.length}
          >
            {downloaded ? "✓ Downloaded!" : "⬇ Download .md"}
          </button>
        </div>
        <div className="export-action-card">
          <div className="export-action-icon">🗂️</div>
          <div className="export-action-info">
            <div className="export-action-title">Raw Metrics (NDJSON)</div>
            <div className="export-action-desc">
              One JSON object per 2-second SSE snapshot.
            </div>
          </div>
          <button
            className="btn btn-accent export-dl-btn"
            onClick={handleDownloadNDJSON}
            disabled={!history.length}
          >
            ⬇ Download .ndjson
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ExportPage({ history, mode, savedReports }) {
  return (
    <div className="export-page">
      <div className="export-header">
        <h2 className="export-title">
          <span>📄</span> Export Experiment Reports
        </h2>
        <p className="export-subtitle">
          Download self-contained Markdown reports for your experiment runs. 
          Use the <b>Run All Baselines</b> button on the Dashboard to auto-generate multiple reports.
        </p>
      </div>

      {[...savedReports].reverse().map((r) => (
         <ReportCard key={r.id} report={r} isCurrent={false} />
      ))}

      {history.length > 0 && (
         <ReportCard report={{ id: 'current', mode, history, runLabel: 'Current Session' }} isCurrent={true} />
      )}
      
      {(!savedReports || savedReports.length === 0) && history.length === 0 && (
        <div className="export-empty-banner">
          <span>⚠️</span>
          <div>
            <strong>No metrics captured yet.</strong>
            <p>Start an experiment and run a workload first.</p>
          </div>
        </div>
      )}
    </div>
  );
}
