# Krikbuzz Live

AI-powered real-time cricket match centre with live scores, ordered WebSocket replay, over predictions, moderated fan chat, and grounded AI commentary & Q&A.

## Live Deployment

- **Frontend (Vercel):** https://krikbuzz-live-three-alpha.vercel.app/
- **Backend API (Render):** https://krikbuzz-live-backend-qp6z.onrender.com
- **Health Check:** https://krikbuzz-live-backend-qp6z.onrender.com/api/health
- **WebSocket:** `wss://krikbuzz-live-backend-qp6z.onrender.com/ws?matchId=demo&since=0`

## Technology Stack

- **Frontend:** React 18, Vite 6, JavaScript (mobile-first CSS)
- **Backend:** Node.js 24, Express 4, JavaScript (ESM), native WebSockets (`ws`)
- **Database:** PostgreSQL 17 with Prisma ORM (`6.19.3`)
- **Auth:** `bcrypt` + `jsonwebtoken` (JWT Bearer auth, `FAN` / `ADMIN` roles)
- **AI (Configurable):** Gemini, Groq, or OpenRouter (with deterministic factual fallback when no API key is configured)
- **Testing:** Node.js built-in test runner (`node --test`) + `supertest`

## Feature Status

- [x] **M1 — Auth & Roles:** Signup, login, logout, `bcrypt` hashing, JWT expiry, server-side `FAN` / `ADMIN` enforcement, idempotent admin seed.
- [x] **M2 — Live Feed & Simulator:** Always-live `"demo"` match (`India vs Australia`), automatic simulator (`2.5s` interval), atomic monotonic `seq` numbers, innings transitions, chase completion, match looping, full batting/bowling stats.
- [x] **M3 — Native WebSocket & Replay:** `/ws?matchId=<id>&since=<seq>`, ordered replay-to-live transition with zero gaps/duplicates, 30s heartbeat, exponential backoff reconnect, 50-client broadcast test under 1s.
- [x] **M4 — Predictions & Leaderboard:** `0-5`, `6-10`, `11+` buckets, locked on first delivery (including illegal balls), exact (`10`) / adjacent (`3`) / other (`0`) scoring, idempotent settlement, live WS leaderboard updates.
- [x] **M5 — Fan Chat & Moderation:** Real-time chat, 5 msgs / 10s rate limit (`429`), baseline + AI moderation (`422` on abuse, fail-closed `503` if configured AI fails).
- [x] **M6 — AI Commentary & Ask the Match:** Async bounded-queue commentary (`ai` or `fallback` label, never blocks live feed), grounded Q&A from PostgreSQL with off-topic refusal.
- [x] **M7 — Product Quality:** Mobile-responsive dark UI, loading/empty/error/reconnecting states, accessible labels and keyboard focus states.
- [x] **G1 — Multi-Instance Redis Support (Verified Live on Upstash TLS):** Configured via `REDIS_URL` (`rediss://...`). Verified live cross-instance Pub/Sub for `ball`, `chat`, `leaderboard`, `commentary`, and `summary` (`68ms`), distributed simulator leader lock & failover (`122ms`), split-brain fail-closed protection, shared Redis sorted-set chat rate limiting (`5/10s`), distributed AI job deduplication (`SET NX EX`), and atomic Lua shared AI quota management. Falls back cleanly to single-instance mode when `REDIS_URL` is unset.
- [x] **G2 — AI Innings Summary:** 3-highlight innings summary stored in `Innings.aiSummary`, broadcast via WS, and displayed in Scorecard.
- [x] **Bonus 1 — Wicket Push Notifications:** Web Push API + VAPID (`web-push`), `PushSubscription` Prisma model, `/api/push/vapid-public-key`, `/api/push/subscribe`, `/api/push/unsubscribe`, Redis cross-instance dedupe, auto-cleanup of expired (`404`/`410`) subscriptions, and **Enable Wicket Alerts** button.
- [x] **Bonus 2 — Offline PWA:** Web app manifest (`manifest.webmanifest`), SVG icon, unified service worker (`sw.js`) caching app shell + static assets (never caching auth/API mutations), offline public scorecard cache with clear **Offline** indicator + timestamp, disabled mutations offline, and `Install App` prompt support.
- [x] **Bonus 3 — Voice Ask the Match:** Browser `SpeechRecognition` mic button beside Ask input (user-triggered, editable transcript), routed through the existing grounded `/api/matches/:id/ask` API, plus optional `speechSynthesis` playback (**Listen / Stop Speaking**).

## Project Structure

