# Krikbuzz Live — Architecture

## Overview

Krikbuzz Live is a real-time, mobile-first cricket match centre. The backend is built with Node.js, Express, and Prisma ORM backed by PostgreSQL.

```text
[React + Vite Client]
        │
        ├── HTTP/REST ──▶ [Express API] ──▶ [Prisma Client] ──▶ [PostgreSQL]
        └── WebSocket ──▶ [WS Hub (upcoming)]
```

## Database Design (Phase 2)

The PostgreSQL schema is defined in `backend/prisma/schema.prisma` and designed to support:

1. **Authentication & Roles (`User`)**
   - Stores `id`, `name`, unique `email`, `passwordHash`, `role` (`FAN` or `ADMIN`), and timestamps.
2. **Always-Live Demo Match & Looping (`Match`, `MatchCycle`, `Innings`)**
   - `Match` holds the match identity (including the seeded `"demo"` match), teams, `oversPerInnings`, `currentCycleNumber`, `currentInningsNumber`, and `lastBallSeq`.
   - `MatchCycle` separates successive games when the `"demo"` match finishes and loops, preventing old innings/over predictions from colliding with new games (`@@unique([matchId, cycleNumber])`).
   - `Innings` tracks `inningsNumber` (1 or 2), batting/bowling teams, `runs`, `wickets`, `legalBalls`, `status`, and optional `aiSummary` (`@@unique([matchCycleId, inningsNumber])`).
3. **Players & Ball-by-Ball Feed (`Player`, `Ball`)**
   - `Player` stores squad members per match and team (`@@unique([matchId, team, name])`).
   - `Ball` records every delivery with `seq` (monotonically increasing per match across cycles and server restarts via `@@unique([matchId, seq])`), `over`, `ballInOver`, `batsmanId`, `bowlerId`, `runs`, `extras`, `extraType`, `isWicket`, `wicketType`, `isLegal`, and nullable `commentary`.
   - Indexing `(matchId, seq)` and `(inningsId, seq)` enables fast ordered WebSocket replay (`WHERE matchId = ? AND seq > ? ORDER BY seq ASC`) and accurate scorecard/AI Q&A queries.
4. **Over Predictions & Leaderboard (`Prediction`)**
   - Links `userId`, `matchCycleId`, `inningsId`, and `over`.
   - Enforces one prediction per fan per over in a given cycle/innings via `@@unique([userId, matchCycleId, inningsId, over])`.
   - Stores `predictedBucket` (`ZERO_TO_FIVE`, `SIX_TO_TEN`, `ELEVEN_PLUS`), `actualBucket`, `pointsAwarded`, and `isSettled`.
5. **Fan Chat (`ChatMessage`)**
   - Stores `userId`, `matchId`, `text`, and `createdAt`, indexed by `(matchId, createdAt)` for per-match history and rate-limit checks.

## Key Design Trade-offs

- **Monotonic `seq` on `Match` + `Ball`:** Keeping `lastBallSeq` on `Match` and `@@unique([matchId, seq])` on `Ball` guarantees that reconnecting WebSocket clients never miss or duplicate balls even when the demo match cycles or the server restarts.
- **Separating `MatchCycle` from `Match`:** Instead of deleting historical balls/predictions when the demo match loops, each loop creates a new `MatchCycle`, keeping match ID `"demo"` stable while preserving clean per-cycle innings and prediction uniqueness.

## Authentication & Authorization (Phase 3)

### Backend Flow
1. **Signup (`POST /api/auth/signup`)**: Validates `name`, normalized `email`, and `password` (min 6 chars), hashes the password with `bcrypt` (10 salt rounds), and creates a `User` with `role: 'FAN'` enforced on the server (any client-supplied `role` is ignored). Duplicate emails are rejected with HTTP `409` via Prisma's `P2002` unique constraint handler.
2. **Login (`POST /api/auth/login`)**: Normalizes `email`, verifies the password against `passwordHash` using `bcrypt.compare`, and returns a signed HS256 JWT (`{ sub, email, role }`) with expiration (`JWT_EXPIRES_IN`) plus a sanitized user object (`passwordHash` is never returned).
3. **Middleware (`authenticate`, `requireRole`, `requireFan`, `requireAdmin`)**: Extracts `Authorization: Bearer <token>`, verifies the JWT signature and expiry, loads the current user from PostgreSQL, and enforces roles on the server (`401` for missing/invalid/expired auth, `403` for insufficient role permissions).
4. **Admin Account**: Seeded idempotently from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` environment variables in `backend/prisma/seed.js`—never via public signup.

### Frontend Session Storage Trade-off
- **Choice:** JWT and sanitized user metadata are persisted in `localStorage` (`krikbuzz_auth_session`) and re-validated on startup via `GET /api/auth/me`.
- **Trade-off:** `localStorage` is simple and works cleanly across separate frontend/backend origins without CSRF configuration, which fits the Bearer-token API contract (`Authorization: Bearer <token>`). The trade-off is that `localStorage` is readable by JavaScript (so XSS protection via React's default escaping and strict input handling is essential), whereas `httpOnly` cookies mitigate XSS token theft at the cost of requiring CSRF protection and same-site/CORS cookie tuning.
