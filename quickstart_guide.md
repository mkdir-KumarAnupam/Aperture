# Quickstart & Setup Guide

Welcome to the Social Media Analytics Framework. This guide will walk you through launching the entire stack locally from the bottom up. 

## Kickstart the Whole App (One Command, No `.sh` Needed)

Run everything at once (Local Redis + Scraper API + Daemon + Producer + Worker + Dashboard) with color-tagged logs and interactive hotkeys (`s` status, `o` open browser, `q` quit):

```bash
pnpm dev        # or: npm start / ./aperture / make dev
pnpm dev:open   # auto-opens http://localhost:3000 once ready
```

Useful unified CLI commands:
```bash
./aperture doctor   # or: pnpm doctor  — check Python, Node, Redis, deps & .env
./aperture status   # or: pnpm status  — live status table for all services
./aperture stop     # or: pnpm stop    — cleanly stop everything
./aperture backend  # or: pnpm backend — run Scraper + Producer + Worker (no frontend)
./aperture setup    # or: pnpm setup   — first-time setup (venv, deps, .env templates)
```

> Tip: Run `npm link` once at the repo root if you want to type `aperture` directly from anywhere.

---

## Instant Start (Scraper API + Daemon)

Teammates can launch **both** the Scraper API and Daemon in a single command (auto-creates `scraper/venv`, installs dependencies, repairs moved venvs, waits for `/health`, and stops cleanly on `Ctrl+C`):

```bash
# Foreground (live output, Ctrl+C stops both)
./run-scraper.sh        # or: pnpm scraper / make scraper

# Background mode (writes logs to scraper/logs/)
./run-scraper.sh --bg   # or: pnpm scraper:bg / make scraper-bg
./run-scraper.sh status # check API /health, daemon PID, and Redis
./run-scraper.sh logs   # tail api.log & daemon.log
./run-scraper.sh stop   # stop both services
```

First-time teammates only need to copy/fill `scraper/.env` (created automatically from `scraper/.env.example` if missing) with `UPSTASH_REDIS_URL` and platform credentials before running `./run-scraper.sh`.

## Instant Start (Node Pipeline + Webapp)

To run all Node services needed for the dashboard (`Local Redis :6379`, `dataIngestion/producer.js`, `dataIngestion/worker.js`, and `aperture-frontend` on `:3000`):

```bash
# Foreground (live output, Ctrl+C stops all)
./run-node.sh           # or: pnpm node / make node

# Backend-only (Redis + producer.js + worker.js, skip frontend)
./run-node.sh backend   # or: pnpm node:backend / make node-backend

# Background mode (writes logs to dataIngestion/logs/)
./run-node.sh --bg      # or: pnpm node:bg / make node-bg
./run-node.sh status    # check Redis, producer, worker, and frontend
./run-node.sh logs      # tail producer.log, worker.log & web.log
./run-node.sh stop      # stop all Node services cleanly
```

On first run, `./run-node.sh` installs `node_modules`, starts local Redis on `:6379` (via `redis-server` or Docker Compose), syncs `DATABASE_URL` to `aperture-frontend/.env.local`, and validates `dataIngestion/.env`. Pass `--with-blockchain` if you also want `dataIngestion/blockchain/api.js` on `:5050`.

For the full 5-service pipeline (Redis + Scraper + Ingestion + Frontend), run:
```bash
./start.sh                 # or: pnpm stack / make stack
```

---

The architecture consists of three core components that must run concurrently:
1. **The Scraper API** (Python/FastAPI)
2. **The Ingestion Daemon** (Python)
3. **The Analytics Dashboard** (Next.js)

---

## Prerequisites
Ensure you have the following installed on your local machine:
* **Node.js** (v18+) and `npm`
* **Python** (3.9+)
* **Git**

---

## 1. Start the Scraper API
The Scraper API communicates directly with X (Twitter) and Reddit to fetch raw data.

1. Open a new terminal window.
2. Navigate to the `scraper` directory:
   ```bash
   cd scraper
   ```
3. Activate the Python virtual environment:
   ```bash
   source venv/bin/activate
   ```
4. Start the FastAPI server:
   ```bash
   uvicorn main:app --port 8000
   ```
   *(Keep this terminal open and running)*

---

## 2. Start the Background Daemon
The daemon is an infinite loop that automatically polls for trends, triggers the Scraper API, and pushes the parsed data to the database.

1. Open a **second** terminal window.
2. Navigate to the `scraper` directory:
   ```bash
   cd scraper
   ```
3. Activate the virtual environment:
   ```bash
   source venv/bin/activate
   ```
4. Launch the daemon:
   ```bash
   python daemon.py
   ```
   *(Keep this terminal open and running)*

---

## 3. Start the Next.js Frontend
The frontend visualizes the topological and demographic data collected by the daemon.

1. Open a **third** terminal window.
2. Navigate to the `web` directory:
   ```bash
   cd web
   ```
3. Start the Next.js development server:
   ```bash
   npm run dev
   ```
4. Open your browser and navigate to [http://localhost:3000](http://localhost:3000)

---

## Troubleshooting

- **Empty Dashboard?** Ensure both the Scraper API and Daemon are running without errors. It may take up to 2 minutes for the first batch of trends to be fully ingested into the local SQLite database.
- **Port Conflicts?** Ensure port `8000` is free for the Scraper API and port `3000` is free for the Next.js frontend.
- **Missing Dependencies?** If someone is running this for the very first time, they will need to run `npm install` in the `/web` directory and `pip install -r requirements.txt` (if generated) in the `/scraper` directory.
