#!/usr/bin/env bash
set -euo pipefail

# Run on the remote server after docker pull.
# Plesk Apache proxies HTTPS -> 127.0.0.1:1111

IMAGE="silberengel/aitherboard"
VERSION="${AITHERBOARD_VERSION:-0.1.0}"
NAME="aitherboard"

docker pull "${IMAGE}:${VERSION}"

docker rm -f "${NAME}" 2>/dev/null || true

docker run -d \
  --name "${NAME}" \
  --restart unless-stopped \
  -p 127.0.0.1:1111:80 \
  "${IMAGE}:${VERSION}"

echo "Running ${IMAGE}:${VERSION} on 127.0.0.1:1111"
curl -s "http://127.0.0.1:1111/healthz.json" || true
echo
