# Bybit P2P Bot

A production-oriented TypeScript application for secure Bybit P2P operations. It includes a React dashboard, Express API, PostgreSQL persistence, signed Bybit API support, authentication, audit tables, health checks, Docker deployment, and strict confirmation-oriented operation boundaries.

## Safety Model

- Live P2P ad updates and automatic repricing are disabled at startup. An administrator must enable LIVE mode, then separately enable automatic repricing for the verified target advertisement.
- A persistent emergency STOP blocks live ad updates. Restarting the server always disarms LIVE mode.
- The bot does not automate P2P payments, order completion, asset release, withdrawals, or transfers.
- All operation records are persisted with a unique idempotency key.
- Credentials stay server-side and are never returned to the frontend.
- Unknown Bybit responses are never treated as success.
- The public Bybit connectivity probe is available without private credentials.
- Private API credentials require the appropriate Bybit API permissions.

## Requirements

- Node.js 24+
- PostgreSQL 17+
- Docker optional

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `JWT_SECRET` to at least 32 random characters.
3. Set `ADMIN_PASSWORD` to a strong password.
4. Set `DATABASE_URL` to `postgresql://bybit_app:URL_ENCODED_APP_PASSWORD@localhost:5432/bybit_p2p`. URL-encode any special characters in the password; do not commit `.env`.
5. Optionally set `BYBIT_API_KEY` and `BYBIT_API_SECRET`.
6. Install and run:

```powers
npm.cmd install
npm.cmd run dev
```

Open `http://localhost:5173`.

## P2P ad price monitoring

The P2P integration supports BTC/NGN and USDT/NGN. It reads online competitor ads, your own ads, own-ad details, and configured payment methods using Bybit's documented P2P endpoints: [online ads](https://bybit-exchange.github.io/docs/p2p/ad/online-ad-list), [my ads](https://bybit-exchange.github.io/docs/p2p/ad/ad-list), [ad details](https://bybit-exchange.github.io/docs/p2p/ad/ad-detail), [payment methods](https://bybit-exchange.github.io/docs/p2p/user/user-payment), and [ad updates](https://bybit-exchange.github.io/docs/p2p/ad/update-list-ad). It proposes changes only for online fixed-price (`priceType=0`) ads. It selects the best price among online Verified Advertisers (`VA`) with overlapping payment methods and compatible trade limits; sellers match the lowest eligible seller and buyers match the highest eligible buyer. It sorts candidates itself rather than relying on Bybit response order.

The scanner reads online competitor ads and your own ads, then filters competitors by overlapping payment methods, compatible trade limits, and Verified Advertiser status. It targets the best matching market price exactly, without requiring per-ad reference prices, margins, offsets, or completion-stat settings. Matching a competitor's price does not guarantee first placement when ads have equal prices.

