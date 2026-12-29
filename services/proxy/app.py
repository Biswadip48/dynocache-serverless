import os, time, threading, socket, zlib
from collections import defaultdict, deque
import httpx, redis
from fastapi import FastAPI, Request, Response

app = FastAPI()

REDIS_HOST = os.getenv("REDIS_HOST", "redis")
WORKER_HOST = os.getenv("WORKER_HOST", "worker")
HEADLESS_HOST = os.getenv("WORKER_HEADLESS_HOST", "worker-headless.dynocache.svc.cluster.local")
SMALL_OBJECT_THRESHOLD = int(os.getenv("SMALL_OBJECT_THRESHOLD_BYTES", 1_048_576))
HOT_THRESHOLD_RPM = int(os.getenv("HOT_THRESHOLD_RPM", 100))
COST_THETA = float(os.getenv("COST_THETA_REQ_PER_SEC", 86))

MODE = "dynocache"   # "tier1_only" | "tier2_static" | "dynocache"  — set via /control/mode

r = redis.Redis(host=REDIS_HOST, port=6379, decode_responses=False)
worker_client = httpx.Client(timeout=5.0)

# --- live counters the dashboard actually reads ---
COUNTS = {"tier1": 0, "tier2": 0}
LATENCIES = deque(maxlen=2000)
ACCESS_LOG: dict[str, deque] = defaultdict(lambda: deque(maxlen=200))  # per-object timestamps
TIER2_SIZES: dict[str, int] = {}  # key -> object size in bytes for Tier-2 working set
WSS_EMA = 0.0
ALPHA_WSS = 0.3
LOCK = threading.Lock()

def get_worker_url_for_key(key: str) -> str:
    """Consistent hashing: routes key to a specific worker pod when headless service is available,
    falling back to standard service ClusterIP."""
    for host in [HEADLESS_HOST, "worker-headless"]:
        try:
            _, _, ips = socket.gethostbyname_ex(host)
            if ips:
                sorted_ips = sorted(ips)
                idx = zlib.crc32(key.encode("utf-8")) % len(sorted_ips)
                return f"http://{sorted_ips[idx]}:9000"
        except Exception:
            continue
    return f"http://{WORKER_HOST}:9000"

def get_all_worker_urls() -> list[str]:
    """Retrieve URLs of all worker pods for broadcast operations (e.g. reset)."""
    urls = []
    for host in [HEADLESS_HOST, "worker-headless"]:
        try:
            _, _, ips = socket.gethostbyname_ex(host)
            if ips:
                urls = [f"http://{ip}:9000" for ip in ips]
                break
        except Exception:
            continue
    if not urls:
        urls = [f"http://{WORKER_HOST}:9000"]
    return urls

def reset_counters():
    """Flush all in-memory state between baseline runs."""
    global WSS_EMA
    with LOCK:
        COUNTS["tier1"] = 0
        COUNTS["tier2"] = 0
        LATENCIES.clear()
        ACCESS_LOG.clear()
        TIER2_SIZES.clear()
        WSS_EMA = 0.0

    # Also signal worker pool to clear their in-memory stores
    for url in get_all_worker_urls():
        try:
            worker_client.post(f"{url}/control/reset", timeout=1.5)
        except Exception:
            pass

def record_access(key: str):
    now = time.time()
    with LOCK:
        ACCESS_LOG[key].append(now)

def is_hot(key: str) -> bool:
    now = time.time()
    with LOCK:
        log = ACCESS_LOG.get(key)
        if not log:
            return False
        recent = [t for t in log if now - t <= 60]
    return len(recent) >= HOT_THRESHOLD_RPM

def object_req_rate(key: str) -> float:
    now = time.time()
    with LOCK:
        log = ACCESS_LOG.get(key)
        if not log:
            return 0.0
        recent = [t for t in log if now - t <= 10]
    return len(recent) / 10.0

@app.put("/objects/{key}")
async def put_object(key: str, request: Request):
    global WSS_EMA
    body = await request.body()
    size = len(body)
    t0 = time.time()
    record_access(key)

    if MODE == "tier1_only":
        route_tier1 = True
    elif MODE == "tier2_static":
        route_tier1 = False
    else:  # dynocache
        # DynoCache policy: small objects OR hot objects go to Tier-1 Redis;
        # large cold objects go to Tier-2 worker pool
        route_tier1 = (size < SMALL_OBJECT_THRESHOLD) or is_hot(key)

    if route_tier1:
        try:
            r.set(key, body)
        except Exception as e:
            return Response(content=f"Redis error: {e}", status_code=502)
        with LOCK:
            COUNTS["tier1"] += 1
            TIER2_SIZES.pop(key, None)
            current_wss = sum(TIER2_SIZES.values())
            WSS_EMA = ALPHA_WSS * current_wss + (1 - ALPHA_WSS) * WSS_EMA
    else:
        worker_url = get_worker_url_for_key(key)
        try:
            resp = worker_client.put(f"{worker_url}/objects/{key}", content=body)
            if resp.status_code >= 400:
                return Response(content=resp.content, status_code=resp.status_code)
        except Exception as e:
            return Response(content=f"Worker error: {e}", status_code=502)
        with LOCK:
            COUNTS["tier2"] += 1
            TIER2_SIZES[key] = size
            current_wss = sum(TIER2_SIZES.values())
            WSS_EMA = ALPHA_WSS * current_wss + (1 - ALPHA_WSS) * WSS_EMA

    latency_ms = (time.time() - t0) * 1000
    with LOCK:
        LATENCIES.append(latency_ms)
    return {"tier": "tier1" if route_tier1 else "tier2", "latency_ms": latency_ms, "size": size}

