import os, time, math, requests
from kubernetes import client, config

NAMESPACE = os.getenv("NAMESPACE", "dynocache")
TARGET = os.getenv("TARGET_DEPLOYMENT", "worker")
PROXY_URL = os.getenv("PROXY_METRICS_URL")
NODE_CAPACITY_BYTES = int(os.getenv("NODE_CAPACITY_MB", 64)) * 1024 * 1024
OVERHEAD_EC = float(os.getenv("OVERHEAD_EC", 0.33))
N_BUFFER = int(os.getenv("N_BUFFER", 1))
TICK = int(os.getenv("TICK_SECONDS", 5))

try:
    config.load_incluster_config()
except Exception:
    try:
        config.load_kube_config()
    except Exception:
        pass
apps_v1 = client.AppsV1Api()

HISTORY = []  # (timestamp, replica_count, wss_bytes) — served on :9100/history for the dashboard

def current_replicas() -> int:
    dep = apps_v1.read_namespaced_deployment(TARGET, NAMESPACE)
    return dep.spec.replicas

def scale_to(n: int):
    n = max(1, n)
    apps_v1.patch_namespaced_deployment_scale(
        TARGET, NAMESPACE, {"spec": {"replicas": n}}
    )

def loop():
    while True:
        try:
            try:
                resp = requests.get(PROXY_URL, timeout=3)
                wss = resp.json().get("wss_bytes", 0) if resp.status_code == 200 else 0
            except Exception:
                wss = 0
            desired = math.ceil((wss * (1 + OVERHEAD_EC)) / NODE_CAPACITY_BYTES) + N_BUFFER
            desired = max(1, desired)
            try:
                now_replicas = current_replicas()
                if desired != now_replicas:
                    scale_to(desired)
                    recorded_replicas = desired
                else:
                    recorded_replicas = now_replicas
            except Exception as e:
                recorded_replicas = desired

            HISTORY.append((time.time(), recorded_replicas, wss))
            if len(HISTORY) > 2000:
                HISTORY.pop(0)
        except Exception as e:
            print(f"APS loop error: {e}")
        time.sleep(TICK)


if __name__ == "__main__":
    import threading
    from fastapi import FastAPI
    import uvicorn

    api = FastAPI()

    @api.get("/history")
    def history():
        return [{"ts": t, "replicas": n, "wss_bytes": w} for t, n, w in HISTORY[-200:]]

    threading.Thread(target=loop, daemon=True).start()
    uvicorn.run(api, host="0.0.0.0", port=9100)
