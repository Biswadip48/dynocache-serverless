import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer, Legend } from "recharts";
import ChartExportBar from "./ChartExportBar";

// Parses: "worker-abc123   45m   62Mi\nredis-xyz   21m   38Mi\n"
function parsePodMemory(raw) {
  if (!raw) return {};
  const result = {};
  for (const line of raw.trim().split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3) {
      const podName = parts[0];
      const memStr = parts[2]; // e.g. "62Mi"
      const memMi = parseFloat(memStr.replace(/[^0-9.]/g, ""));
      const shortName = podName.split("-").slice(0, 2).join("-");
      result[shortName] = (result[shortName] || 0) + memMi;
    }
  }
  return result;
}

export default function MemoryChart({ history }) {
  // Collect all unique pod prefixes
  const allPods = new Set();
  history.forEach((h) => {
    Object.keys(parsePodMemory(h.pod_memory_raw)).forEach((k) => allPods.add(k));
  });
  const pods = [...allPods].slice(0, 6); // cap at 6 series

  const data = history.map((h, i) => {
    const mem = parsePodMemory(h.pod_memory_raw);
    return { i, ...mem };
  });

  const COLORS = ["#38bdf8", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#fb923c"];

  return (
    <div className="chart-card">
      <h3 className="chart-title">
        <span className="chart-icon">🧠</span>
        Pod Memory Usage (kubectl top, real RSS)
        <ChartExportBar history={history} figKey="fig4_pod_memory" label="pod_memory" />
      </h3>
      <ResponsiveContainer width="100%" height={250}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
          <XAxis dataKey="i" tick={{ fill: "#94a3b8", fontSize: 11 }} />
          <YAxis tick={{ fill: "#94a3b8", fontSize: 11 }} unit="Mi" />
          <Tooltip
            contentStyle={{ background: "#1e293b", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8 }}
            labelStyle={{ color: "#94a3b8" }}
          />
          <Legend wrapperStyle={{ color: "#94a3b8" }} />
          {pods.map((pod, idx) => (
            <Line
              key={pod}
              type="monotone"
              dataKey={pod}
              name={pod}
              stroke={COLORS[idx % COLORS.length]}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      {pods.length === 0 && (
        <p className="chart-empty">Waiting for kubectl top data…</p>
      )}
    </div>
  );
}
