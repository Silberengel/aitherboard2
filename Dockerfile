# syntax=docker/dockerfile:1
#
# Serves the built static SPA on port 80.
# Plesk Apache on the host reverse-proxies to 127.0.0.1:1111 (see deploy/plesk-apache.conf).

FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

RUN npm run build \
  && node --input-type=module -e "\
import { readFileSync, writeFileSync } from 'node:fs'; \
const version = JSON.parse(readFileSync('package.json', 'utf8')).version; \
writeFileSync( \
  'dist/healthz.json', \
  JSON.stringify({ status: 'ok', service: 'aitherboard', version }) + '\n', \
);"

FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz.json | grep -q '"status":"ok"' || exit 1
