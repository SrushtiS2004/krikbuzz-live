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

### 6. Grounded AI Commentary & Ask the Match (M6)
- **Commentary:** Fire-and-forget bounded queue (max 2 concurrent, max queue 10) runs **after** WebSocket ball broadcast, so AI latency never blocks live delivery. Falls back to factual deterministic commentary when no LLM key is set or a provider fails.
- **Ask the Match:** Computes stats directly from PostgreSQL, refuses unsupported off-database topics (weather, toss, crowd, stadium, future predictions), treats user questions as untrusted input, and uses strict grounding prompts when an LLM provider is configured.

## Scaling to 100,000 Concurrent Fans
- **What breaks first:** A single Node.js process holding 100k WebSocket sockets will exhaust memory/file descriptors and CPU fan-out time; polling/replay bursts hitting PostgreSQL directly will saturate the Prisma connection pool.
- **How to scale:**
  1. Run multiple stateless backend instances behind a load balancer with sticky/WS routing and **Redis pub/sub** for cross-instance event fan-out (replacing in-process `EventEmitter`).
  2. Cache hot match state and recent balls (e.g., last 200 deliveries) in Redis to serve 95%+ of reconnect replays without hitting PostgreSQL.
  3. Add PgBouncer connection pooling and read replicas for `/api/matches/:id/leaderboard` and `/api/matches/:id/ask`.
  4. Replace in-memory chat rate limiting with a Redis sliding-window counter so limits apply consistently across all instances.
