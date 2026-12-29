import { useState, useRef, useEffect } from "react";
import { startCluster, stopCluster, setMode, startWorkload, stopWorkload, streamMetrics, resetEnvironment, getClusterStatus } from "./api";
import TierSplitChart from "./components/TierSplitChart";
import MemoryChart from "./components/MemoryChart";
import PoolSizeChart from "./components/PoolSizeChart";
import ExportPage, { buildReport } from "./components/ExportPage";
import { downloadPaperBundle } from "./paperExport";
import "./App.css";

const MODES = [
  { value: "tier1_only",   label: "Baseline 1 — Redis Only",   icon: "🗄️",  desc: "All traffic → Redis Tier-1" },
  { value: "tier2_static", label: "Baseline 2 — Static Pool",  icon: "📦",  desc: "All traffic → fixed worker pool" },
  { value: "dynocache",    label: "DynoCache — Full System",   icon: "⚡",  desc: "Adaptive size + hotness routing" },
];

const TABS = [
  { id: "dashboard", label: "📊 Dashboard" },
  { id: "export",    label: "📄 Export Report" },
  { id: "settings",  label: "⚙️ Settings" },
];

const DEFAULT_SETTINGS = {
  singleDuration: 300,
  runAllDuration: 60,
  rps: 20,
  autoBundle: true
};

function StatusBadge({ status }) {
  const cfg = {
    stopped:  { color: "#f87171", bg: "rgba(248,113,113,0.12)", dot: "#f87171" },
    starting: { color: "#fbbf24", bg: "rgba(251,191,36,0.12)",  dot: "#fbbf24" },
    running:  { color: "#34d399", bg: "rgba(52,211,153,0.12)",  dot: "#34d399" },
  }[status] || {};
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 12px",
      borderRadius: 999, background: cfg.bg, color: cfg.color, fontSize: 13, fontWeight: 600 }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: cfg.dot,
        boxShadow: `0 0 6px ${cfg.dot}`, animation: status === "running" ? "pulse 2s infinite" : "none" }} />
      {status.toUpperCase()}
    </span>
  );
}

