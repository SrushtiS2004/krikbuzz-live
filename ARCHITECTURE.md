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
