# Datamatic web app

`datamatic-frontend` is the web app for Datamatic, the company's internal operations
assistant. Since DM-01 it holds only what Datamatic uses today:

- `/login`: company sign-in (DM-04). The button hands the browser to the company's OpenID
  Connect issuer, which asks for the password and then the authenticator code; there is no
  password field, self-registration or account picker here. It also has a **Check connection**
  action that reports whether Datamatic's service is reachable (liveness in standalone mode,
  readiness in data mode; see Configuration);
- `/today`: the signed-in Today, showing only the outlets the employee's grants allow;
- same-origin route handlers under `app/api/`: sign-in, callback, session, sign-out, liveness,
  readiness and a small allowlisted proxy.

Everything inherited from the coding assistant this copy started as (chat, repositories,
plugins, voice, API keys, registration) is unrouted and unreachable. See `legacy/README.md`.

Product name and storage keys live in `lib/brand.ts`; the cookie names, backend address and
web origin live in `lib/server/session-config.ts`.

## How it talks to the API

The browser only ever talks to this app's own origin:

| Browser calls | Route handler | Calls on the API |
|---|---|---|
| `GET /api/health/live` | `app/api/health/live/route.ts` | `GET /health/live` |
| `GET /api/health/ready` | `app/api/health/ready/route.ts` | `GET /health/ready` (data mode only; otherwise a 404 that calls nothing) |
| `POST /api/auth/login` (form) | `app/api/auth/login/route.ts` | `POST /api/v1/auth/sign-in`, then a 303 to the issuer |
| `GET /api/auth/callback` | `app/api/auth/callback/route.ts` | `POST /api/v1/auth/callback` (server-side code exchange) |
| `GET /api/auth/session` | `app/api/auth/session/route.ts` | `GET /api/v1/me` |
| `POST /api/auth/logout` | `app/api/auth/logout/route.ts` | `POST /api/v1/auth/sign-out` |
| `GET /api/backend/outlets`, `.../today`, `.../today/evidence`; `GET`/`POST .../admin/employees/{id}/grants`, `POST .../status` | `app/api/backend/[...path]/route.ts` | the same paths under `/api/v1` |

The proxy forwards only the calls listed in `lib/server/proxy-policy.ts` (methods, UUIDs and
query keys checked); anything else gets a typed 404 without reaching the API. It never forwards
cookies: the opaque session travels to the API in a header, and writes also need the same
origin and the CSRF token from `/api/auth/session`. Every private reply is
`Cache-Control: no-store, private` with `Vary: Cookie`. Every failure is a bounded, typed reply
(`{status: "error", code, message}`) with no host, port or upstream text in it.

### Sessions (DM-04)

- The only browser credential is `__Host-datamatic_session`: opaque, HttpOnly, Secure,
  SameSite=Strict, host-only, no persistent expiry. A short-lived `__Host-datamatic_signin`
  cookie (Lax, 10 minutes) binds one sign-in to its callback and is cleared at the callback.
  Provider tokens never reach the browser, a URL or a response.
- PKCE S256, one-time state and nonce, issuer, audience, expiry and MFA assurance are checked by
  the API, which binds the issuer and subject to a pre-provisioned, active employee.
- Idle and absolute expiry, rotation and revocation are the API's. A rotated token arrives in a
  response header and becomes the cookie; a 401 clears it. Writes are never replayed.
- `CompanySessionBoundary` revalidates on focus, visibility, history restoration, coming back
  online and other tabs' notices (`BroadcastChannel`). On an access change it clears the URL's
  outlet, filters and open evidence and remounts Today; on expiry or sign-out every tab leaves
  for `/login`.
- DM-04A privacy mask (`lib/auth/privacy-mask.ts`): going offline, a check that gets no answer,
  or the page being hidden, frozen or cached (`visibilitychange` to hidden, `freeze`, `pagehide`)
  masks the page synchronously. Every child of `<body>` except the mask becomes `display:none`, so
  figures, open evidence (a portal), their accessible text and anything kept in the DOM are
  covered. A restored page (`pageshow` from the back/forward cache) starts masked. Only a check that
  started after the last mask, answered "signed in", while visible and online, lifts it; a failed
  check keeps it ("Check again"). Unchanged access brings the view back as it was; changed access
  remounts it before the mask lifts; signed out leaves for `/login`.

A reachable service is **not** a signed-in session. The connection check says only whether
the API answered: checking, reachable, can't be reached right now, or reachable again after an
outage. It never names a dependency or a cause. Repeat activations while a check runs are
ignored, a late answer from a superseded check is dropped, and keyboard focus stays on the
button. The API's metrics are never reachable through this app: no route, rewrite or proxy
entry leads to them.

