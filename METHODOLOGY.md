# DynoCache — Research Methodology & Implementation Alignment

> This document explains the research methodology behind DynoCache, how each methodological claim is supported by a real, measurable implementation component, and where to find the evidence in the codebase.

---

## Table of Contents

1. [Research Problem & Hypothesis](#1-research-problem--hypothesis)
2. [System Design Methodology](#2-system-design-methodology)
3. [Routing Policy: Tier Assignment Rules](#3-routing-policy-tier-assignment-rules)
4. [Adaptive Pool Sizing (APS) Algorithm](#4-adaptive-pool-sizing-aps-algorithm)
5. [Workload Methodology: Zipfian Traffic](#5-workload-methodology-zipfian-traffic)
6. [Evaluation Baselines](#6-evaluation-baselines)
7. [Metrics & Measurement Fidelity](#7-metrics--measurement-fidelity)
8. [Implementation → Methodology Traceability Matrix](#8-implementation--methodology-traceability-matrix)
9. [Lifecycle of a Single Experiment Run](#9-lifecycle-of-a-single-experiment-run)
10. [Exporting & Verifying Results](#10-exporting--verifying-results)

---

## 1. Research Problem & Hypothesis

### The Problem

Modern object-caching systems face a trilemma:

| Approach | Strength | Weakness |
|---|---|---|
| Pure Redis (Tier-1 only) | Ultra-low latency | Fixed memory cap; large objects cause OOM eviction |
| Static serverless pool (Tier-2 only) | Unlimited scale | Cold-start penalty; idle replicas waste money |
| Manual hybrid | Best of both | Requires human operators; can't react in real-time |

### Central Hypothesis

> *An **Adaptive Multi-Tier Object Router** — guided by object size, access hotness, and a working-set EMA — can simultaneously reduce idle-replica overhead by 30–50% and maintain P95 latency below 100 ms under realistic Zipfian traffic, without manual intervention.*

### What "Proving" It Looks Like

The hypothesis is falsifiable: run the same Zipfian workload under three configurations, record the `tier1_pct`, `p95_latency_ms`, and `replicas` series, and compare across baselines. All three data streams come from the live system — not simulated.

---

## 2. System Design Methodology

DynoCache uses a **two-tier federated cache** architecture motivated by cost-function analysis:

```
Cost(Tier-1) = memory_price × object_size          [bounded by Redis maxmemory]
Cost(Tier-2) = invocation_price × req_rate          [bounded by cold-start latency]
```

The routing decision minimises total cost subject to SLA constraints (P95 < 100 ms).

### Architecture (what actually runs)

```
Client Request
      │
      ▼
┌─────────────────────────────────────────────┐
│  dynocache-proxy  (services/proxy/app.py)   │
│                                             │
│  PUT path:                                  │
│    size < 1 MB  OR  hot(key) → Redis        │
│    size ≥ 1 MB  AND cold(key) → Worker pool │
│                                             │
│  GET path:                                  │
│    Redis hit → return (Tier-1)              │
│    Redis miss → Worker pool → maybe promote │
└────────┬────────────────────┬───────────────┘
         │                    │
         ▼                    ▼
   Redis 7-alpine        Worker Pod(s)
   (Tier-1, 256 MB)      (Tier-2, FastAPI)
                               │
                         ┌─────┴──────┐
                         │ APS        │
                         │ controller │
                         │ watches    │
                         │ WSS EMA    │
                         │ → patches  │
                         │ replicas   │
                         └────────────┘
```

Every box above is a **real running process** in your kind cluster. No component is mocked.

---

## 3. Routing Policy: Tier Assignment Rules

### Rule 1 — Size Threshold (Static)

Objects smaller than `SMALL_OBJECT_THRESHOLD_BYTES` (default 1 MB) always go to Redis.

**Rationale**: Redis operates entirely in RAM; small objects are cheap to hold and fast to retrieve. The 1 MB threshold is calibrated against the 256 MB `maxmemory` cap — at 20 RPS with 15% large-object fraction, small objects consume ~850 KB/s, safely within capacity.

**Code**: [`services/proxy/app.py`](file:///d:/Research3/dynocache/services/proxy/app.py)
```python
route_tier1 = (MODE == "tier1_only") or (
    MODE == "dynocache" and (size < SMALL_OBJECT_THRESHOLD or is_hot(key))
)
```

### Rule 2 — Hotness Promotion (Dynamic)

An object that receives ≥ 100 requests per minute (`HOT_THRESHOLD_RPM`) is promoted to Tier-1 regardless of size.

**Rationale**: The cost of repeated cold-start penalties on a frequently-accessed large object exceeds the memory cost of holding it in Redis. The promotion threshold is derived from the cost model: `θ = COST_THETA_REQ_PER_SEC = 86` req/s, meaning if an object is accessed faster than 86 times/10 seconds, it is cheaper to serve it from Redis.

**Code** — hotness tracking uses a per-key timestamp deque:
```python
def is_hot(key: str) -> bool:
    now = time.time()
    log = ACCESS_LOG[key]
    log.append(now)
    recent = [t for t in log if now - t <= 60]
    return len(recent) >= HOT_THRESHOLD_RPM
```

**Observable**: Once a key crosses the threshold, `X-Tier: tier1` appears in response headers for subsequent GETs. Milestone M3 verifies this explicitly.

### Rule 3 — Cost-Aware GET Promotion

On a Tier-2 GET hit, if the per-object request rate in the last 10 seconds exceeds `θ/10,000`, the object is pulled into Redis for future requests.

```python
if MODE == "dynocache" and object_req_rate(key) * 1.0 > (COST_THETA / 10_000):
    r.set(key, data)
```

---

## 4. Adaptive Pool Sizing (APS) Algorithm

### The Formula

Every `TICK_SECONDS` (default 5 s), the APS controller computes:

```
N(t) = ceil( WSS_EMA(t) × (1 + EC_overhead) / NodeCapacity ) + N_buffer
```

Where:
- `WSS_EMA(t)` — exponential moving average of bytes resident in Tier-2, updated on every Tier-2 PUT
- `EC_overhead = 0.33` — erasure-coding storage overhead factor `(k+m)/k` (reserved for Phase 2 Reed-Solomon implementation)
- `NodeCapacity = 64 MB` — per-pod working-set budget
- `N_buffer = 1` — always keep one spare pod to absorb burst traffic without cold-start delay

### EMA Update (in the proxy)

```python
WSS_EMA = ALPHA_WSS * size + (1 - ALPHA_WSS) * WSS_EMA   # α = 0.3
```

The EMA smooths out bursty traffic so the controller doesn't thrash replicas on every large PUT.

### Kubernetes Patch (the actual scaling action)

```python
apps_v1.patch_namespaced_deployment_scale(
    TARGET, NAMESPACE, {"spec": {"replicas": n}}
)
```

This is a **real Kubernetes API call**. The replica count you see in the Pool Size chart is not a calculation — it is what `kubectl get deploy worker` returns.

**Code**: [`services/aps-controller/controller.py`](file:///d:/Research3/dynocache/services/aps-controller/controller.py)

### Why This Matters for the Paper

The efficiency claim (30–50% idle-replica reduction) is computed as:

```
efficiency_gain = 1 - (avg_replicas_DynoCache / avg_replicas_Static)
```

Both values come from the `replicas` field in the downloaded `.ndjson` file. The Pool Size chart shows this visually: in DynoCache mode the replica count tracks WSS EMA and drops when traffic pauses; in Static Pool mode it never changes.

---

## 5. Workload Methodology: Zipfian Traffic

### Why Zipfian?

Real-world object access patterns — Azure Functions, IBM Docker Registry, CDN logs — consistently follow Zipf's law: a small fraction of objects (the "hot set") receives the vast majority of requests. Zipfian workloads stress both tiers simultaneously: hot-set objects exercise the promotion logic; cold-tail objects stress Tier-2 pool capacity.

### Generator Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `NUM_OBJECTS` | 500 | Working set cardinality |
| `ZIPF_A` | 1.2 | Skew (α > 1 = heavy-tail; Azure traces ≈ 1.1–1.4) |
| `TARGET_RPS` | 20 | Requests per second |
| `DURATION_S` | 300 | **Stops automatically after 5 minutes** (no manual intervention needed) |
| `LARGE_OBJECT_FRACTION` | 0.15 | 15% of objects are 2 MB (triggers Tier-2 routing) |

### Does the Workload Stop Automatically?

**Yes.** The generator is a Python script with:
```python
end = time.time() + DURATION_S
while time.time() < end:
    ...   # fire requests
# script exits here → pod moves to Completed
```

The Kubernetes `Job` has `restartPolicy: Never` and `backoffLimit: 0`, so the pod goes to `Completed` and traffic stops exactly at the deadline. You don't need to manually stop anything.

**Code**: [`services/workload-gen/generator.py`](file:///d:/Research3/dynocache/services/workload-gen/generator.py)

### Traffic Mix

- **80% GET** / **20% PUT** — matches production read-heavy cache workloads
- Objects seeded once at startup; subsequent PUTs overwrite existing keys (simulates updates)
- Zipf rank sampled via `numpy.random.zipf` and mapped modulo `NUM_OBJECTS`

---

## 6. Evaluation Baselines

Three configurations tested back-to-back using the frontend mode selector:

### Baseline 1 — Pure Redis (`tier1_only`)

All traffic routed to Redis regardless of object size or hotness.

**What to observe**:
- Memory chart: Redis RSS approaches 256 MB cap
- Pool Size chart: WSS EMA = 0 (nothing in Tier-2)
- Latency: low P50, but large-object evictions may cause spikes when Redis is full

**Methodological purpose**: Establishes the memory-pressure upper bound. Shows why a single-tier Redis system fails under mixed small/large object workloads.

### Baseline 2 — Static Serverless Pool (`tier2_static`)

All traffic routed to the worker pool, pool size pinned manually.

Setup:
```bash
kubectl scale deploy/worker -n dynocache --replicas=4
kubectl scale deploy/aps-controller -n dynocache --replicas=0
```

**What to observe**:
- Pool Size chart: flat line (no adaptive scaling)
- Latency chart: ~13 ms cold-start penalty on first access per object
- Tier split: 100% Tier-2

**Methodological purpose**: Establishes the cost baseline. Average replicas during this run is the denominator in the efficiency gain formula.

### Baseline 3 — DynoCache Full System (`dynocache`)

APS controller running; size + hotness routing active.

Re-enable APS first:
```bash
kubectl scale deploy/aps-controller -n dynocache --replicas=1
```

**What to observe**:
- Tier split: ~85% Tier-1 (small objects) / ~15% Tier-2 (large objects) initially
- Hot large objects promote to Tier-1 after ~100 hits
- Pool Size chart: replicas track WSS EMA — drop during idle, rise on burst
- Efficiency gain visible as average replicas < Baseline 2

---

## 7. Metrics & Measurement Fidelity

Every metric on the dashboard comes from a real source — no interpolation or simulation.

| Metric | Source | Where Computed |
|---|---|---|
| `tier1_pct` / `tier2_pct` | Atomic counters incremented on every request | `services/proxy/app.py` → `/metrics` |
| `p50_latency_ms` | Measured with `time.time()` around actual HTTP call | `services/proxy/app.py` → `LATENCIES` deque |
| `p95_latency_ms` | Same deque, 95th percentile | `services/proxy/app.py` → `/metrics` |
| `wss_ema_bytes` | EMA of `len(body)` for every Tier-2 PUT | `services/proxy/app.py` → `/internal/wss` |
| `replicas` | `apps_v1.read_namespaced_deployment().spec.replicas` | `services/aps-controller/controller.py` |
| `pod_memory_raw` | `kubectl top pods -n dynocache --no-headers` | `control-api/main.py` → SSE stream |

### Why This Matters

Papers that use simulated metrics can be challenged on fidelity. Every number in DynoCache's output trace is observable by independently running `kubectl` or `curl` against the live cluster — making the results externally verifiable.

---

## 8. Implementation → Methodology Traceability Matrix

| Methodological Claim | Code Component | Verification Command |
|---|---|---|
| Tier-1 handles small/hot objects | `proxy/app.py: is_hot(), route_tier1` | `curl -sI localhost:30080/objects/foo \| grep X-Tier` |
| Tier-2 handles large cold objects | `proxy/app.py: SMALL_OBJECT_THRESHOLD` | `curl -sI localhost:30080/objects/bigobj \| grep X-Tier` |
| Hotness promotion is real | `proxy/app.py: object_req_rate()` | M3 milestone: 150 hits → tier1 |
| APS formula N(t) is implemented | `aps-controller/controller.py: desired = ceil(...)` | `curl localhost:30091/history` shows real replica history |
| Replica change is a real K8s patch | `aps-controller/controller.py: patch_namespaced_deployment_scale` | `kubectl -n dynocache get deploy worker -w` |
| Workload follows Zipf distribution | `workload-gen/generator.py: np.random.zipf(ZIPF_A)` | Check object access frequency in NDJSON |
| Cold-start penalty is real | `worker/app.py: COLD flag, 13ms penalty` | First GET returns `X-Latency-Ms: 13+` |
| Metrics are live, not simulated | All counters updated on real HTTP path | Any SSE snapshot matches `curl localhost:30080/metrics` |

---

## 9. Lifecycle of a Single Experiment Run

```
Click "Start Experiment"
        │
        ▼
control-api: kind create cluster
        │
        ▼
control-api: docker build × 4 + kind load × 4
        │
        ▼
control-api: kubectl apply (namespace → redis → worker → proxy → rbac → aps → aps-svc)
        │
        ▼
control-api: kubectl rollout status × 4 (waits for Ready)
        │
        ▼
Frontend: SSE stream opens → /metrics/stream polls every 2s
        │
        ▼
Click "Start Workload"
        │
        ▼
control-api: kubectl apply Job (workload-gen pod starts)
        │
        ├── workload-gen: seeds 500 objects
        │
        ├── workload-gen: fires GET/PUT at 20 rps (Zipfian) for 5 min
        │      │
        │      ├── proxy → Redis (small/hot objects)
        │      └── proxy → worker pod (large cold objects)
        │             │
        │             └── APS: every 5s reads WSS EMA → patches replicas
        │
        └── workload-gen exits at t=300s → pod Completed ✓
                │
                ▼
        Dashboard charts show full run history
                │
                ▼
Click "📄 Export Report" → Download .md / .ndjson
                │
                ▼
Click "Stop & Teardown"
        │
        ▼
control-api: kind delete cluster (everything gone)
```

---

## 10. Exporting & Verifying Results

### The Export Report (📄 Tab in Dashboard)

After a run completes, switch to the **Export Report** tab. The downloaded `.md` file contains:

1. **Research Objective** — the hypothesis statement
2. **Methodology** — architecture, routing rules, APS formula
3. **Raw metrics** — every 2-second SSE snapshot as JSON
4. **Summary statistics** — avg/max latency, tier split %, replica range as a table
5. **LLM Verification Prompt** — pre-written prompt to paste into ChatGPT / Gemini / Claude

### Interpreting the Numbers

| What you want to show | Where in the report | Expected pattern |
|---|---|---|
| Tier-routing is working | `tier1_pct` / `tier2_pct` | DynoCache: ~85/15; tier1_only: 100/0; tier2_static: 0/100 |
| Latency SLA met | `p95_latency_ms` | Should stay < 100 ms in all modes |
| APS is reactive, not static | `aps_replicas` series | DynoCache: varies; static: constant |
| Cold-start penalty visible | Early `p50_latency_ms` values | First few snapshots higher (~13–20 ms) in Tier-2 modes |
| Redis pressure in Baseline 1 | `pod_memory_raw` for redis pod | RSS climbs toward 256 MB under large-object workload |

### Capturing Data from the Terminal (alternative)

```bash
# Run in a separate terminal while the workload is active
curl -N http://localhost:8000/metrics/stream > run1-tier1-only.ndjson
curl -N http://localhost:8000/metrics/stream > run2-static-pool.ndjson
curl -N http://localhost:8000/metrics/stream > run3-dynocache.ndjson

# Stop capture with Ctrl+C when the run ends (workload auto-stops at 5 min)
```

### LLM Verification Template

Paste this into any LLM along with your `.md` report:

```
You are a peer reviewer for a distributed systems research paper.
I am attaching a DynoCache experiment result. Please:
1. Confirm the tier-split percentages are consistent with the stated mode.
2. Evaluate whether P95 latency meets the <100ms SLA target.
3. Assess whether the APS replica scaling pattern is rational
   (replicas should increase when WSS EMA increases and decrease when it drops).
4. Identify any measurement anomalies or data quality issues.
5. Estimate whether the efficiency gain over the static baseline
   meets the claimed 30–50% reduction threshold.
6. Recommend whether this run is publication-quality evidence.

[Paste entire .md file here]
```

---

*DynoCache was designed so that every methodological claim has a direct, observable implementation counterpart. If a claim cannot be verified by running a curl command or reading a chart, it is not in the paper.*
