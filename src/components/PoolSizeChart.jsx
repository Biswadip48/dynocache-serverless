import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer, Legend } from "recharts";
import ChartExportBar from "./ChartExportBar";

export default function PoolSizeChart({ history }) {
  const data = history.map((h, i) => ({
    i,
    replicas: h.aps_history?.replicas ?? null,
    wss_mb: h.aps_history?.wss_bytes != null
      ? Math.round((h.aps_history.wss_bytes / (1024 * 1024)) * 100) / 100
      : null,
  }));

  return (
    <div className="chart-card">
      <h3 className="chart-title">
        <span className="chart-icon">🔄</span>
        Pool Size: Replicas &amp; Working-Set Size (APS)
        <ChartExportBar history={history} figKey="fig3_pool_size" label="pool_size" />
      </h3>
      <ResponsiveContainer width="100%" height={250}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
          <XAxis dataKey="i" tick={{ fill: "#94a3b8", fontSize: 11 }} />
          <YAxis yAxisId="left" tick={{ fill: "#94a3b8", fontSize: 11 }} label={{ value: "Replicas", angle: -90, position: "insideLeft", fill: "#94a3b8", fontSize: 11 }} />
          <YAxis yAxisId="right" orientation="right" tick={{ fill: "#94a3b8", fontSize: 11 }} unit="MB" />
          <Tooltip
            contentStyle={{ background: "#1e293b", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8 }}
            labelStyle={{ color: "#94a3b8" }}
          />
          <Legend wrapperStyle={{ color: "#94a3b8" }} />
          <Line
            yAxisId="left"
            type="stepAfter"
            dataKey="replicas"
            name="Worker Replicas"
            stroke="#34d399"
            strokeWidth={2.5}
            dot={false}
          />
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="wss_mb"
            name="WSS EMA (MB)"
            stroke="#fbbf24"
            strokeWidth={2}
            dot={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
