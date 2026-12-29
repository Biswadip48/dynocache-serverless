# DynoCache — Getting Started Guide

> **Adaptive Multi-Tier Object Router + Dynamic Pool-Resizing Framework**  
> Runs on a real local `kind` Kubernetes cluster. Frontend controls the entire lifecycle — spin-up → run → teardown — and streams live metrics: request-tier split, memory allocation, and active pool size.

---

## Table of Contents

1. [Prerequisites](#1-prerequisites)
2. [Repository Structure](#2-repository-structure)
3. [Quick Start (5 steps)](#3-quick-start)
4. [Starting Everything Manually](#4-starting-everything-manually)
5. [Using the Dashboard](#5-using-the-dashboard)
6. [Running the 3 Experiment Baselines](#6-running-the-3-experiment-baselines)
7. [Downloading & Verifying Results](#7-downloading--verifying-results)
8. [Milestone Verification Commands](#8-milestone-verification-commands)
9. [Troubleshooting](#9-troubleshooting)

---

## 1. Prerequisites

You need the following on your host machine **before starting**:

| Tool | Min Version | Check |
|---|---|---|
| Docker Desktop | 24+ | `docker --version` |
| kind | 0.23+ | `kind version` |
| kubectl | 1.29+ | `kubectl version --client` |
| Python | 3.10+ | `python3 --version` |
| Node.js | 18+ | `node --version` |

### Auto-install (Linux / WSL only)
```bash
cd dynocache
chmod +x install-check.sh
./install-check.sh
# Expected output: ✅ Toolchain OK
```

> **Windows users**: Install Docker Desktop, then install `kind` and `kubectl` manually.  
> kind: https://kind.sigs.k8s.io/docs/user/quick-start/  
> kubectl: https://kubernetes.io/docs/tasks/tools/install-kubectl-windows/

---

## 2. Repository Structure

```
dynocache/
├── install-check.sh            ← toolchain verifier
├── kind/
│   ├── kind-config.yaml        ← 4-node cluster definition
│   ├── setup.sh                ← full bootstrap (build + load + apply)
│   └── teardown.sh             ← cluster destruction
├── k8s/                        ← Kubernetes manifests (applied by setup.sh)
│   ├── 00-namespace.yaml
│   ├── 10-redis.yaml           ← Tier-1: Redis 7 (256 MB cap)
│   ├── 20-worker.yaml          ← Tier-2: worker pod pool
│   ├── 30-proxy.yaml           ← DynoCache proxy (NodePort 30080)
│   ├── 40-aps-controller-rbac.yaml
│   ├── 40-aps-controller.yaml  ← Adaptive Pool Scaler
│   └── 40b-aps-service.yaml    ← APS NodePort (30091)
├── services/
│   ├── proxy/                  ← Tier router (FastAPI, port 8080)
│   ├── worker/                 ← Ephemeral λ-worker (FastAPI, port 9000)
│   ├── aps-controller/         ← Kubernetes controller loop (port 9100)
│   └── workload-gen/           ← Zipfian traffic generator (Kubernetes Job)
├── control-api/                ← Host-side orchestrator the frontend calls
│   ├── main.py
│   └── requirements.txt
└── frontend/                   ← React + Recharts dashboard
    └── src/
        ├── App.jsx
        ├── api.js
        └── components/
            ├── TierSplitChart.jsx
            ├── MemoryChart.jsx
            ├── PoolSizeChart.jsx
            └── ExportPage.jsx  ← Download results for LLM verification
```

---

## 3. Quick Start

Open **two terminal windows** from the `dynocache/` directory.

### Terminal 1 — Control API
```bash
cd control-api
pip install -r requirements.txt
uvicorn main:app --port 8000 --reload
```
Expected output:
```
INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
```

### Terminal 2 — Frontend
```bash
cd frontend
npm install      # first time only
npm run dev
```
Expected output:
```
  VITE v8.x.x  ready in 300 ms
  ➜  Local:   http://localhost:5173/
```

**Open http://localhost:5173 in your browser.** You should see the DynoCache Control Center dashboard.

---

## 4. Starting Everything Manually

If you want to run the cluster without the frontend button:

```bash
# 1. Create cluster
kind create cluster --config kind/kind-config.yaml --wait 90s

# 2. Install metrics-server
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

# 3. Build images
docker build -t dynocache/proxy:dev        services/proxy
docker build -t dynocache/worker:dev       services/worker
docker build -t dynocache/aps:dev          services/aps-controller
docker build -t dynocache/workload-gen:dev services/workload-gen

# 4. Load into kind (no registry needed)
kind load docker-image dynocache/proxy:dev        --name dynocache
kind load docker-image dynocache/worker:dev       --name dynocache
kind load docker-image dynocache/aps:dev          --name dynocache
kind load docker-image dynocache/workload-gen:dev --name dynocache

# 5. Apply manifests
kubectl apply -f k8s/

# 6. Wait for readiness
kubectl -n dynocache rollout status deploy/redis
kubectl -n dynocache rollout status deploy/worker
kubectl -n dynocache rollout status deploy/dynocache-proxy
kubectl -n dynocache rollout status deploy/aps-controller

# 7. Verify proxy is live
curl http://localhost:30080/metrics
```

---

## 5. Using the Dashboard

### Tab: 📊 Dashboard

| Control | What it does |
|---|---|
| **▶ Start Experiment** | Runs `kind/setup.sh` — creates cluster, builds & loads 4 images, applies manifests, waits for readiness |
| **Mode selector** | Switches the proxy routing rule live (no restart needed) |
| **🚀 Start Workload** | Creates a Kubernetes `Job` that fires 20 rps Zipfian GET/PUT traffic for 5 minutes |
| **⏹ Stop & Teardown** | Runs `kind delete cluster` — everything gone |

### Live Metric Cards
| Card | Source |
|---|---|
| Tier-1 % / Tier-2 % | Proxy `/metrics` — actual routing decision counters |
| P50 / P95 Latency | Proxy `/metrics` — measured at request time |
| Worker Replicas | APS `/history` — Kubernetes `spec.replicas` actual value |
| WSS EMA | APS `/history` — exponential moving average of working-set bytes |

### Charts
- **Request Split** — real tier-1 vs tier-2 % over time
- **Memory (RSS)** — parsed from `kubectl top pods` live output
- **Pool Size** — replica count (stepped) + WSS EMA (smooth), dual Y-axis

---

## 6. Running the 3 Experiment Baselines

Run these **back-to-back from the frontend** — each run takes ~5 minutes.

### Baseline 1 — Pure Redis (`tier1_only`)
1. Select **"Baseline 1 — Redis Only"** in the mode selector
2. Click **Start Workload**
3. Observe: Redis memory chart approaches 256 MB cap; Tier-2 = 0%

```bash
# Capture raw data
curl -N http://localhost:8000/metrics/stream > run1-tier1-only.ndjson
```

### Baseline 2 — Static Serverless Pool (`tier2_static`)
1. Select **"Baseline 2 — Static Pool"**
2. Pin the worker replicas: `kubectl scale deploy/worker -n dynocache --replicas=4`
3. Stop the APS: `kubectl scale deploy/aps-controller -n dynocache --replicas=0`
4. Click **Start Workload**
5. Observe: Pool-size chart is flat; latency shows ~13ms cold-start cost

```bash
curl -N http://localhost:8000/metrics/stream > run2-static-pool.ndjson
```

### Baseline 3 — DynoCache (`dynocache`)
1. Re-enable APS: `kubectl scale deploy/aps-controller -n dynocache --replicas=1`
2. Select **"DynoCache — Full System"**
3. Click **Start Workload**
4. Observe: Tier-split bifurcation; pool-size tracks WSS EMA; idle replicas drop vs B2

```bash
curl -N http://localhost:8000/metrics/stream > run3-dynocache.ndjson
```

---

## 7. Downloading & Verifying Results

After a run, click the **📄 Export Report** tab.

### What the report contains
1. **Research Objective** — the hypothesis being tested
2. **Methodology** — architecture, baselines, metrics description
3. **Raw Metrics** — every 2-second SSE snapshot in NDJSON format
4. **Summary Statistics** — avg/max latency, tier split %, replica range
5. **LLM Verification Prompt** — ready-to-paste prompt for ChatGPT / Gemini / Claude

### Download formats
| Button | Format | Use |
|---|---|---|
| ⬇ Download .md | Markdown | Paste into any LLM, submit as appendix |
| ⬇ Download .ndjson | NDJSON | Load with `pandas`, `jq`, or compare with `curl` captures |

### LLM Verification
Copy the entire `.md` file and paste it into your preferred LLM with the pre-built prompt at the bottom. The prompt asks the LLM to:
1. Confirm tier-split consistency with the selected mode
2. Evaluate P95 latency against the <100ms target
3. Assess whether APS scaling is rational given WSS EMA values
4. Identify data quality issues
5. Recommend whether the run is suitable for the paper

---

## 8. Milestone Verification Commands

Run these after the cluster is up to confirm each system component works:

```bash
# M1 — Tier-1 path (small object → Redis)
curl -X PUT localhost:30080/objects/foo -d 'small-value'
curl -sI localhost:30080/objects/foo | grep "X-Tier: tier1"

# M2 — Tier-2 path (large object → worker)
head -c 2000000 </dev/urandom > /tmp/big.bin
curl -X PUT localhost:30080/objects/bar --data-binary @/tmp/big.bin
curl -sI localhost:30080/objects/bar | grep "X-Tier: tier2"

# M3 — Hotness promotion (100+ hits → Redis)
for i in $(seq 1 150); do curl -s localhost:30080/objects/bar >/dev/null; done
curl -sI localhost:30080/objects/bar | grep "X-Tier: tier1"

# M4 — APS is actually scaling
kubectl -n dynocache get deploy worker -w &
curl -X POST localhost:8000/workload/start \
  -H 'Content-Type: application/json' \
  -d '{"rps":30,"duration_s":60}'
# Watch REPLICAS column change within ~30s

# M5 — Workload job runs to Completed
kubectl -n dynocache get pods -l job-name=workload-gen -w

# M6 — SSE stream is live
curl -N localhost:8000/metrics/stream | head -n 5
# Expect 5 distinct JSON lines with non-empty "proxy" field
```

---

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| `kind create cluster` hangs | Docker Desktop not running or insufficient resources (needs ≥4 GB RAM, 2 CPU) |
| `CrashLoopBackOff` on aps-controller | Check `kubectl -n dynocache logs deploy/aps-controller`; most likely RBAC — re-apply `k8s/40-aps-controller-rbac.yaml` |
| Image not found in cluster | You forgot `kind load docker-image …` — run the load commands from setup.sh manually |
| `metrics-server` pods not Ready | Wait 2–3 min; if still failing, check `kubectl logs -n kube-system deploy/metrics-server` for TLS errors |
| Frontend shows flat charts | Cluster may not be up; check `curl localhost:30080/metrics` returns JSON |
| Port 30080 / 30091 already in use | Something else is using those ports — check `netstat -an \| grep 3008` and stop it |
| Control API `RuntimeError: …` | The `bash` / `kubectl` / `kind` command failed — check the control-api terminal for the stderr output |

### Teardown
```bash
# From frontend: click "Stop & Teardown"
# Or manually:
kind delete cluster --name dynocache
```
