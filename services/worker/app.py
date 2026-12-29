from fastapi import FastAPI, Request, Response
import time, os, socket
import httpx

try:
    import resource
except ImportError:
    resource = None

app = FastAPI()
STORE: dict[str, bytes] = {}
START_TS = time.time()
COLD = True  # first request after container start pays the "cold" penalty

HEADLESS_HOST = os.getenv("WORKER_HEADLESS_HOST", "worker-headless.dynocache.svc.cluster.local")
WORKER_HOST = os.getenv("WORKER_HOST", "worker")

def get_peer_ips() -> list[str]:
    """Retrieve all peer worker pod IPs from the headless service DNS."""
    for host in [HEADLESS_HOST, "worker-headless"]:
        try:
            _, _, ips = socket.gethostbyname_ex(host)
            if ips:
                return ips
        except Exception:
            continue
    return []

def fetch_from_peers(key: str) -> bytes | None:
    """If object is not in local STORE, search peer worker pods in the pool."""
    my_ips = set()
    try:
        hostname = socket.gethostname()
        _, _, local_ips = socket.gethostbyname_ex(hostname)
        my_ips.update(local_ips)
    except Exception:
        pass

    peer_ips = get_peer_ips()
    for ip in peer_ips:
        if ip in my_ips:
            continue
        try:
            r = httpx.get(f"http://{ip}:9000/internal/objects/{key}", timeout=1.5)
            if r.status_code == 200 and r.content:
                return r.content
        except Exception:
            continue
    return None

@app.on_event("startup")
async def warm_delay():
    global COLD
    # emulate real cold-start cost: container init + runtime bootstrap
    time.sleep(0.05)

@app.put("/objects/{key}")
async def put_object(key: str, request: Request):
    global COLD
    t0 = time.time()
    body = await request.body()
    STORE[key] = body
    latency_ms = (time.time() - t0) * 1000 + (13.0 if COLD else 0.0)
    COLD = False
    return {"key": key, "bytes": len(body), "latency_ms": latency_ms}

@app.get("/objects/{key}")
async def get_object(key: str):
    global COLD
    t0 = time.time()
    data = STORE.get(key)
    peer_retrieved = False

    if data is None:
        peer_data = fetch_from_peers(key)
        if peer_data is not None:
            data = peer_data
            STORE[key] = data  # cache locally for future GETs
            peer_retrieved = True

    if data is None:
        return Response(status_code=404)

    latency_ms = (time.time() - t0) * 1000 + (13.0 if (COLD or peer_retrieved) else 0.0)
    COLD = False
    return Response(content=data, media_type="application/octet-stream",
                     headers={"X-Latency-Ms": str(round(latency_ms, 2))})

@app.get("/internal/objects/{key}")
async def get_internal_object(key: str):
    """Direct lookup without peer recursion or cold penalty for peer synchronization."""
    data = STORE.get(key)
    if data is None:
        return Response(status_code=404)
    return Response(content=data, media_type="application/octet-stream")

@app.post("/control/reset")
async def reset_store():
    """Clear in-memory store between baseline runs."""
    global COLD
    STORE.clear()
    COLD = True
    return {"status": "cleared"}

@app.get("/health")
async def health():
    return {"ok": True}

@app.get("/stats")
async def stats():
    rss_kb = 0
    if resource:
        try:
            rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        except Exception:
            pass
    return {
        "objects": len(STORE),
        "bytes_held": sum(len(v) for v in STORE.values()),
        "rss_kb": rss_kb,
        "uptime_s": time.time() - START_TS,
    }

