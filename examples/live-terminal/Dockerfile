FROM oven/bun:1.3.5 AS build

WORKDIR /app

COPY package.json bun.lock tsconfig.base.json ./
COPY packages ./packages
COPY examples ./examples

RUN bun install --frozen-lockfile
RUN bun run example:live:build

FROM oven/bun:1.3.5

WORKDIR /app

COPY --from=build /app ./

ENV PORT=8791
EXPOSE 8791

CMD ["bun", "examples/live-server.ts"]
