# Public-pilot image: one Bun process for the OpenUI terminal (:8792) and one
# for the Realtime Kit demo API (:8791) inside the same container. Build from
# the repository root:
#
#   docker build -f examples/openui-terminal/Dockerfile -t rtk-pilot .
#   docker run -d --name rtk-pilot -p 8792:8792 \
#     -v rtk-pilot-data:/data \
#     -e LLM_API_KEY=sk-... -e ADMIN_TOKEN=change-me-long-random \
#     rtk-pilot
#
# Put TLS/reverse proxy (Caddy, nginx, Fly, Render) in front of :8792 and set
# TRUST_PROXY=1 and PUBLIC_BASE_URL=https://your.domain in the runtime env.
# See "Public pilot — release readiness" in README.md.

FROM oven/bun:1.3.5 AS build

WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY packages ./packages
COPY examples ./examples

RUN bun install --frozen-lockfile
RUN bun run example:openui:build

FROM oven/bun:1.3.5

WORKDIR /app

COPY --from=build /app ./

ENV PORT=8792 \
    RTK_URL=http://127.0.0.1:8791 \
    SHARE_DB=/data/shares.db \
    LLM_MODEL=deepseek-flash \
    LLM_THINKING=disabled

VOLUME ["/data"]
EXPOSE 8792

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:8792/api/meta').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "PORT=8791 bun examples/live-server.ts & exec bun examples/openui-terminal/server.ts"]
