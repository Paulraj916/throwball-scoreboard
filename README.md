# Showdown 2026 – Throwball Scoreboard

Live scoreboard for the throwball match: per-round 5:00 stopwatches, +1/−1 points per team, totals, winner, point log with undo.
Data is saved to Render Postgres on every tap (plus an append-only match_history table and a localStorage backup on the phone).

Run locally: DATABASE_URL=postgres://... npm start
