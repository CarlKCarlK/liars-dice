# Liar's Dice

A mobile-first, 2–4 player Liar's Dice game built with strict TypeScript, Cloudflare Workers, Durable Objects with WebSocket hibernation, and zero frontend frameworks.

## Architecture

Game rules are cleanly separated from reusable multiplayer room infrastructure so future games (e.g., Nim or Liar's Poker) can reuse the room, QR-code, lobby, and WebSocket reconnection layer:

- `src/game/` — Pure Liar's Dice rules (`types.ts`, `random.ts`, `rules.ts`, `adapter.ts`) with no Cloudflare APIs.
- `src/room/` — Game-agnostic room manager (`protocol.ts`, `manager.ts`) handling private reconnection tokens, command deduplication, revision checks, presence, and 24-hour inactivity expiry.
- `src/server/` — Cloudflare Worker (`worker.ts`) and SQLite-backed Durable Object (`room.ts`) using WebSocket hibernation and alarm-based room expiration.
- `src/client/` — Zero-scroll phone interface (`index.html`, `style.css`, `main.ts`) plus reusable local QR generator (`qr.ts`) and auto-reconnecting WebSocket client (`connection.ts`).
- `tests/` — Vitest suite testing bid ordering, challenge outcomes, turn rotation, elimination, winner detection, 2–4 player games, hidden information isolation, reconnection, invalid/duplicate commands, and rejection-sampling RNG fairness.

## Local Development & Human UI Testing

1. Install dependencies:
   ```bash
   npm install
   ```
2. Run the automated test suite and strict typechecks:
   ```bash
   npm run build
   npm test
   ```
3. Start the local Cloudflare Workers + Durable Objects dev server:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:8787` in your browser (or resize to a phone viewport in DevTools):
   - Enter a name and click **Create Game**.
   - On `localhost`, the lobby shows a **`+ Test Player Tab`** button — click it to open additional browser tabs as separate players (each tab keeps its own session in `sessionStorage`), so you can play a full 2–4 player game side-by-side and test bidding, challenges, reveal animations, elimination, and rematch.

## Hosting & Deployment

- **Web page (GitHub Pages):** `https://carlkcarlk.github.io/liars-dice/` (automatically deployed by `.github/workflows/pages.yml` on push to `main`).
- **Game rooms backend (Cloudflare Worker + Durable Objects):** `https://liars-dice.kadie-sites.workers.dev` (also serves static assets directly when visited or run locally via `npm run dev`).

### Deploy the Cloudflare Worker
#### Option 1: Direct deploy via Wrangler
```bash
npx wrangler login
npm run deploy
```

#### Option 2: Automated deploy via GitHub Actions
Add these secrets to your GitHub repository (`Settings → Secrets and variables → Actions`):
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_API_TOKEN` (with Workers Scripts Edit permissions)

Every push to `main` runs typecheck, Vitest, client build, and `wrangler deploy` via `.github/workflows/deploy.yml`.

### Enable GitHub Pages (one-time repo setting)
In GitHub (`Settings → Pages`), set **Source** to **GitHub Actions**. `.github/workflows/pages.yml` will build and publish `dist/client` to `https://carlkcarlk.github.io/liars-dice/`.
