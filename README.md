# Krikbuzz Live

AI-powered real-time cricket match centre with live scores, ball-by-ball updates, predictions, fan chat, and grounded AI commentary.

## Technology Stack

- **Frontend:** React, Vite, JavaScript
- **Backend:** Node.js, Express, JavaScript (`bcrypt`, `jsonwebtoken`)
- **Database:** PostgreSQL with Prisma ORM
- **Testing:** Node.js built-in test runner (`node --test`) + `supertest`
- **Real-time (planned for later phases):** Native WebSockets (`ws`)

## Current Feature Status (Phase 3: Auth & Role-Based Authorization)

- [x] Separate `frontend/` (React + Vite) and `backend/` (Express) setup
- [x] Express server with JSON middleware, CORS, and `.env` configuration
- [x] `GET /api/health` endpoint returning `{"status":"ok"}`
- [x] Mobile-responsive Krikbuzz Live UI with live backend health check
- [x] PostgreSQL + Prisma ORM schema (`User`, `Match`, `MatchCycle`, `Innings`, `Player`, `Ball`, `Prediction`, `ChatMessage`)
- [x] Reusable Prisma client (`backend/src/db/prisma.js`) and idempotent demo + admin seed (`backend/prisma/seed.js`)
- [x] `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` with `bcrypt` hashing & JWT Bearer auth
- [x] Server-side `authenticate`, `requireFan`, and `requireAdmin` middleware
- [x] Responsive React login/signup forms, session persistence, logout, and authenticated dashboard placeholder
- [ ] Ball simulator & WebSocket live feed (planned)
- [ ] Predictions, leaderboard, fan chat & AI features (planned)

## Project Structure

```text
krikbuzz-live/
├── backend/
│   ├── prisma/
│   │   ├── migrations/
│   │   ├── schema.prisma
│   │   └── seed.js
│   ├── src/
│   │   ├── config/
│   │   │   └── env.js
│   │   ├── db/
│   │   │   └── prisma.js
│   │   ├── middleware/
│   │   │   └── auth.js
│   │   ├── routes/
│   │   │   ├── auth.js
│   │   │   └── health.js
│   │   ├── utils/
│   │   │   └── auth.js
│   │   ├── app.js
│   │   └── server.js
│   ├── tests/
│   │   └── auth.test.js
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── api/
│   │   │   ├── auth.js
│   │   │   └── health.js
│   │   ├── components/
│   │   │   ├── AuthForm.jsx
│   │   │   └── DashboardPlaceholder.jsx
│   │   ├── context/
│   │   │   └── AuthContext.jsx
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

## Getting Started

### Prerequisites

- Node.js 20+ and npm
- PostgreSQL 15+ running locally (or accessible via `DATABASE_URL`)

### 1. Configure & Run the Backend

```bash
cd backend
cp .env.example .env
# Edit .env and set DATABASE_URL, JWT_SECRET, ADMIN_EMAIL, and ADMIN_PASSWORD
npm install
npx prisma generate
npx prisma migrate dev --name init
npx prisma db seed
npm run dev
```

The backend listens on `http://localhost:5000` by default and exposes:
- `GET /api/health`
- `POST /api/auth/signup`
- `POST /api/auth/login`
- `GET /api/auth/me`

### 2. Run Backend Tests

```bash
cd backend
npm test
```

### 3. Run the Frontend

Open a second terminal:

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

The frontend runs on `http://localhost:5173` and connects to `VITE_API_BASE_URL` (`http://localhost:5000` by default).

## AI Usage Log

- **Phase 1 (Project Foundation):** Used AI coding assistant (Antigravity / Gemini) to scaffold the initial Express health server, React + Vite landing page, `.gitignore`, and `README.md`. Verified manually via local server probe and production build.
- **Phase 2 (Database & Data Model):** Used AI coding assistant to design the Prisma PostgreSQL schema (`User`, `Match`, `MatchCycle`, `Innings`, `Player`, `Ball`, `Prediction`, `ChatMessage`), idempotent demo seed script, and `ARCHITECTURE.md`. Verified via `prisma migrate dev`, double-run `prisma db seed`, and `psql` row inspection.
- **Phase 3 (Authentication & RBAC):** Used AI coding assistant to implement `bcrypt` + JWT authentication routes, role-based middleware, idempotent admin seeding, React `AuthContext` + auth UI, and `node --test` + `supertest` integration tests. Verified via 10 automated backend tests and `vite build`.
