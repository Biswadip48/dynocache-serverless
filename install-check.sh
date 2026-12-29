#!/usr/bin/env bash
# install-check.sh — verifies/install toolchain (Debian/Ubuntu host or WSL)
set -e
command -v docker  >/dev/null || { echo "Install Docker first: https://docs.docker.com/get-docker/"; exit 1; }
command -v kind    >/dev/null || { curl -Lo ./kind https://kind.sigs.k8s.io/dl/v0.23.0/kind-linux-amd64 && chmod +x ./kind && sudo mv ./kind /usr/local/bin/kind; }
command -v kubectl >/dev/null || { curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl" && chmod +x kubectl && sudo mv kubectl /usr/local/bin/; }
command -v helm    >/dev/null || curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
command -v python3 >/dev/null || { echo "Install Python 3.10+"; exit 1; }
command -v node    >/dev/null || { echo "Install Node 18+ for the frontend"; exit 1; }
echo "✅ Toolchain OK"
