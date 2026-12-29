#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "▶ Creating kind cluster..."
kind create cluster --config "$ROOT/kind/kind-config.yaml" --wait 90s

echo "▶ Installing metrics-server (needed for real memory numbers)..."
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl patch deployment metrics-server -n kube-system --type=json \
  -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'

echo "▶ Building images locally..."
docker build -t dynocache/proxy:dev        "$ROOT/services/proxy"
docker build -t dynocache/worker:dev       "$ROOT/services/worker"
docker build -t dynocache/aps:dev          "$ROOT/services/aps-controller"
docker build -t dynocache/workload-gen:dev "$ROOT/services/workload-gen"

echo "▶ Loading images into kind (no registry needed)..."
kind load docker-image dynocache/proxy:dev        --name dynocache
kind load docker-image dynocache/worker:dev       --name dynocache
kind load docker-image dynocache/aps:dev          --name dynocache
kind load docker-image dynocache/workload-gen:dev --name dynocache

echo "▶ Applying manifests..."
kubectl apply -f "$ROOT/k8s/00-namespace.yaml"
kubectl apply -f "$ROOT/k8s/10-redis.yaml"
kubectl apply -f "$ROOT/k8s/20-worker.yaml"
kubectl apply -f "$ROOT/k8s/30-proxy.yaml"
kubectl apply -f "$ROOT/k8s/40-aps-controller-rbac.yaml"
kubectl apply -f "$ROOT/k8s/40-aps-controller.yaml"
kubectl apply -f "$ROOT/k8s/40b-aps-service.yaml"

echo "▶ Waiting for rollout..."
kubectl -n dynocache rollout status deploy/redis --timeout=120s
kubectl -n dynocache rollout status deploy/worker --timeout=120s
kubectl -n dynocache rollout status deploy/dynocache-proxy --timeout=120s
kubectl -n dynocache rollout status deploy/aps-controller --timeout=120s

echo "✅ DynoCache cluster is live. Proxy reachable at http://localhost:30080"