### The API contract

The API owns its contract. `contracts/datamatic-api.json` is a pinned copy of the API's
OpenAPI document, with its checksum in `contracts/datamatic-api.json.sha256`.
`lib/api/generated/datamatic-api.ts` is generated from it by `openapi-typescript` (pinned in
`package.json`) and used through `openapi-fetch` in `lib/api/health.ts`. Never edit the
generated file by hand: `check` regenerates it and fails if anything differs.

DM-03 adds a second, separate pin: `contracts/datamatic-preview-api.json` (the backend's local
preview harness) and `lib/api/generated/datamatic-preview-api.ts`. `check` verifies both; take a
new export with `contract --sync-preview <backend>\contracts\openapi\datamatic-preview-api.json`,
and `contract --against ..\datamatic-backend` compares both pins with the backend checkout.

## Build workspace

Commands never run Next.js, TypeScript or tests inside this folder. The copy still holds
inherited private files (dotenv files and build state) that tools here would load
automatically. `scripts/datamatic.mjs` mirrors an **allowlist** of source into a separate
build workspace (default `..\datamatic-build\frontend`). It refuses links and private files,
and records a fingerprint. Every command re-syncs and verifies the workspace first. `build`
records which allowlisted source it built (`.next/datamatic-source.json`), and `start`
refuses a build that no longer matches the copy.

Builds, checks and the running app go through `scripts/egress-guard.cjs`: the only network
connection allowed is to the API's loopback port.

## Commands (PowerShell, from this folder)

Needs Node 24 and pnpm 11.9.0 (`packageManager` in `package.json`). Use pnpm only; there is no
npm lockfile.

```powershell
# Once: install locked dependencies into the workspace (cache first; the registry is used
# only for packages pnpm-lock.yaml declares).
node scripts/datamatic.mjs install --cold
# Again, with no network at all, to prove the lock and cache are enough:
node scripts/datamatic.mjs install --cold --offline

# Contract: check the pinned copy, or take a new export from the backend.
node scripts/datamatic.mjs contract
node scripts/datamatic.mjs contract --sync ..\datamatic-backend\contracts\openapi\datamatic-api.json

# Checks: contract + generated types, tsc, ESLint, Vitest (offline).
node scripts/datamatic.mjs check

# Production build, then start it against a running API.
node scripts/datamatic.mjs build
$env:DATAMATIC_BACKEND_URL = "http://127.0.0.1:8100"
node scripts/datamatic.mjs start --port 3100   # http://127.0.0.1:3100
```

Start the API first, from `..\datamatic-backend`: `python scripts\datamatic.py start --port 8100`.

The `pnpm` scripts in `package.json` are for use inside the build workspace only.

### Paired smoke test

Runs this production build against the real API, both started by the test on fresh loopback
ports, and drives them with the browser revision the locked Playwright expects. Needs both
workspaces installed (`install` here and in `..\datamatic-backend`) and a current `build`.
Nothing else may be running; the test never uses an existing service.

```powershell
# Setup only: put the browser revision the lock expects into ..\datamatic-build\playwright-browsers.
node scripts/datamatic.mjs browser --check     # reports; exit 3 when it is missing
node scripts/datamatic.mjs browser             # downloads that revision from Playwright's CDN

# Contract against the backend checkout (the frontend's own checks use only the pinned copy).
node scripts/datamatic.mjs contract --against ..\datamatic-backend

# The test. Evidence (results.json, logs, screenshots, contact sheet) goes to
# ..\datamatic-build\evidence\smoke-<time>, never into source.
node scripts/datamatic.mjs smoke --backend-root ..\datamatic-backend
```

Exit codes: `0` PASS, `1` FAIL, `3` BLOCKED (the expected browser is not installed; the checks
that need no browser still run), `2` a missing precondition. Optional flags:
`--backend-workspace DIR`, `--browsers DIR`, `--out DIR`. `--browser-executable EXE` runs with
another browser; every result from it is labelled FALLBACK and never counts as the real run.
The test never reads `DM_CHROME`.

`check --standalone` skips the cross-copy tests even when `..\datamatic-backend` exists.

### Data-mode smoke test (DM-02)

```powershell
node scripts/datamatic.mjs data-smoke --backend-root ..\datamatic-backend
```

Needs the local Docker engine and the backend's images (`python scripts\datamatic.py stack image`
in the backend). It starts one run-owned stack (API, PostgreSQL 18 + pgvector, Prometheus,
Grafana) through the backend's `stack` commands, serves this production build with
`DATAMATIC_HEALTH_CHECK=ready`, and drives fresh browsers at 1440 and 390 px through a database
outage and recovery (same API process, new request ID, no reload), a monitoring outage, and an
API outage. It checks Prometheus queries, the authenticated Grafana dashboard, synthetic
markers, isolation and traffic, then removes the run. Evidence goes to
`..\datamatic-build\evidence\data-smoke-<time>`. Exit codes as above.

