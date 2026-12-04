# AgentSeal dashboard

Next.js App Router dashboard for milestone M02. Authentication stays in the Fastify API; the dashboard's same-origin route handlers proxy requests and hold the opaque session token in an HttpOnly, SameSite=Lax cookie. Tenant selection is verified through `/v1/auth/me` before the tenant cookie is set.

## Local development

1. Configure and start the API with its loopback PostgreSQL database as documented in `../api/README.md` (default API URL: `http://127.0.0.1:3000`).
2. Copy `.env.example` to `.env.local` only if the API uses a different URL. Keep credentials out of browser bundles and source control.
3. Run `pnpm --filter @agentseal/dashboard dev -- --hostname 127.0.0.1 --port 3100` from the repository root.
4. Open `http://127.0.0.1:3100/sign-in` and use a provisioned organization account.

The overview shows only project data returned by the tenant-scoped API. Task, audit, approval, and credit metrics remain explicitly unavailable until their services exist. Project snapshot connection is planned for M03; this milestone does not create projects from the browser.

Run the browser acceptance suite with `pnpm test:ui`. It uses isolated, labeled browser fixtures and does not contact Neon or create live tenant data.