Own-ad retrieval uses Bybit's `POST /v5/p2p/item/personal/list` endpoint. The signed request uses the exact JSON body, a local millisecond timestamp, and a 5,000 ms receive window, as specified by Bybit's [integration guidance](https://bybit-exchange.github.io/docs/v5/guide). This integration uses HMAC-SHA256 and requires a system-generated HMAC key, not an RSA key. Retrieval failures are logged and surfaced with a category and the Bybit error code/message; logs include request timing and rate-limit details but never request bodies, API keys, secrets, or signatures. For code `10005`, check the API key's FiatP2P Advertising permission; for `10010`, check the server's outbound public IP against the key whitelist; for `10002`, synchronize the host clock with NTP; for `10001`, check the endpoint parameters. Network errors and timeouts are reported separately and safe read requests use bounded retries.

Automatic scanning defaults to every 500 ms (change through `P2P_SCAN_INTERVAL_MS` or the dashboard; 0.5–300 seconds) and starts automatically when the server boots with `P2P_AUTO_SCAN=true`. Each P2P request is paced at 250 ms (at most four starts/second), below Bybit's documented P2P endpoint limits; scans never overlap (the scheduler skips a cycle while a previous one is running, and a Redis distributed scan lock prevents multiple instances from scanning simultaneously). By default (`P2P_SCAN_TARGET_MARKET_ONLY=true`) the scanner polls only the configured target advertisement's asset (and side, when known) each cycle, so an optimised cycle performs 2–4 requests. The configured 500 ms is therefore a target cadence, not a guarantee: the effective cycle time is also bounded by API latency, pagination, and the 250 ms pacing, and the dashboard shows the measured real frequency as `Actual scan frequency`. Market data is cached for 500 ms by default (`REDIS_MARKET_DATA_TTL_SEC` accepts fractional seconds). Transient read failures use bounded exponential backoff with a short retry delay; ad writes are not blindly retried.

`P2P_AUTO_SCAN=false` disables scheduled scans and automatic repricing. A price delta greater than `P2P_LARGE_CHANGE_THRESHOLD_NGN` (default ₦600) is flagged in the dashboard and server logs. The dashboard records scan duration, API latency, update duration, update counts, failures, and rate-limit warnings.

### Deliberate live advertisement updates

Live mode is DRY-RUN by default and resets to DRY-RUN whenever the server starts. To make live mode eligible, configure `P2P_LIVE_MIN_PRICE_NGN`, `P2P_LIVE_MAX_PRICE_NGN`, and a `P2P_LIVE_MAX_CHANGE_NGN` large enough for realistic market moves (NGN prices in the millions need a large cap; the default is ₦600 but ₦100,000 is a safer starting point for BTC/NGN). Restart the server after changing these values.

To let the bot resume LIVE automatic repricing by itself after a VPS/application restart, set `P2P_RESUME_AUTO_REPRICING=true`. DRY-RUN remains the default; with the flag off the bot still boots into DRY-RUN and you re-enable LIVE/Auto once after each restart. The flag never overrides an emergency STOP (the latch survives a restart and is only cleared by an explicit re-enable).

The admin dashboard's **Enable LIVE** control verifies the signed `/v5/user/query-api` response, requires a read-write API key with only the `FiatP2P: Advertising` permission, rejects P2P order and Wallet permissions, and checks authenticated access to the P2P own-ad and payment-list endpoints. The key must be restricted to the server IP where supported. Never grant withdrawal, transfer, P2P-order, or unrelated permissions to this key. `BYBIT_TESTNET=true` selects the testnet unless `BYBIT_BASE_URL` overrides it; confirm the configured hostname and environment before enabling LIVE.

Automatic repricing only runs after LIVE and Auto are separately enabled and only for the verified target advertisement. No per-ad reference price, margin, or repricing settings are required. The bot matches the best compatible price exactly in both directions. It does not estimate or protect profit; set your own trade economics and global live price boundaries before enabling it. A new leader or a leader price change is detected and logged each cycle, and no-op updates are suppressed when prices already match. Before each update, the server fetches current ad details and rechecks proposal freshness, target ID, asset, NGN currency, direction, online/fixed-price status, current price, ad limits, configured global price boundaries, maximum movement, relative deviation, update pacing, and API permissions. It preserves the ad's existing quantity, limits, payment methods, preferences, and payment period. Updates are not reported as successful until Bybit confirms the resulting ad price; failed or uncertain writes are not blindly retried. All attempts, outcomes, sanitized Bybit responses, and failures are written to `audit_events`. If a request times out or persistence fails, inspect the ad on Bybit before taking further action.

The scanner's 5-second default is a polling delay, not a guarantee that every scan completes within five seconds. The client globally paces P2P requests at 250 ms (at most four request starts/second), reads Bybit's `X-Bapi-Limit*` response headers, delays after an exhausted limit, and backs off on transient/rate-limit errors. Bybit's current [general rate-limit rules](https://bybit-exchange.github.io/docs/v5/rate-limit) describe per-IP and per-UID/endpoint limits, but the public table does not list P2P endpoints separately. Therefore this request pacing is conservative relative to the general documented limits, but the exact P2P-specific ceiling must be confirmed from the response headers or Bybit before relying on a particular scan cadence. There is no application daily update cap. Updates remain paced to at most one per ad per minute by default and are also subject to Bybit's own rate limits; use Bybit's [advertisement update documentation](https://bybit-exchange.github.io/docs/p2p/ad/update-list-ad) for the current supported request shape.

The emergency **STOP** button disarms live updates and latches the stop until an administrator explicitly re-enables LIVE after permission verification. It cannot cancel a Bybit request already in flight. This deployment should run as one application instance; mode and stop state are persisted in PostgreSQL, but coordinate any multi-instance deployment behind a shared control plane before using live mode.

Live mode changes advertisements only. It does not create P2P orders, confirm payments, complete orders, release assets, withdraw funds, or transfer funds. Live advertisements can nevertheless attract real counterparties and orders, which must be handled manually in Bybit.

The update endpoint is Bybit's documented `POST /v5/p2p/item/update` with `actionType: MODIFY`; the app never uses the relist action. See [Update / Relist Ad](https://bybit-exchange.github.io/docs/p2p/ad/update-list-ad), [Get API Key Information](https://bybit-exchange.github.io/docs/v5/user/apikey-info), [Get My Ads](https://bybit-exchange.github.io/docs/p2p/ad/ad-list), and [Get My Ad Details](https://bybit-exchange.github.io/docs/p2p/ad/ad-detail).

`server/migrations/001_initial.sql` contains the initial application schema. Numbered SQL migrations run in a transaction at startup and use additive `IF NOT EXISTS` DDL; the live-mode migrations add the persistent control row, per-ad settings, and scan metrics without dropping existing data. Re-running migrations does not delete or rewrite existing rows. Startup verifies the configured database and role and required application-table permissions.

As a database administrator, grant the app role the required schema access:

```sql
GRANT CONNECT ON DATABASE bybit_p2p TO bybit_app;
GRANT USAGE, CREATE ON SCHEMA public TO bybit_app;
```

The initial, P2P proposal, live-control, and automatic-repricing migrations are applied at startup. The latest migration adds per-ad settings and scan metrics without dropping or overwriting existing data. Tables created by the migration are owned by `bybit_app`; that does not make the role the owner of the database.

## Docker

Create `.env` from `.env.example` and set `DATABASE_URL_DOCKER`, `BYBIT_APP_DB_PASSWORD`, and `POSTGRES_ADMIN_PASSWORD`, then:

```powers
docker compose up --build
```

The application is exposed on port 4000 and PostgreSQL data is stored in the `postgres_data` volume.
On a new, empty Docker data volume, the init script creates a non-superuser `bybit_app` role and grants schema access. Docker uses the hostname `postgres` inside its network; local development uses `localhost`. Init scripts do not run again for an already-initialized volume.

## Commands

- `npm.cmd run dev` - start frontend and backend development servers
- `npm.cmd run build` - production build
- `npm.cmd run test` - server and client tests
- `npm.cmd run typecheck` - frontend and backend type checks
- `npm.cmd run lint` - frontend and backend lint

## API

- `GET /api/health` - application and database health
- `POST /api/auth/login` - create a secure session
- `POST /api/auth/logout` - invalidate the browser session
- `GET /api/auth/me` - current user
- `GET /api/config/status` - non-secret configuration status
- `GET /api/bybit/server-time` - public Bybit connectivity test
- `GET /api/p2p/ads` - authenticated own-ad prices and limits (sanitized fields)
- `POST /api/p2p/scan` - authenticated dry-run scan and proposed price changes
- `GET /api/p2p/proposals` - latest persisted dry-run proposals
- `GET /api/p2p/live/status` - administrator live mode and safety status
- `POST /api/p2p/live/enable` - verify API permissions and arm live ad updates
- `POST /api/p2p/live/stop` - disarm live updates and latch emergency STOP
- `POST /api/p2p/proposals/:proposalId/apply` - administrator-only validated ad-price update endpoint; automation uses the same server-side safety checks
- `POST /api/operations` - persist an idempotent operation
- `GET /api/operations` - list persisted operations

## Production configuration

Set `NODE_ENV=production`, `PORT`, `CLIENT_ORIGIN`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`, and optional Bybit credentials. Authentication uses an HttpOnly, SameSite session cookie; production always marks it Secure, so serve the application through its canonical HTTPS origin. The cookie expires after eight hours. Place TLS at a reverse proxy, restrict database and application ports, use a dedicated PostgreSQL account, and rotate credentials regularly.

## Backup and recovery

Back up PostgreSQL with `pg_dump`, store encrypted backups outside the application host, and test restores regularly. Use the deployment rollback by rebuilding the previous image and restoring a compatible database backup. Never roll back an in-progress live financial operation without checking Bybit state.

## Known limitations

- PostgreSQL 17+ is required at runtime; Docker is optional.
- P2P order execution, payment confirmation, order completion, asset release, withdrawals, and transfers are not implemented. Advertisement updates require LIVE mode, Auto, and a verified target advertisement.
- The scanner sorts eligible verified ads by price itself. Matching an existing competitor price does not guarantee first placement when ads tie.
- Notifications are currently in the dashboard and server logs; email, SMS, or messaging-app notifications are not configured.