### Today preview (DM-03, Sample data)

Today's screens (`components/today`, `lib/today`) take their data source as a prop. Since DM-04
the normal application renders them signed in, through the real permission path
(`lib/today/signed-in-source.ts`); signed-out `/today` goes to `/login`.

The preview is a **separate build**. Files named `*.preview.tsx` / `*.preview.ts` are routes only
when `DATAMATIC_PREVIEW_BUILD=1` is set at build time (`preview-build`, into `.next-preview`):
`app/preview/today/page.preview.tsx` and the allowlisted proxy
`app/api/v1/preview/[...path]/route.preview.ts`. The normal `build` routes neither, so there is
no switch, header or setting that could turn the preview on in it. All data comes from the
backend's synthetic harness (`preview_datamatic`); this app holds none.

Open the working preview (one command, after `preview-build`; both servers on fresh
loopback ports this run owns, stopped with Ctrl+C):

```powershell
node scripts/datamatic.mjs preview-build
node scripts/datamatic.mjs preview --backend-root ..\datamatic-backend --open
```

The automated journey (calculation, PO evidence, missing supplier message, owner filter, focus
return, denied outlet, delayed reply, stale/malformed/offline recovery; 5 widths in both themes,
keyboard, 200% zoom, reduced motion, long labels, contrast, touch targets, build size and lab
timings; it also starts the normal build against the same harness to prove it fails closed):

```powershell
node scripts/datamatic.mjs build
node scripts/datamatic.mjs preview-build
node scripts/datamatic.mjs preview-journey --backend-root ..\datamatic-backend
```

Evidence (screenshots, `results.json`, `contact-sheet.png`) goes to
`..\datamatic-build\evidence\dm03-preview-<time>`; server logs stay in
`..\datamatic-build\dm03-runs\<time>` and are not evidence. Exit codes as above.

### Identity journey (DM-04)

```powershell
node scripts/datamatic.mjs build
node scripts/datamatic.mjs identity-journey --backend-root ..\datamatic-backend
```

Needs the local Docker engine and the backend's images. It starts one run-owned stack with the
disposable local issuer (`stack up --identity --short-sessions`: Keycloak over HTTPS with a
run-owned CA, synthetic employees with TOTP), serves this build behind a run-owned HTTPS front
on `https://localhost:<port>`, and drives the locked headless shell (fresh profile, trusting only
the run's certificate) through real MFA sign-in, refused sign-ins, callback replay, CSRF, a
mid-read outlet transfer across two tabs, Back, refresh, old URLs, caches, pooled connections,
grant removal, disablement, rotation, logout, idle expiry, issuer and database outages, and a
redaction scan. DM-04A adds the privacy-mask checks (`DM-04A.M*`, reported apart): offline in
two tabs, a transfer while offline, a delayed answer after reconnecting, a late answer to an
older check, a failed recheck and retry with evidence kept open, and hidden, `pagehide`,
`freeze` and back/forward-cache restoration. The locked headless shell keeps every page visible
and fires no `freeze`/`resume` for the DevTools lifecycle command, so those are driven by
synthetic events and labelled as such. It then removes the run. Evidence goes to
`..\datamatic-build\evidence\identity-journey-<time>`; no issuer page is ever captured.

### Setup and the onboarding journey (DM-05)

`/setup` is a resumable wizard (Organisation, People and access, Source mappings, Connections,
Review) for people whose access includes part of it; Today stays the home page and shows a Setup
link only to them. A designated first administrator's *setup* session sees only the one-time
claim. Everything shown comes from `/api/v1/setup/*` through the business proxy (typed calls,
CSRF on writes, a 40 KB limit for the mapping file only); a change is reported saved only after
the API's 200. Consequential changes are confirmed in a dialog naming what, where and a reason.
The step is in the URL; drafts, filters and focus survive a failed save and a retry, and a new
access generation remounts Setup from nothing. Going offline masks the page at once (DM-04A).

```powershell
node scripts/datamatic.mjs build
node scripts/datamatic.mjs onboarding-journey --backend-root ..\datamatic-backend
```

The journey starts `stack up --identity --onboarding` (an empty installation, people without
grants, the synthetic credential store), designates the first administrator with the operator
command, races two claims, builds the organisation, grants and mappings through Setup, configures,
expires, renews and revokes channels (a delayed check after a revocation stays stale), checks
manager, IT and steward limits through the UI and the API, transfers a manager while offline,
and captures 360, 390, 768, 1024 and 1440 px in both themes with desktop and mobile contact
sheets, accessibility probes, bundle sizes and timings. It then removes the run. Evidence goes to
`..\datamatic-build\evidence\onboarding-journey-<time>`; no issuer page is ever captured.

### Workflow health and the workflow journey (DM-05A)

`/connections/workflow-health` shows whether workflows run, what waits, what stopped and why, and
which accounts may be used. It needs `workflow.health.view`; replaying a message needs
`workflow.job.replay` as well. The page reads when it opens, when you return to it and on Refresh,
never on a timer, because a read keeps a session alive. A figure that could not be read again is
marked as old. It is never shown as zero.

```powershell
node scripts/datamatic.mjs workflow-journey --backend-root ..\datamatic-backend
```

One command from source: it builds this app and the backend images, installs a private n8n twice
and drives the three real workflows against a simulated provider, through duplicates, lost and
late answers, an engine outage, killed workers, exhausted retries, replays and lost permissions.
It then removes both runs. Evidence goes to `..\datamatic-build\evidence\workflow-journey-<time>`.
No real provider is contacted, and passing says nothing about one.

### Running the real app by hand

```powershell
node scripts/datamatic.mjs build
node scripts/datamatic.mjs app --backend-root ..\datamatic-backend --open
node scripts/datamatic.mjs app --stop                # from another terminal, or Ctrl+C
```

`app` keeps the real app running for a person to use: the production build behind a run-owned
HTTPS front, the API, PostgreSQL and the local issuer, started by `stack up --identity
--onboarding --interactive`. The installation starts empty and `dm-first-admin` is designated
for 60 minutes (`app --designate` repeats it). Each synthetic person has a one-time password on
the run's private sign-in sheet (its path is printed; the launcher never reads or prints a
password) and enrols their own authenticator on the issuer's pages. The browser warns once for
the app and once for the sign-in page, because the run uses its own certificate. After Setup has
created the outlets, `app --fixtures samples` and `app --fixtures today` load synthetic source
lines and Today records. `app --stop` removes the run, its credentials and the sheet.

