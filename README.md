# EuroFlow · Personal Cashflow Forecast (EUR)

A clean, dark-mode personal finance and cashflow forecasting web app built on Node.js (`node:sqlite` + `Temporal`) with zero external paid APIs.

## Features

- **Live Manual Balance Checkpoint**: Enter your real bank balance at any time to immediately recalculate all future running balances.
- **30 / 60 / 90-Day Cashflow Timeline**: Chronological schedule of upcoming income and expenses with running balance, SVG balance curve, and automatic red highlighting whenever projected balance drops below `€0.00` or your configurable safety threshold.
- **Zero Double-Counting**: Mark any upcoming occurrence as **Paid / Settled** (or undo) to exclude it from future deductions once reflected in your live balance.
- **Recurring & One-Time Items**: Supports `once`, `weekly`, `biweekly`, `monthly`, `quarterly`, and `yearly` items with end conditions (`Ongoing`, `Until end date`, or `For X occurrences` with `X/Y paid` progress). Edit, pause, or delete a single occurrence or an entire series.
- **People Who Owe Me Money (IOUs)**: Track Unpaid, Partially Paid, and Paid receivables grouped automatically by person, with an explicit dashboard toggle (*"Include money owed to me in projected balance"*, default OFF).
- **SQLite Persistence & JSON Backups**: Stored in `/data/cashflow.db` with full JSON Export / Import and demo/clear reset options on the Settings page.
- **Built-in Login Screen**: Protects all financial endpoints with `scrypt`-hashed credentials and `HttpOnly` SQLite-backed sessions. On first visit, create your owner account right in the browser (or optionally set `AUTH_USERNAME` and `AUTH_PASSWORD` in environment variables).

## Local Development

Requires Node.js >= 24 (uses built-in `node:sqlite`).

```bash
npm install
npm test
npm start
```

Open `http://localhost:3000`.

## Self-Hosting with Docker Compose

Standalone local setup (no external network required):

```bash
docker compose -f docker-compose.local.yml up -d --build
```

Portainer / Nginx Proxy Manager setup (uses external `proxy-net` network and exposes host port `3085`):

```bash
docker compose up -d --build
```
