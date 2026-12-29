import asyncio, json, subprocess, os, time, sys, tempfile, platform
from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
import httpx

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROXY_URL = "http://localhost:30080"
APS_HISTORY_URL = "http://localhost:30091/history"
IS_WINDOWS = platform.system() == "Windows"

HTTP_TIMEOUT = httpx.Timeout(10.0, connect=5.0)

app = FastAPI()
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def run(cmd: list[str], cwd: str = None, timeout: int = 600) -> str:
    """Run a command natively (no bash wrapper). Works on Windows and Linux."""
    result = subprocess.run(
        cmd,
        cwd=cwd or ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    if result.returncode != 0:
        raise RuntimeError(f"Command {cmd[0]} failed:\n{result.stderr}\n{result.stdout}")
    return result.stdout


def kind_cmd() -> str:
    """Locate kind executable — check PATH first, then common install location."""
    if IS_WINDOWS:
        for candidate in ["kind", r"D:\Prgms\kind\kind.exe"]:
            try:
                subprocess.run([candidate, "version"], capture_output=True, check=True)
                return candidate
            except (FileNotFoundError, subprocess.CalledProcessError):
                continue
        raise RuntimeError("kind not found. Install it: https://kind.sigs.k8s.io/")
    return "kind"


@app.post("/cluster/start")
def cluster_start():
    kind = kind_cmd()
    
    try:
        check_str = run([kind, "get", "clusters"])
        if "dynocache" in check_str:
            return {"status": "up"}
    except Exception:
        pass

    k8s_dir = os.path.join(ROOT, "k8s")
    kind_cfg = os.path.join(ROOT, "kind", "kind-config.yaml")

    # 1 — Create cluster
    run([kind, "create", "cluster", "--config", kind_cfg, "--wait", "90s"])

    # 2 — Install metrics-server
    run(["kubectl", "apply", "-f",
         "https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml"])
    run(["kubectl", "patch", "deployment", "metrics-server",
         "-n", "kube-system", "--type=json",
         "-p", '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'])

    # 3 — Build images (already built; skip rebuild if they exist to save time)
    for tag, ctx in [
        ("dynocache/proxy:dev",        os.path.join(ROOT, "services", "proxy")),
        ("dynocache/worker:dev",       os.path.join(ROOT, "services", "worker")),
        ("dynocache/aps:dev",          os.path.join(ROOT, "services", "aps-controller")),
        ("dynocache/workload-gen:dev", os.path.join(ROOT, "services", "workload-gen")),
    ]:
        run(["docker", "build", "-t", tag, ctx])

    # 4 — Load images into kind
    for tag in ["dynocache/proxy:dev", "dynocache/worker:dev",
                "dynocache/aps:dev", "dynocache/workload-gen:dev"]:
        run([kind, "load", "docker-image", tag, "--name", "dynocache"])

    # 5 — Apply manifests in order
    for manifest in [
        "00-namespace.yaml", "10-redis.yaml", "20-worker.yaml",
        "30-proxy.yaml", "40-aps-controller-rbac.yaml",
        "40-aps-controller.yaml", "40b-aps-service.yaml",
    ]:
        run(["kubectl", "apply", "-f", os.path.join(k8s_dir, manifest)])

    # 6 — Wait for rollout
    for deploy in ["redis", "worker", "dynocache-proxy", "aps-controller"]:
        run(["kubectl", "-n", "dynocache", "rollout", "status",
             f"deploy/{deploy}", "--timeout=120s"])

    return {"status": "up"}


@app.post("/cluster/stop")
def cluster_stop():
    kind = kind_cmd()
    try:
        run([kind, "delete", "cluster", "--name", "dynocache"])
    except RuntimeError as e:
        if "unknown cluster" not in str(e).lower() and "no such file or directory" not in str(e).lower():
            from fastapi import HTTPException
            raise HTTPException(status_code=500, detail=str(e))
    return {"status": "down"}

@app.get("/cluster/status")
def cluster_status():
    kind = kind_cmd()
    try:
        check_str = run([kind, "get", "clusters"])
        if "dynocache" in check_str:
            return {"status": "running"}
    except Exception:
        pass
    return {"status": "stopped"}

@app.post("/control/reset")
async def proxy_reset():
    """Fast baseline reset: flush Redis + reset proxy in-memory counters.
    Does NOT restart the pod — avoids the 60s rollout wait between baselines."""
    errors = []
    # 1. Flush Redis so cached objects don't bleed across baselines
    try:
        run(["kubectl", "-n", "dynocache", "exec", "deploy/redis", "--",
             "redis-cli", "flushall"])
    except Exception as e:
        errors.append(f"redis flush: {e}")
        print(f"Redis flush failed (non-fatal): {e}")

    # 2. Reset proxy in-memory counters via its own endpoint
    try:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as c:
            await c.post(f"{PROXY_URL}/control/reset-counters")
    except Exception as e:
        errors.append(f"proxy reset: {e}")
        print(f"Proxy counter reset failed (non-fatal): {e}")

    return {"status": "reset", "warnings": errors}


@app.post("/control/mode")
async def set_mode(payload: dict):
    mode = payload.get("mode", "dynocache")
    try:
        if mode == "tier2_static":
            run(["kubectl", "scale", "deploy/aps-controller", "-n", "dynocache", "--replicas=0"])
            run(["kubectl", "scale", "deploy/worker", "-n", "dynocache", "--replicas=4"])
        elif mode == "tier1_only":
            run(["kubectl", "scale", "deploy/aps-controller", "-n", "dynocache", "--replicas=0"])
            run(["kubectl", "scale", "deploy/worker", "-n", "dynocache", "--replicas=1"])
        else:  # dynocache
            run(["kubectl", "scale", "deploy/aps-controller", "-n", "dynocache", "--replicas=1"])
            run(["kubectl", "scale", "deploy/worker", "-n", "dynocache", "--replicas=1"])
    except Exception as e:
        print(f"Failed to scale deployments: {e}")

    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT) as c:
        try:
            r = await c.post(f"{PROXY_URL}/control/mode", json=payload)
            return r.json()
        except Exception as e:
            print(f"Failed to set proxy mode: {e}")
            return {"mode": mode, "warning": str(e)}


