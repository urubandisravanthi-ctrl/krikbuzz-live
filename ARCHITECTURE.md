# Architecture

```mermaid
flowchart LR
  F[Fans: mobile web] -- REST --> A[HTTP API]
  F <-- WebSocket --> H[WebSocket hub]
  S[Ball simulator] --> D[(SQLite)]
  S --> H
  A --> D
  A -- moderate, classify --> L[LLM]
  S -. commentary in background .-> L
```
One Node process. The only runtime dependency is `ws`.

## Data model
| Table | Columns | Key rule |
| --- | --- | --- |
| users | id, email, name, pass, role | email unique |
| balls | match_id, seq, game, innings, over, data (JSON) | primary key (match_id, seq) |
| predictions | user_id, match_id, game, innings, over, bucket, points | unique per user per over |
| chat | id, match_id, user_id, name, text, at | |
| settings | key, value | token secret |

`game` counts simulator loops, so the same over number in the next loop is a new prediction.

## Reconnect replay
The client sends its last `seq`. The server reads every later ball, sends them, then adds the socket to the live set, all in one synchronous block. Node runs one thing at a time, so no new ball can slip in between. The client also ignores any `seq` it already has.

## Stopping invented statistics
1. "Ask the match": rules pick an intent; if none match, the LLM may only choose a label from a fixed list. Code computes the answer from stored balls. Anything else is refused.
2. Commentary: the model gets names and the result only. A line with digits, number words, a wrong four, six or wicket claim, or another player's name is replaced by a template. This is a filter, not a proof: a descriptive claim could still pass.

## Predictions
The server locks an over as soon as any delivery in it exists, including a wide. The database unique rule blocks duplicates. Scoring: 10 for the right bucket, 3 for a neighbouring bucket.

## Security
scrypt password hashes, signed expiring tokens, role read from the database on each request, signup always creates a fan, parameterised SQL, chat rendered as text only, request size limits.

## Trade-offs
| Choice | Why | Cost |
| --- | --- | --- |
| SQLite | no extra service | one instance; temporary on free hosts |
| One process | simple, fast fan-out | a restart drops all sockets (they replay) |
| Template first, AI when ready | the feed never waits | not every line is AI-written |
| Moderation fails open | chat survives an LLM outage | only the word list applies then |

## What breaks first at 100,000 fans
1. One process holding every socket: memory and the send loop for each ball. At one ball per 2.5 s and about 500 bytes, that is about 160 Mbit/s of outbound data.
2. Reconnect storms, each running a replay query (the client already backs off with random jitter).
3. SQLite writes for predictions and chat.

Fix, in order: several WebSocket instances behind a load balancer with Redis pub/sub, one separate simulator, an in-memory replay buffer, Postgres, and batched chat messages.