```text
krikbuzz-live/
├── backend/
│   ├── prisma/
│   │   ├── migrations/
│   │   ├── schema.prisma
│   │   └── seed.js
│   ├── src/
│   │   ├── config/env.js
│   │   ├── db/prisma.js
│   │   ├── events/matchEvents.js
│   │   ├── middleware/auth.js
│   │   ├── routes/
│   │   │   ├── auth.js
│   │   │   ├── health.js
│   │   │   └── matches.js
│   │   ├── services/
│   │   │   ├── aiService.js
│   │   │   ├── cricketEngine.js
│   │   │   ├── matchService.js
│   │   │   ├── predictionService.js
│   │   │   └── simulator.js
│   │   ├── utils/
│   │   │   ├── auth.js
│   │   │   └── rateLimit.js
│   │   ├── ws/hub.js
│   │   ├── app.js
│   │   └── server.js
│   ├── tests/
│   │   ├── auth.test.js
│   │   ├── features.test.js
│   │   ├── matches.test.js
│   │   └── ws.test.js
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── api/
│   │   │   ├── auth.js
│   │   │   ├── health.js
│   │   │   └── match.js
│   │   ├── components/
│   │   │   ├── AuthForm.jsx
│   │   │   ├── DashboardPlaceholder.jsx
│   │   │   └── MatchCentre.jsx
│   │   ├── context/AuthContext.jsx
│   │   ├── hooks/useMatchSocket.js
│   │   ├── App.jsx
│   │   ├── index.css
│   │   └── main.jsx
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   └── vite.config.js
├── ARCHITECTURE.md
├── .gitignore
└── README.md
```

## Required API Contract

| Method | Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Returns `{"status":"ok"}` |
| `POST` | `/api/auth/signup` | Public | `{name, email, password}` → `{token, user}` (always `FAN`) |
| `POST` | `/api/auth/login` | Public | `{email, password}` → `{token, user}` |
| `GET` | `/api/auth/me` | Bearer | Returns current authenticated user |
| `GET` | `/api/matches` | Public | Lists matches with live scoreboard summary |
| `GET` | `/api/matches/:id` | Public | Full match summary, batting/bowling stats, recent balls |
| `GET` | `/api/matches/:id/balls?since=0` | Public | Returns `{balls: [...]}` ordered by `seq ASC` |
| `POST` | `/api/matches/:id/simulate` | `ADMIN` | Commits one delivery (`outcome` optional) |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` (`0-5` \| `6-10` \| `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Public | Returns ranked prediction leaderboard |
| `GET` | `/api/matches/:id/chat` | Public | Recent 50 chat messages |
| `POST` | `/api/matches/:id/chat` | Bearer | `{text}` (rate limit 5/10s, moderation `422`) |
| `POST` | `/api/matches/:id/ask` | Public | `{question}` → `{answer, source}` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Streams missed balls then live `ball`, `commentary`, `leaderboard`, `chat` |

## Local Setup

### 1. Backend

```bash
cd backend
cp .env.example .env
# Set DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
# Optionally set GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY
npm install
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run dev
```

### 2. Frontend

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:5173`.

### 3. Automated Tests

```bash
cd backend
npm test
```

### 4. Optional: Run Two Backend Instances with Redis (G1)

Start Redis locally with Docker Desktop:

```bash
docker run --name krikbuzz-redis -p 6379:6379 -d redis:7-alpine
```

Then start two backend instances sharing the same PostgreSQL and Redis:

```powershell
# Terminal 1
$env:PORT=5000; $env:REDIS_URL="redis://localhost:6379"; npm start

# Terminal 2
$env:PORT=5001; $env:REDIS_URL="redis://localhost:6379"; npm start
```

Both instances synchronize WebSocket events (`ball`, `commentary`, `leaderboard`, `chat`, `summary`) via Redis Pub/Sub while a distributed Redis leader lock ensures only one instance runs the match simulator.

## Test Logins (Evaluators)

- **Fan account:** Any evaluator can sign up instantly via the UI (**Log In / Sign Up**) or `POST /api/auth/signup` (`role: "FAN"` enforced server-side).
- **Admin account:** Seeded idempotently from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` environment variables during `node prisma/seed.js` (never hardcoded or committed to Git).

## Deployment Notes

### 1. Cloud PostgreSQL (Neon Free Tier)
1. Create a Neon project and copy the **direct** (non-pooler) `DATABASE_URL`.
2. Migrations & seed run automatically via `npm run start:prod` (`npx prisma migrate deploy && node prisma/seed.js && node src/server.js`).