@app.post("/workload/start")
def workload_start(payload: dict):
    rps = str(payload.get("rps", 20))
    duration = str(payload.get("duration_s", 300))

    # Delete previous job if exists
    try:
        run(["kubectl", "-n", "dynocache", "delete", "job", "workload-gen", "--ignore-not-found"])
    except RuntimeError:
        pass

    job_yaml = f"""apiVersion: batch/v1
kind: Job
metadata:
  name: workload-gen
  namespace: dynocache
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: gen
          image: dynocache/workload-gen:dev
          imagePullPolicy: IfNotPresent
          env:
            - name: PROXY_URL
              value: "http://dynocache-proxy:8080"
            - name: TARGET_RPS
              value: "{rps}"
            - name: DURATION_S
              value: "{duration}"
"""
    # Use OS-native temp file (works on Windows + Linux)
    with tempfile.NamedTemporaryFile(
        mode="w", suffix=".yaml", delete=False, prefix="dynocache-job-", encoding="utf-8"
    ) as f:
        f.write(job_yaml)
        tmp_path = f.name

    try:
        run(["kubectl", "apply", "-f", tmp_path])
    finally:
        os.unlink(tmp_path)

    return {"status": "started", "rps": rps, "duration_s": duration}


@app.post("/workload/stop")
def workload_stop():
    """Delete the running workload job so a new one can start cleanly."""
    try:
        run(["kubectl", "-n", "dynocache", "delete", "job", "workload-gen",
             "--ignore-not-found", "--grace-period=0"])
    except RuntimeError:
        pass
    return {"status": "stopped"}


@app.get("/metrics/stream")
async def metrics_stream():
    async def gen():
        async with httpx.AsyncClient() as c:
            while True:
                try:
                    proxy_m = (await c.get(f"{PROXY_URL}/metrics", timeout=HTTP_TIMEOUT)).json()
                except Exception as e:
                    proxy_m = {"error": str(e)}
                try:
                    aps_history = (await c.get(APS_HISTORY_URL, timeout=HTTP_TIMEOUT)).json()
                except Exception:
                    aps_history = []
                
                # If APS history is empty (e.g. tier2_static or tier1_only where APS is 0 replicas),
                # report the actual worker deployment replicas so PoolSizeChart displays correctly
                if aps_history:
                    latest_aps = aps_history[-1]
                else:
                    try:
                        rep_raw = run(
                            ["kubectl", "-n", "dynocache", "get", "deploy", "worker", "-o", "jsonpath={.spec.replicas}"],
                            timeout=5,
                        )
                        reps = int(rep_raw.strip()) if rep_raw.strip() else 1
                        wss_val = proxy_m.get("wss_ema_bytes", 0) if isinstance(proxy_m, dict) else 0
                        latest_aps = {"replicas": reps, "wss_bytes": wss_val}
                    except Exception:
                        latest_aps = {}

                try:
                    top_raw = run(
                        ["kubectl", "-n", "dynocache", "top", "pods", "--no-headers"],
                        timeout=10,
                    )
                except Exception:
                    top_raw = ""
                payload = {
                    "proxy": proxy_m,
                    "aps_history": latest_aps,
                    "pod_memory_raw": top_raw,
                    "ts": time.time(),
                }
                yield f"data: {json.dumps(payload)}\n\n"
                await asyncio.sleep(2)
    return StreamingResponse(gen(), media_type="text/event-stream")

