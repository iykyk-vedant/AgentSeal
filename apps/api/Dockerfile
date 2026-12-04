FROM node:22.18.0-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gnupg \
    openssh-client \
    python3 \
    tar \
    xz-utils \
  && mkdir -p /usr/share/keyrings \
  && curl -fsSL https://packages.cloud.google.com/apt/doc/apt-key.gpg \
    | gpg --dearmor -o /usr/share/keyrings/cloud.google.gpg \
  && echo "deb [signed-by=/usr/share/keyrings/cloud.google.gpg] https://packages.cloud.google.com/apt cloud-sdk main" \
    > /etc/apt/sources.list.d/google-cloud-sdk.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends google-cloud-cli \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/dashboard/package.json apps/dashboard/package.json
COPY packages/billing/package.json packages/billing/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/ens/package.json packages/ens/package.json
COPY packages/hedera/package.json packages/hedera/package.json
COPY packages/policy/package.json packages/policy/package.json
COPY services/recorder/package.json services/recorder/package.json

RUN pnpm install --frozen-lockfile --filter @agentseal/api...

COPY packages packages
COPY services services
COPY apps/api apps/api
COPY fixtures fixtures

RUN pnpm --filter @agentseal/api... build \
  && sed -i 's/\r$//' /app/apps/api/docker-entrypoint.sh \
  && chmod 0755 /app/apps/api/docker-entrypoint.sh

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    AGENTSEAL_GCP_VERIFIER_PATH=/app/fixtures/m05-python-is-even/smoke_test.py

EXPOSE 3000

ENTRYPOINT ["/app/apps/api/docker-entrypoint.sh"]