### Configuration

| Variable | Read by | Default |
|---|---|---|
| `DATAMATIC_BACKEND_URL` | route handlers (server only), given to `start` | `http://127.0.0.1:8100` |
| `DATAMATIC_HEALTH_CHECK` | auth layout and `/api/health/ready` (server only), given to `start` | `live` (standalone); `ready` for data mode |
| `DATAMATIC_WEB_ORIGIN` | the same-origin check on sign-in, sign-out and proxy writes (server only), given to `start` | unset → the request's own origin. Set it behind a TLS front, where the app sees plain HTTP; `start` accepts only `https://localhost:<port>`. The `__Host-` cookies need HTTPS. |

Configuration comes from the process environment. The workspace never contains a dotenv
file, and `build` refuses to run if one appears. The DM-00 provider settings
(`NEXT_PUBLIC_DATAMATIC_SIGN_IN_PROVIDERS`, the Firebase and Microsoft keys) are no longer read by
any active route. Browser storage keys are prefixed `datamatic-`; only the theme is stored.

## Tests

`tests/` runs under Vitest in the workspace. `check` points the cross-copy contract tests at
`..\datamatic-backend` when that copy is present, and reports whether they ran.

| File | Covers |
|---|---|
| `dm01-proxy-and-health.test.ts` | proxy allowlist, query validation, session header, CSRF on writes, no-store, health route, typed client, pinned contract |
| `dm01-shell.test.tsx` | active routes, import graph, protected shell, password toggle contrast, workspace, network guard |
| `dm04-company-sign-in.test.tsx` | sign-in page, login, callback, session and logout routes, session helpers, signed-in source, controller phases |
| `dm04a-privacy-mask.test.tsx` | the mask's reveal rules and epochs, the detailed session check, the mask's fixed words and styles, the boundary's listeners, evidence kept open while masked |
| `session-contract.test.ts`, `brand.test.tsx` | cookie names, legacy cookies refused, no refresh route, branding |

DM-04 removed `dm01-refresh.test.ts` and `sign-in.test.tsx` with the password, Firebase and
refresh paths they tested; their lasting rules (old cookies refused, bounded failures, no write
replay) are asserted again in `dm04-company-sign-in.test.tsx` and `session-contract.test.ts`.
Tests that replace `fetch` say so in their names. The real end-to-end run against
a real API process is the paired smoke test above (`scripts/smoke/`), not this suite;
`dm01a-smoke.test.ts` covers its helpers.