function MetricCard({ label, value, unit, color = "#38bdf8" }) {
  return (
    <div className="metric-card">
      <div className="metric-value" style={{ color }}>{value ?? "—"}<span className="metric-unit">{unit}</span></div>
      <div className="metric-label">{label}</div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState("dashboard");
  const [status, setStatus] = useState("stopped");
  const [mode, setModeState] = useState("dynocache");
  const [history, setHistory] = useState([]);
  const [savedReports, setSavedReports] = useState([]);
  const [log, setLog] = useState([]);
  const [workloadActive, setWorkloadActive] = useState(false);
  const stopRef = useRef(null);

  const [settings, setSettings] = useState(() => {
    const saved = localStorage.getItem("dynocache_settings");
    return saved ? JSON.parse(saved) : DEFAULT_SETTINGS;
  });

  // Stable ref so closures inside runPhase always read the latest history
  // without going stale (avoids the setHistory(h => { resolve(h) }) race).
  const historyRef = useRef([]);

  const saveSettings = (newSettings) => {
    setSettings(newSettings);
    localStorage.setItem("dynocache_settings", JSON.stringify(newSettings));
  };

  const addLog = (msg) => setLog((l) => [...l.slice(-49), `${new Date().toLocaleTimeString()} — ${msg}`]);

  // Saves a finished run and, unless turned off in Settings, downloads its paper bundle.
  const saveReport = async (report) => {
    setSavedReports((prev) => [...prev, report]);
    if (settings.autoBundle === false || !report.history.length) return;
    try {
      await downloadPaperBundle({ ...report, reportMarkdown: buildReport(report.history, report.mode, report.runLabel) });
      addLog("Paper bundle (graphs + results .zip) downloaded.");
    } catch (e) {
      addLog(`ERROR: Could not build paper bundle: ${e.message}`);
    }
  };

  useEffect(() => {
    getClusterStatus().then(data => {
      if (data.status === "running") {
        setStatus("running");
        addLog("Detected existing cluster. Re-attaching to metrics stream.");
        stopRef.current = streamMetrics((payload) => {
          historyRef.current = [...historyRef.current, payload].slice(-1000);
          setHistory((h) => [...h.slice(-1000), payload]);
        });
      }
    }).catch(() => {});
  }, []);

  const onStart = async () => {
    setStatus("starting");
    addLog("Starting kind cluster… (this may take 2–3 minutes)");
    setHistory([]);
    historyRef.current = [];
    setSavedReports([]);
    try {
      await startCluster();
      setStatus("running");
      await setMode(mode);
      addLog("Cluster is live. Starting metrics stream.");
      stopRef.current = streamMetrics((payload) => {
        historyRef.current = [...historyRef.current, payload].slice(-1000);
        setHistory((h) => [...h.slice(-1000), payload]);
      });
    } catch (e) {
      addLog(`ERROR: ${e.message}`);
      setStatus("stopped");
    }
  };

  const onStop = async () => {
    stopRef.current?.();
    addLog("Tearing down cluster…");
    try {
      // Stop any running workload job first so it doesn't block teardown
      try { await stopWorkload(); } catch (_) {}
      await stopCluster();
      setStatus("stopped");
      setWorkloadActive(false);
      addLog("Cluster stopped. Metrics history preserved for export.");
    } catch (e) {
      addLog(`ERROR: Failed to teardown cluster: ${e.message}`);
      setStatus("running"); // Revert back to running so user can try again
    }
  };

  const onModeChange = async (m) => {
    setModeState(m);
    if (status === "running") {
      await setMode(m);
      addLog(`Mode switched to: ${m}`);
    }
  };

  const runWorkload = async (runMode, duration_s, rps) => {
    setWorkloadActive(true);

    addLog(`Resetting environment (flushing Redis + proxy counters)...`);
    await resetEnvironment();

    addLog(`Setting mode to ${runMode}...`);
    await onModeChange(runMode);
    // Brief pause so the proxy mode change propagates before traffic starts
    await new Promise(resolve => setTimeout(resolve, 1500));

    addLog(`Clearing chart history for fresh baseline...`);
    historyRef.current = [];
    setHistory([]);

    addLog(`Starting workload for ${duration_s}s at ${rps} RPS...`);
    await startWorkload(rps, duration_s);

    // Wait for the workload to complete (duration + a small buffer for the
    // last few packets + metrics poll to arrive)
    await new Promise(resolve => setTimeout(resolve, (duration_s + 6) * 1000));

    // Read from the ref — always has the latest data, no stale closure issue
    const finalHistory = [...historyRef.current];

    await saveReport({
      id: Date.now() + Math.random(),
      mode: runMode,
      history: finalHistory,
      runLabel: `Single Run: ${runMode} (${duration_s}s, ${rps} RPS)`
    });

    addLog(`Workload for ${runMode} completed and report saved.`);
    setWorkloadActive(false);
  };

  const onStartWorkload = async () => {
    if (workloadActive) return;
    await runWorkload(mode, settings.singleDuration, settings.rps);
  };

  const onRunAll = async () => {
    if (workloadActive) return;
    setWorkloadActive(true);
    addLog(`Starting RUN ALL sequence...`);
    const allReports = [];

    const runPhase = async (runMode) => {
      addLog(`[Run All] Resetting environment for ${runMode}...`);
      await resetEnvironment();

      addLog(`[Run All] Setting mode to ${runMode}...`);
      await onModeChange(runMode);
      // Brief pause so mode propagates before traffic
      await new Promise(resolve => setTimeout(resolve, 1500));

      // Clear history for this phase so charts show only this baseline's data
      historyRef.current = [];
      setHistory([]);

      addLog(`[Run All] Starting workload (${settings.rps} RPS, ${settings.runAllDuration}s)...`);
      await startWorkload(settings.rps, settings.runAllDuration);

      // Wait for workload + extra buffer
      await new Promise(resolve => setTimeout(resolve, (settings.runAllDuration + 6) * 1000));

      // Snapshot this phase's history from the ref
      const phaseHistory = [...historyRef.current];
      addLog(`[Run All] ${runMode} phase done — ${phaseHistory.length} snapshots captured.`);
      return phaseHistory;
    };

    const h1 = await runPhase("tier1_only");
    allReports.push({ id: Date.now() + Math.random(), mode: "tier1_only", history: h1, runLabel: `B1: Redis Only (${settings.runAllDuration}s, ${settings.rps} RPS)` });

    const h2 = await runPhase("tier2_static");
    allReports.push({ id: Date.now() + Math.random(), mode: "tier2_static", history: h2, runLabel: `B2: Static Pool (${settings.runAllDuration}s, ${settings.rps} RPS)` });

    const h3 = await runPhase("dynocache");
    allReports.push({ id: Date.now() + Math.random(), mode: "dynocache", history: h3, runLabel: `B3: DynoCache (${settings.runAllDuration}s, ${settings.rps} RPS)` });

    // Combine all phases into one combined report for the comparison figure
    const combinedHistory = [...h1, ...h2, ...h3];
    historyRef.current = combinedHistory;
    setHistory(combinedHistory);

    // Save individual per-baseline reports first
    for (const r of allReports) await saveReport(r);

    // Save combined report
    await saveReport({
      id: Date.now() + Math.random(),
      mode: "run_all_combined",
      history: combinedHistory,
      runLabel: `Combined Run All (${settings.runAllDuration}s/mode, ${settings.rps} RPS)`
    });

    addLog("RUN ALL sequence completed. Individual + combined reports saved.");
    setWorkloadActive(false);
  };

  const latest = history[history.length - 1];
  const proxy = latest?.proxy ?? {};
  const aps = latest?.aps_history ?? {};

  return (
    <div className="app">
      <header className="header">
        <div className="header-brand">
          <span className="brand-logo">⚡</span>
          <div>
            <h1 className="brand-title">DynoCache</h1>
            <p className="brand-sub">Adaptive Multi-Tier Object Router · Live Control Center</p>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <StatusBadge status={status} />
          {history.length > 0 && (
            <span style={{ fontSize: 12, color: "#34d399", fontWeight: 600 }}>
              {history.length} snapshots
            </span>
          )}
        </div>
      </header>

      <nav className="tab-nav">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            className={`tab-btn ${tab === t.id ? "active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === "export" && (savedReports.length > 0 || history.length > 0) && (
              <span className="tab-badge">{savedReports.length + (history.length > 0 ? 1 : 0)}</span>
            )}
          </button>
        ))}
      </nav>

      {tab === "dashboard" && (
        <>
          <section className="controls-section">
            <div className="controls-row">
              <button id="btn-start" className="btn btn-primary" onClick={onStart} disabled={status !== "stopped"}>
                {status === "starting" ? "⏳ Starting…" : "▶ Start Experiment"}
              </button>
              <button id="btn-stop" className="btn btn-danger" onClick={onStop} disabled={status === "stopped"}>
                ⏹ Stop &amp; Teardown
              </button>

              <div className="mode-selector">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    id={`mode-${m.value}`}
                    className={`mode-btn ${mode === m.value ? "active" : ""}`}
                    onClick={() => onModeChange(m.value)}
                    title={m.desc}
                    disabled={workloadActive}
                  >
                    {m.icon} {m.label}
                  </button>
                ))}
              </div>
            </div>
            
            <div className="controls-row" style={{ marginTop: '12px' }}>
              <button
                id="btn-workload"
                className="btn btn-accent"
                onClick={onStartWorkload}
                disabled={status !== "running" || workloadActive}
              >
                🚀 Start Workload ({settings.rps} rps / {settings.singleDuration}s)
              </button>
              <button
                id="btn-run-all"
                className="btn btn-primary"
                style={{ background: 'linear-gradient(135deg, #10b981, #3b82f6)', border: 'none' }}
                onClick={onRunAll}
                disabled={status !== "running" || workloadActive}
              >
                ⚡ Run All Baselines (3x {settings.runAllDuration}s)
              </button>
            </div>
          </section>

          <section className="metrics-bar">
            <MetricCard label="Tier-1 %" value={proxy.tier1_pct} unit="%" color="#38bdf8" />
            <MetricCard label="Tier-2 %" value={proxy.tier2_pct} unit="%" color="#f472b6" />
            <MetricCard label="P50 Latency" value={proxy.p50_latency_ms} unit="ms" color="#34d399" />
            <MetricCard label="P95 Latency" value={proxy.p95_latency_ms} unit="ms" color="#fbbf24" />
            <MetricCard label="Worker Replicas" value={aps.replicas} unit="" color="#a78bfa" />
            <MetricCard
              label="WSS EMA"
              value={aps.wss_bytes != null ? Math.round(aps.wss_bytes / 1024 / 1024) : null}
              unit="MB"
              color="#fb923c"
            />
            <MetricCard label="Mode" value={proxy.mode ?? mode} unit="" color="#94a3b8" />
          </section>

          <section className="charts-grid">
            <TierSplitChart history={history} />
            <MemoryChart history={history} />
            <PoolSizeChart history={history} />
          </section>

          <section className="log-section">
            <h3 className="log-title">📋 Activity Log</h3>
            <div className="log-body" id="activity-log">
              {log.length === 0 && <span className="log-empty">No events yet — click "Start Experiment" to begin.</span>}
              {[...log].reverse().map((l, i) => (
                <div key={i} className="log-line">{l}</div>
              ))}
            </div>
          </section>
        </>
      )}

      {tab === "export" && (
        <ExportPage history={history} mode={mode} savedReports={savedReports} />
      )}

      {tab === "settings" && (
        <div style={{ padding: "24px", background: "var(--bg-surface)", borderRadius: "12px", border: "1px solid var(--border)", maxWidth: "800px" }}>
          <h2 style={{ marginTop: 0 }}>⚙️ Global Settings</h2>
          <p style={{ color: "var(--text-secondary)", marginBottom: "24px", lineHeight: "1.6" }}>
            Configure the workload generator parameters. These values are saved automatically to your browser and persist across sessions.
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "400px" }}>
            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: "600", fontSize: "14px" }}>
                Single Run Duration (seconds)
              </label>
              <input 
                type="number" 
                className="export-input"
                style={{ width: "100%" }}
                value={settings.singleDuration}
                onChange={(e) => saveSettings({ ...settings, singleDuration: parseInt(e.target.value) || 0 })}
              />
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
                Duration for the "Start Workload" button.
              </div>
            </div>

            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: "600", fontSize: "14px" }}>
                "Run All" Phase Duration (seconds)
              </label>
              <input 
                type="number" 
                className="export-input"
                style={{ width: "100%" }}
                value={settings.runAllDuration}
                onChange={(e) => saveSettings({ ...settings, runAllDuration: parseInt(e.target.value) || 0 })}
              />
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
                Duration for <b>each</b> phase of the "Run All" sequence. Total time will be 3× this value.
              </div>
            </div>

            <div>
              <label style={{ display: "block", marginBottom: "8px", fontWeight: "600", fontSize: "14px" }}>
                Workload RPS (Requests Per Second)
              </label>
              <input 
                type="number" 
                className="export-input"
                style={{ width: "100%" }}
                value={settings.rps}
                onChange={(e) => saveSettings({ ...settings, rps: parseInt(e.target.value) || 0 })}
              />
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
                Target request rate for the Zipfian traffic generator.
              </div>
            </div>

            <div>
              <label style={{ display: "flex", alignItems: "center", gap: "10px", fontWeight: "600", fontSize: "14px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={settings.autoBundle !== false}
                  onChange={(e) => saveSettings({ ...settings, autoBundle: e.target.checked })}
                />
                Auto-download graphs + results (.zip) when a run finishes
              </label>
              <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
                Paper-ready figures (PNG + SVG), CSV tables and the report. Also available any time from the Export Report tab.
              </div>
            </div>

            <div style={{ marginTop: "16px", paddingTop: "16px", borderTop: "1px solid var(--border)" }}>
              <button className="btn btn-danger" onClick={() => saveSettings(DEFAULT_SETTINGS)}>
                ↺ Reset to Defaults
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