@app.get("/objects/{key}")
async def get_object(key: str):
    global WSS_EMA
    t0 = time.time()
    record_access(key)
    hot = is_hot(key)

    if MODE == "tier1_only":
        # Pure Tier-1: strictly Redis
        try:
            data = r.get(key)
        except Exception:
            data = None
        if data is None:
            return Response(status_code=404)
        tier = "tier1"
        with LOCK:
            COUNTS["tier1"] += 1

    elif MODE == "tier2_static":
        # Pure Tier-2: strictly Worker pool
        worker_url = get_worker_url_for_key(key)
        try:
            resp = worker_client.get(f"{worker_url}/objects/{key}")
        except Exception:
            return Response(status_code=502)
        if resp.status_code != 200:
            return Response(status_code=404)
        data = resp.content
        tier = "tier2"
        with LOCK:
            COUNTS["tier2"] += 1

    else:  # dynocache
        # DynoCache: Adaptive tiered access
        # 1. Check Tier-1 (Redis)
        try:
            data = r.get(key)
        except Exception:
            data = None

        if data is not None:
            tier = "tier1"
            with LOCK:
                COUNTS["tier1"] += 1
        else:
            # 2. Redis miss: Query Tier-2 (Worker pool)
            worker_url = get_worker_url_for_key(key)
            try:
                resp = worker_client.get(f"{worker_url}/objects/{key}")
            except Exception:
                return Response(status_code=502)
            if resp.status_code != 200:
                return Response(status_code=404)
            data = resp.content
            tier = "tier2"
            with LOCK:
                COUNTS["tier2"] += 1

            # Cost-aware / hotness promotion:
            # If the large object in Tier-2 is hot (>= HOT_THRESHOLD_RPM)
            # or request rate in last 10s >= COST_THETA/10.0 (8.6 req/s), promote to Tier-1 Redis!
            should_promote = hot or (object_req_rate(key) >= (COST_THETA / 10.0))
            if should_promote:
                try:
                    r.set(key, data)
                except Exception:
                    pass
                with LOCK:
                    TIER2_SIZES.pop(key, None)
                    current_wss = sum(TIER2_SIZES.values())
                    WSS_EMA = ALPHA_WSS * current_wss + (1 - ALPHA_WSS) * WSS_EMA

    latency_ms = (time.time() - t0) * 1000
    with LOCK:
        LATENCIES.append(latency_ms)
    return Response(content=data, media_type="application/octet-stream",
                     headers={"X-Tier": tier, "X-Latency-Ms": str(round(latency_ms, 2))})

@app.post("/control/mode")
async def set_mode(payload: dict):
    global MODE
    MODE = payload.get("mode", "dynocache")
    return {"mode": MODE}

@app.post("/control/reset-counters")
async def reset_counters_endpoint():
    """Flush in-memory counters/latencies/WSS between baseline runs."""
    reset_counters()
    return {"status": "counters reset"}

@app.get("/internal/wss")
async def internal_wss():
    """Polled by the Adaptive Pool Scaler."""
    with LOCK:
        return {"wss_bytes": WSS_EMA, "tier2_requests": COUNTS["tier2"]}

@app.get("/metrics")
async def metrics():
    with LOCK:
        total = COUNTS["tier1"] + COUNTS["tier2"] or 1
        p50 = sorted(LATENCIES)[len(LATENCIES)//2] if LATENCIES else 0
        p95 = sorted(LATENCIES)[int(len(LATENCIES)*0.95)-1] if LATENCIES else 0
        return {
            "mode": MODE,
            "tier1_count": COUNTS["tier1"],
            "tier2_count": COUNTS["tier2"],
            "tier1_pct": round(100*COUNTS["tier1"]/total, 2),
            "tier2_pct": round(100*COUNTS["tier2"]/total, 2),
            "wss_ema_bytes": WSS_EMA,
            "p50_latency_ms": round(p50, 2),
            "p95_latency_ms": round(p95, 2),
        }

