# Ask Jev operations dashboard

Start with Node 24 or newer:

```sh
npm run dashboard
# Or choose an unused port:
npm run dashboard -- --port 4318
```

Open the exact `http://127.0.0.1:<port>` address printed by the command. Keep the process running. If production authentication fails, refresh once; if it persists, run `npx wrangler login` and refresh. No new API key is needed.

## Data sources

**Production** reads the configured deployed D1 database over Cloudflare's API. The local server obtains the existing Wrangler token in memory and sends it only to Cloudflare. It queries fixed, parameterized SELECT statements. The browser receives records and nonsecret authorization metadata, never the Wrangler token or encrypted X token payload.

**Private tests** opens the existing `.wrangler/live-preview` SQLite database in read-only mode. These are recorded real Gemini/Jev calls against fixture X conversations. Opening the dashboard does not run another model test. If no database exists, the dashboard explains how to create one using `npm run preview:live`, which incurs model charges.

Request totals and status counts cover all recorded time. Monthly spending uses the UTC calendar month. Search matches question text, request ID, or requester ID. Results paginate in groups of 25. Select a request for the saved context, prepared questions, evaluation probabilities, reply, errors, individual paid attempts, and raw checkpoints. These checkpoints show completed stages, not a distributed trace with per-stage durations. Queue attempt counts can be zero for a private test that invokes the workflow directly.

## Accounting and visibility

- Committed spending includes the monthly hosting allocation plus reconciled amounts or full outstanding reservations. Pending reservations are a subset of committed spending, not an additional charge.
- Production and private tests have separate ledgers. The dashboard does not combine them into an account-wide spending limit.
- Private tests record estimates for fixture X reads, even though no paid X lookup occurs. The hosting allowance is a budget allocation, not an observed invoice.
- Configuration controls come from `wrangler.jsonc` as read at dashboard startup. They are not fetched from the deployed Worker. Restart after editing configuration.
- Authorization state is stored D1 metadata, not a live X connectivity check. No credentials are displayed.
- There are no live X balance, queue depth, provider invoice, or latency metrics here. Links open the corresponding provider consoles; Worker logs and AI Gateway telemetry remain there.
- No alerts, retry buttons, publishing controls, or deployment changes are implemented. Production event delivery and public reply behavior still require separate end-to-end validation.

Each production refresh performs database reads and may contribute to Cloudflare usage. Manual refresh is the default. Optional auto-refresh runs every 30 seconds while the page is visible. Failures are shown explicitly; previously loaded values may remain visible with a stale-data label.

## Local access boundary

The server listens only on `127.0.0.1`, requires the exact loopback Host, rejects foreign origins and cross-site browser requests, serves no CORS headers, and accepts GET only. It exposes only three static assets and fixed data endpoints. CSP disallows inline scripts, external resources, framing, and form submission. Conversation and model strings are HTML-escaped before rendering. Responses are not cached.

This is local access protection, not a multi-user authentication system: other processes or users with access to this computer can read the local dashboard. Do not expose it through a tunnel or reverse proxy without adding an authenticated access layer. No public Worker administration route is deployed.

Implementation: `scripts/dashboard.ts` handles the local HTTP server and adapters; `scripts/dashboard-data.ts` owns read-only queries; `scripts/dashboard-http.ts` defines browser access restrictions; `dashboard/` contains the UI. `tests/dashboard.test.ts` exercises SQL filtering, pagination, accounting, secret exclusion, malformed records, and origin/host restrictions.