### 2. Backend Hosting (Render / Railway)
- **Root directory:** `backend`
- **Build command:** `npm install && npx prisma generate`
- **Start command:** `npm run start:prod`
- **Health check path:** `/api/health`
- **Required env vars:** `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN=7d`, `CORS_ORIGIN` (comma-separated Vercel URLs), `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `SIMULATOR_INTERVAL_MS=2500`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- **Optional env vars:** `REDIS_URL` (Upstash `rediss://...`), `AI_PROVIDER=groq`, `GROQ_API_KEY`, `AI_MODEL=openai/gpt-oss-20b`, `AI_AUTO_COMMENTARY=false`, `AI_AUTO_SUMMARY=false`.
- *Free-tier note:* Render's free web service sleeps after ~15 min of HTTP inactivity, which pauses the simulator unless kept warm or upgraded. Railway provides a limited trial credit; for guaranteed 24/7 operation through **Jan 31, 2027** without sleep, a small always-on instance (~$5–7/mo) or external uptime monitor on `/api/health` is recommended.

### 3. Frontend Hosting (Vercel)
- **Root directory:** `frontend`
- **Framework:** Vite
- **Build command:** `npm run build`
- **Output directory:** `dist`
- **SPA rewrites & SW headers:** Configured via `frontend/vercel.json`.
- **Env vars:** `VITE_API_BASE_URL=https://<backend-domain>` and `VITE_WS_BASE_URL=wss://<backend-domain>`.

## Known Limitations

- No LLM API key is configured in this repository yet, so commentary runs in **factual fallback** mode and Q&A uses **PostgreSQL deterministic** lookups until `GEMINI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY` is added to the runtime environment.
- Chat rate limiting uses an in-memory sliding window (suitable for single-instance deployment; move to Redis for multi-instance horizontal scaling).

- **AI Usage Log:**
  - **Phase 1 (Foundation):** Used AI coding assistant (Antigravity) to scaffold Express health server, React + Vite UI, `.gitignore`, and `README.md`.
  - **Phase 2 (Database & Data Model):** Used AI assistant to design the Prisma schema, migration, idempotent seed, and `ARCHITECTURE.md`.
  - **Phase 3 (Auth & RBAC):** Used AI assistant to implement `bcrypt` + JWT auth, role middleware, admin seeding, React `AuthContext`, and integration tests.
  - **Phases 4–13 (Full Match Centre):** Used AI assistant to build the cricket scoring engine, continuous demo simulator, native `ws` hub with replay, responsive dashboard, predictions/leaderboard, rate-limited moderated chat, grounded AI service, comprehensive test suite, and documentation.
  - **Phase 14 (Bug Fixes & Verification):** Fixed API health polling, scoreboard/KPI WebSocket synchronization, prediction target auto-advance, `FOR UPDATE` prediction lock, `RUN_OUT`/wide/no-ball regression tests, and `bcrypt` 72-byte limit.
  - **Phase 15 (Groq Quota-Aware AI Integration):** Connected Groq (`openai/gpt-oss-20b` with `reasoning_effort: "low"` and `max_completion_tokens`), added persistent `aiQuotaManager.js`, factual commentary validation, structured JSON moderation, plain-English grounded Ask the Match, and G2 3-highlight innings summaries. Verified with 29 mocked tests + controlled live Groq calls.
  - **Phase 16 (G1 Redis Multi-Instance Support):** Added optional `redis` client, cross-instance Pub/Sub event sync with `INSTANCE_ID` loop prevention, distributed simulator leader lock (atomic `SET NX PX` + Lua renew/release), shared Redis sliding-window chat rate limit, and unit tests.
  - **Phase 17 (All 3 Bonus Features):** Added Web Push wicket notifications (`web-push`, VAPID, `PushSubscription` migration), installable Offline PWA (`manifest.webmanifest`, `sw.js`, offline public scorecard cache), and Voice Ask the Match (`SpeechRecognition` + `speechSynthesis`).

## Production AI Capacity Note

A continuous 2.5s simulator generates ~28,800 deliveries/day. On a free-tier `openai/gpt-oss-20b` account (100 req/day), `AI_AUTO_COMMENTARY=false` / `AI_COMMENTARY_MODE=selective` preserves quota for user-facing **Ask the Match**, **Chat Moderation**, and **Innings Summaries**. Note that `selective` mode is a quota-limited fallback and does not satisfy every-ball LLM commentary without higher provider quota (e.g., paid tier or higher-RPD non-reasoning model).
