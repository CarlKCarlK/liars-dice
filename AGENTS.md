# Agent Notes

- **Cloudflare guardrail:** The user's Cloudflare account holds unrelated domains and Workers. Never modify, list-delete, or touch any other domains or Workers — only operate on the `liars-dice` Worker defined in `wrangler.jsonc`.
- **Architecture:** Keep game rules (`src/game/`) decoupled from Cloudflare APIs and from the reusable room/lobby/QR/connection infrastructure (`src/room/`, `src/client/qr.ts`, `src/client/connection.ts`).
- **Verification:** Run `npm run build && npm test` after changes.
