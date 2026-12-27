# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed, over predictions, leaderboard, fan chat and "Ask the match". The demo match (`demo`) is simulated and loops forever, one ball every 2.5 seconds.

## Setup
Needs Node 22.13 or newer.

```bash
npm install
npm start          # http://localhost:3000
npm test           # unit and contract tests
npm run load -- https://your-live-link 50 30   # 50-client delivery check
```
To use a `.env` file (see `.env.example`): `node --env-file=.env server.js`.

## Test logins
| Role | Email | Password |
| --- | --- | --- |
| Fan | fan@krikbuzz.test | Fan@12345 |
| Admin | admin@krikbuzz.test | Admin@12345 |

These are deliberately public demo accounts for evaluation. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first start for anything real.

## API
| Method and path | Notes |
| --- | --- |
| `GET /api/health` | `{"status":"ok"}` |
| `POST /api/auth/signup`, `/login` | returns `token`, `user` |
| `GET /api/matches`, `/api/matches/:id` | score, next open over, innings summary |
| `GET /api/matches/:id/balls?since=` | every stored ball after `seq` |
| `POST /api/matches/:id/predictions` | `{innings, over (1-20), bucket}`; 409 if locked or repeated |
| `GET /api/matches/:id/leaderboard` | |
| `GET, POST /api/matches/:id/chat` | 429 over 5 per 10 s, 422 if abusive |
| `POST /api/matches/:id/ask` | `{question}` returns `{answer, answered}` |
| `POST /api/matches/:id/simulate` | admin only; optional `{runs, extra, wicket}` |
| `WS /ws?matchId=demo&since=` | replay, then live `ball` messages |

## Feature status
| Item | Status |
| --- | --- |
| M1 to M7 | Built |
| G1 Redis fan-out | Not built |
| G2 Innings summary with 3 highlights | Built, computed from data (not written by the LLM) |
| Bonus: offline scorecard (PWA) | Built |
| Bonus: voice "Ask the match" | Built (browsers with speech recognition) |
| Bonus: push notifications | Not built |

## Known limits
- On a free host the disk is temporary: a restart or redeploy clears users, predictions and chat. Use a persistent disk and `DB_PATH` to keep them.
- A ball shows AI commentary only when the model's line is ready and passes the fact check. Otherwise it shows a template line. The daily cap keeps usage inside free limits, so long sessions fall back to templates. Each ball has `commentarySource` (`ai` or `template`).
- The last 50,000 balls are kept.

## AI usage log
| Where | How AI was used |
| --- | --- |
| Building the project | Claude (Anthropic) generated the code, tests and documents from the problem statement |
| Running app | An LLM (default `openai/gpt-oss-20b` on Groq) writes commentary lines, moderates chat and classifies questions the rules do not match |

The running app never lets the LLM supply a number. See ARCHITECTURE.md.
