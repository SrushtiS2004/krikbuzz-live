# Krikbuzz Live — Architecture

## System Architecture

```text
                       ┌──────────────────────────┐
                       │   React + Vite Client    │
                       │ (Mobile-first Dashboard) │
                       └──────┬────────────┬──────┘
                              │ REST/JSON  │ WebSocket (/ws?matchId=demo&since=N)
                              ▼            ▼
                       ┌──────────────────────────┐
                       │  Node.js + Express + ws  │
                       │  ┌────────────────────┐  │
                       │  │  Auth & RBAC (JWT) │  │
                       │  │  Cricket Engine    │  │
                       │  │  Demo Simulator    │  │
                       │  │  WS Hub + Replay   │  │
                       │  │  Predictions       │  │
                       │  │  Chat + Rate Limit │  │
                       │  │  AI Service        │  │
                       │  └─────────┬──────────┘  │
                       └────────────┼─────────────┘
                          Prisma ORM│         │ Async HTTPS (Optional)
                                    ▼         ▼
                       ┌─────────────────┐  ┌──────────────────────────┐
                       │   PostgreSQL    │  │ Gemini / Groq / OpenRtr  │
                       │   (Persistent)  │  │ (Commentary, Ask, Mod)   │
                       └─────────────────┘  └──────────────────────────┘
```

## Database Design

