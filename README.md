# Krikbuzz Live

AI-powered real-time cricket match centre with live scores, ball-by-ball updates, predictions, fan chat, and grounded AI commentary.

## Technology Stack

- **Frontend:** React, Vite, JavaScript
- **Backend:** Node.js, Express, JavaScript
- **Database:** PostgreSQL with Prisma ORM
- **Real-time (planned for later phases):** Native WebSockets (`ws`)

## Current Feature Status (Phase 2: Database & Data Model)

- [x] Separate `frontend/` (React + Vite) and `backend/` (Express) setup
- [x] Express server with JSON middleware, CORS, and `.env` configuration
- [x] `GET /api/health` endpoint returning `{"status":"ok"}`
- [x] Mobile-responsive Krikbuzz Live landing page with live backend health check
- [x] PostgreSQL + Prisma ORM schema (`User`, `Match`, `MatchCycle`, `Innings`, `Player`, `Ball`, `Prediction`, `ChatMessage`)
- [x] Reusable Prisma client (`backend/src/db/prisma.js`) and idempotent demo seed (`backend/prisma/seed.js`)
- [ ] Authentication & roles (planned)
- [ ] Ball simulator & WebSocket live feed (planned)
- [ ] Predictions, leaderboard, fan chat & AI features (planned)

## Project Structure

```text
krikbuzz-live/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── seed.js
│   ├── src/
│   │   ├── db/
│   │   │   └── prisma.js
│   │   ├── routes/
│   │   │   └── health.js
│   │   ├── app.js
│   │   └── server.js
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── api/
│   │   │   └── health.js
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
# Edit .env and set DATABASE_URL to your PostgreSQL database
npm install
npx prisma generate
npx prisma migrate dev --name init
npx prisma db seed
npm run dev
```

The backend listens on `http://localhost:5000` by default and exposes `GET /api/health`.

### 2. Run the Frontend

Open a second terminal:

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

The frontend runs on `http://localhost:5173` and connects to `VITE_API_BASE_URL` (`http://localhost:5000` by default).
