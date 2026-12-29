import os, time, random, requests, numpy as np

PROXY = os.getenv("PROXY_URL", "http://dynocache-proxy:8080")
NUM_OBJECTS = int(os.getenv("NUM_OBJECTS", 500))
ZIPF_A = float(os.getenv("ZIPF_A", 1.2))
TARGET_RPS = float(os.getenv("TARGET_RPS", 20))
DURATION_S = int(os.getenv("DURATION_S", 300))
LARGE_OBJECT_FRACTION = float(os.getenv("LARGE_OBJECT_FRACTION", 0.15))

def rand_bytes(n): return os.urandom(n)

keys = [f"obj-{i}" for i in range(NUM_OBJECTS)]
sizes = [rand_bytes(2_000_000 if random.random() < LARGE_OBJECT_FRACTION else 20_000) for _ in keys]

session = requests.Session()

# seed objects once
print(f"Seeding {NUM_OBJECTS} objects into proxy...")
for k, b in zip(keys, sizes):
    try:
        session.put(f"{PROXY}/objects/{k}", data=b, timeout=10.0)
    except Exception as e:
        print(f"Seed put error {k}: {e}")

print(f"Starting workload: {TARGET_RPS} RPS for {DURATION_S}s...")
end = time.time() + DURATION_S
interval = 1.0 / TARGET_RPS
while time.time() < end:
    t_start = time.time()
    rank = np.random.zipf(ZIPF_A) % NUM_OBJECTS
    k = keys[rank]
    try:
        if random.random() < 0.8:
            session.get(f"{PROXY}/objects/{k}", timeout=5.0)
        else:
            session.put(f"{PROXY}/objects/{k}", data=rand_bytes(random.choice([20_000, 2_000_000])), timeout=5.0)
    except Exception:
        pass
    elapsed = time.time() - t_start
    sleep_time = interval - elapsed
    if sleep_time > 0:
        time.sleep(sleep_time)

print("Workload generator finished.")