The schema is defined in [backend/prisma/schema.prisma](file:///d:/Acciojob/krikbuzz-live/backend/prisma/schema.prisma):
- **`User`**: `id`, `name`, unique `email`, `passwordHash` (bcrypt), `role` (`FAN` | `ADMIN`), timestamps.
- **`Match`**: `id` (`"demo"`), teams, `oversPerInnings`, `currentCycleNumber`, `currentInningsNumber`, `lastBallSeq`.
- **`MatchCycle`**: Separates successive games when `"demo"` loops forever (`@@unique([matchId, cycleNumber])`).
- **`Innings`**: `inningsNumber` (1 or 2), batting/bowling teams, `runs`, `wickets`, `legalBalls`, `status`, `aiSummary`.
- **`Player`**: Squad members per match and team (`@@unique([matchId, team, name])`).
- **`Ball`**: Every delivery with monotonic `seq` per match (`@@unique([matchId, seq])`), `over`, `ballInOver`, `batsmanId`, `bowlerId`, `runs`, `extras`, `extraType`, `isWicket`, `wicketType`, `isLegal`, nullable `commentary`.
- **`Prediction`**: One prediction per fan per over per cycle (`@@unique([userId, matchCycleId, inningsId, over])`), `predictedBucket`, `actualBucket`, `pointsAwarded`, `isSettled`.
- **`ChatMessage`**: Per-match fan chat history indexed by `[matchId, createdAt]`.

## Core Flows & Design Decisions

### 1. Authentication & Authorization (M1)
- Public signup (`POST /api/auth/signup`) hashes passwords with `bcrypt` (10 rounds) and always enforces `role: 'FAN'` on the server.
- Login (`POST /api/auth/login`) returns a signed JWT (`{ sub, email, role }`) expiring per `JWT_EXPIRES_IN`. `passwordHash` is never returned.
- `authenticate` validates `Authorization: Bearer <token>` (`401`), and `requireAdmin` enforces server-side `ADMIN` access (`403`).
- **Token storage trade-off:** JWT is stored in `localStorage` to fit the cross-origin Bearer-token API contract cleanly without CSRF tokens. XSS risk is mitigated via React's default escaping (never using `dangerouslySetInnerHTML`).

### 2. Cricket Scoring Engine & Always-Live Simulator (M2)
- Each ball runs inside a Prisma `$transaction`: atomically increments `Match.lastBallSeq`, inserts `Ball`, updates `Innings` runs/wickets/legalBalls, and transitions innings/cycles on completion.
- Strike rotation, bowler rotation, and player stats are derived deterministically from persisted `Ball` rows so the backend resumes cleanly after any restart.
- `simulator.js` runs every `SIMULATOR_INTERVAL_MS` (default `2500ms`) with an in-flight guard preventing overlapping ticks.

### 3. Native WebSocket & Ordered Replay (M3)
- Endpoint: `/ws?matchId=<id>&since=<seq>` using the native `ws` package (not Socket.IO).
- On connect, the hub attaches `matchEvents` listeners **before** querying PostgreSQL for `seq > since ORDER BY seq ASC`. Live balls arriving during replay are buffered, then drained with `seq > lastSentSeq` deduplication—guaranteeing zero gaps, zero duplicates, and strict ascending order.
- A 30-second ping/pong heartbeat terminates stale connections.
- Frontend `useMatchSocket` tracks `lastSeq` and reconnects automatically with exponential backoff (capped at 15s).

### 4. Predictions & Live Leaderboard (M4)
- Buckets: `"0-5"`, `"6-10"`, `"11+"`.
- **Locking:** Checked inside `prisma.$transaction`: once any `Ball` (including wides/no-balls) exists with `over >= predictedOver` in the target innings, submissions are rejected with HTTP `409`.
- **Scoring:** `10` points exact, `3` points adjacent, `0` otherwise. Settled idempotently with `updateMany({ where: { id, isSettled: false } })` and broadcast via WebSocket.

### 5. Fan Chat, Rate Limiting & AI Moderation (M5)
- Sliding window rate limit (**5 messages / 10 seconds per user**) executes **before** calling AI moderation.
- Baseline abuse patterns + optional LLM moderation run before saving or broadcasting. Abusive messages return HTTP `422`. If an explicitly configured AI provider fails, moderation fails closed (`503`).

### 6. Quota-Aware AI Commentary, Ask the Match, Moderation & Innings Summary (M5, M6, G2)
- **Groq `openai/gpt-oss-20b`:** Uses `reasoning_effort: "low"` and `max_completion_tokens` (`512` for commentary/moderation, `768` for Ask/summary), validates non-empty `message.content`, and rejects truncated (`finish_reason === "length"`) or malformed outputs.
- **Centralized Quota Manager (`aiQuotaManager.js`):** Tracks RPM (`10`), RPD (`100`), TPM (`8000`), TPD (`200000`), per-feature daily budgets (`commentary: 30`, `ask: 25`, `moderation: 25`, `summary: 10`, `reserve: 10`), reads Groq `x-ratelimit-*` headers, enforces cooldown on HTTP `429`, and persists usage in `.ai-quota.json` (gitignored).
- **Commentary Modes (`AI_COMMENTARY_MODE`):** `all` (every ball when sufficient quota exists), `selective` (key moments: wickets, boundaries, over end — quota-limited dev mode), or `disabled` (`AI_AUTO_COMMENTARY=false` uses factual fallback). *Note:* `selective` mode is a quota-limited fallback and does not replace every-ball LLM inference on high-quota accounts.
- **Ask the Match:** Computes stats directly from PostgreSQL, refuses off-database topics (weather, crowd, toss, future predictions), and replies in plain English grounded strictly in DB JSON.
- **AI Moderation:** Runs after `5/10s` rate limiting and baseline regex abuse filter; calls Groq for structured `{"decision":"ALLOW"|"BLOCK","reason":"..."}` JSON and fails closed (`503`) if unavailable or malformed.
- **Innings Summary (G2):** Generates 3 factual highlights asynchronously when an innings ends, stores them in `Innings.aiSummary`, prevents duplicate generation, and broadcasts via WebSocket.

## Multi-Instance Scaling (G1 — Redis Pub/Sub & Distributed Locking)
- **Redis Client (`backend/src/db/redis.js`):** Configured via `REDIS_URL`. Uses separate `cmdClient`, `pubClient`, and `subClient`. When `REDIS_URL` is unset or Redis is unavailable, the backend gracefully runs in single-instance mode without crashing.
- **Distributed WebSocket Fan-Out (`backend/src/events/matchEvents.js`):** Every instance gets a unique `INSTANCE_ID`. Events (`ball`, `commentary`, `leaderboard`, `chat`, `summary`) emit locally immediately and publish to Redis channel `krikbuzz:match-events`. Incoming messages matching the local `INSTANCE_ID` are ignored to prevent duplicates and infinite Pub/Sub loops.
- **Durable Replay Remains on PostgreSQL:** Redis Pub/Sub is ephemeral fan-out only; ordered reconnect/replay (`GET /api/matches/:id/balls?since=<seq>` and `WS /ws?matchId=...&since=...`) always reads from PostgreSQL.
- **Distributed Simulator Leader Lock (`backend/src/services/simulator.js`):** Uses atomic `SET krikbuzz:sim-lock:<matchId> <ownerToken> NX PX <ttlMs>` plus Lua compare-and-expire renewal and compare-and-delete release. Only one backend instance simulates the match; if it crashes, the TTL expires and another instance automatically takes over.
- **Shared AI Quota Manager (`backend/src/services/aiQuotaManager.js`):** When `REDIS_URL` is configured, uses an atomic Lua script (`RESERVE_QUOTA_LUA`) for shared daily/RPM/feature budgets and fails closed if Redis is temporarily unavailable. When `REDIS_URL` is unset, falls back to local `.ai-quota.json`.
- **Distributed AI Job Deduplication (`backend/src/services/aiService.js`):** Claims commentary (`krikbuzz:ai-comm:<ball.id>`) and summary (`krikbuzz:ai-summary:<inningsId>`) jobs via atomic `SET ... NX EX` so multiple instances never duplicate the same LLM request.
- **Split-Brain Protection:** When `REDIS_URL` is configured but temporarily unavailable, `simulator.js` **fails closed** instead of allowing multiple instances to simulate simultaneously.
- **Upstash Command Budget Estimate (continuous 2.5s simulator, 1 leader + 1 standby):** ~2 leader lock checks + 2 publishes (`ball` + `commentary`) ≈ `4`–`5` cmds/tick ≈ `100` cmds/min ≈ `144,000` cmds/day (note: exceeds free-tier Upstash limits if left running 24/7 for a month at 2.5s intervals; slow `SIMULATOR_INTERVAL_MS` to `3000ms` or monitor Upstash dashboard quota).

## Bonus Features (Phase 17)
- **Wicket Push Notifications:** Uses `web-push` with VAPID keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). Subscriptions persist in `PushSubscription` (`@@unique(endpoint)`). On wickets, `enqueueWicketPush` sends notifications asynchronously, deduplicates across instances via Redis `SET krikbuzz:push-wicket:<ball.id> 1 NX EX 3600`, and deletes expired (`404`/`410`) endpoints automatically.
- **Offline PWA:** Single unified service worker (`frontend/public/sw.js`) caches only app shell & static assets (never `/api/*` or `/ws`) and handles `push` / `notificationclick`. The client caches the last public match snapshot in `localStorage`, shows an `Offline` indicator + timestamp, disables mutations offline, and auto-resyncs on `online`. Requires **HTTPS** in production (or `localhost` in development).
- **Voice Ask the Match:** Uses browser `SpeechRecognition` (user-activated, editable transcript) routed through existing `/api/matches/:id/ask`, plus optional `speechSynthesis` playback. No extra paid speech APIs or AI quota usage.

## Scaling to 100,000 Concurrent Fans
- **What breaks first:** A single Node.js process holding 100k WebSocket sockets will exhaust memory/file descriptors and CPU fan-out time; polling/replay bursts hitting PostgreSQL directly will saturate the Prisma connection pool.
- **How to scale:**
  1. Run multiple stateless backend instances behind a load balancer with sticky/WS routing and **Redis pub/sub** for cross-instance event fan-out (replacing in-process `EventEmitter`).
  2. Cache hot match state and recent balls (e.g., last 200 deliveries) in Redis to serve 95%+ of reconnect replays without hitting PostgreSQL.
  3. Add PgBouncer connection pooling and read replicas for `/api/matches/:id/leaderboard` and `/api/matches/:id/ask`.
  4. Replace in-memory chat rate limiting with a Redis sliding-window counter so limits apply consistently across all instances.
