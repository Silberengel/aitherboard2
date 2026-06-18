#!/usr/bin/env bash
set -euo pipefail

# Build a version-tagged image and push to Docker Hub.
# Plesk Apache on the server proxies HTTPS -> 127.0.0.1:1111 (see deploy/plesk-apache.conf).

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

IMAGE="silberengel/aitherboard"
VERSION="$(node --input-type=module -e \
  "import { readFileSync } from 'node:fs'; console.log(JSON.parse(readFileSync('package.json','utf8')).version)")"

echo "==> Building ${IMAGE}:${VERSION}"
docker build -t "${IMAGE}:${VERSION}" .

echo "==> Pushing ${IMAGE}:${VERSION}"
docker push "${IMAGE}:${VERSION}"

cat <<EOF

Published ${IMAGE}:${VERSION}

On the remote server (no compose file needed):

  export AITHERBOARD_VERSION=${VERSION}
  docker pull ${IMAGE}:${VERSION}
  docker rm -f aitherboard 2>/dev/null || true
  docker run -d --name aitherboard --restart unless-stopped \\
    -p 127.0.0.1:1111:80 ${IMAGE}:${VERSION}

Or copy scripts/docker-run.sh to the server and run:
  AITHERBOARD_VERSION=${VERSION} ./docker-run.sh

Check: curl -s http://127.0.0.1:1111/healthz.json

EOF
