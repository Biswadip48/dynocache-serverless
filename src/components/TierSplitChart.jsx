import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer, Legend } from "recharts";
import ChartExportBar from "./ChartExportBar";

export default function TierSplitChart({ history }) {
  const data = history.map((h, i) => ({
    i,
    tier1_pct: h.proxy?.tier1_pct ?? 0,
    tier2_pct: h.proxy?.tier2_pct ?? 0,
  }));
  return (
    <div className="chart-card">
      <h3 className="chart-title">
        <span className="chart-icon">⚡</span>
        Request Split: Tier-1 (Redis) vs Tier-2 (Workers)
        <ChartExportBar history={history} figKey="fig1_tier_split" label="tier_split" />
      </h3>
      <ResponsiveContainer width="100%" height={250}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
          <XAxis dataKey="i" tick={{ fill: "#94a3b8", fontSize: 11 }} />
          <YAxis domain={[0, 100]} tick={{ fill: "#94a3b8", fontSize: 11 }} unit="%" />
          <Tooltip
            contentStyle={{ background: "#1e293b", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8 }}
            labelStyle={{ color: "#94a3b8" }}
          />
          <Legend wrapperStyle={{ color: "#94a3b8" }} />
          <Line type="monotone" dataKey="tier1_pct" name="Tier-1 %" stroke="#38bdf8" strokeWidth={2} dot={false} />
          <Line type="monotone" dataKey="tier2_pct" name="Tier-2 %" stroke="#f472b6" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
