# Game Night Scores

Score tracker for game nights (PWA), with built-in support for **1000 Bommen & Granaten**.

- Start a game night and let others join from their phone with a 4-digit code (live sync through Firebase).
- Turn-by-turn scoring with undo and an editable score sheet.
- Dice calculator for 1000 Bommen & Granaten: pirate cards, full chest, pirate ship, Skull Island (penalty for the other players).
- End rules per game: instant win, finish the round, or "everyone else gets one more turn and the leader must hold the lead" (the 6000-point rule).
- "Tonight" leaderboard (king of the night) and all-time records per game.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup |
| `styles.css` | Styling (dark/light mode follows the device) |
| `app.js` | UI, Firebase sync |
| `logic.js` | Pure scoring logic (derives the game state from the turn log) |
| `sw.js` | Service worker (offline fallback, network-first so updates arrive immediately) |

No build step: deploy the folder as-is, e.g. `firebase deploy --only hosting`.
