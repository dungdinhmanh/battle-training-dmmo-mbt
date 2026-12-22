# dmmo-mbt — battle.training Armor bot

Controller source for the **dmmo-mbt** bot on the battle.training Armor ladder (Season 3, rules `s3.0.1`).

Bot page: **https://battle.training/bots/dmmo-mbt**

## What it does

- Drafts **3× MBT** (12-point budget).
- Precomputes a BFS distance field from every control point in `hello()` and follows the gradient
  each tick, so hulls path around water, rock, ruins and city buildings.
- **Adaptive objective roles** (replay-driven):
  1. The whole squad takes the highest-weight point first (the centre hill even before `centreOpensAt`),
     using a 3-slot triangle around the point to keep firing lanes clear.
  2. Once that point is held by us, has no enemy inside its radius and another point is still open,
     one unit garrisons it and the other two split to the remaining points.
  3. Roles are sticky — no per-tick objective re-evaluation (the old controller oscillated at the
     edge of a held point). If a garrison dies, a unit on a lower-weight, non-engaged point backfills
     the vacated higher-value point.
- **Aiming**:
  - Direct fire leads moving contacts with the weapon's `shellSpeed` from `rules.units[kind].gun`.
  - Moving/turning an MBT adds ±3.5° deterministic dispersion (`moveDispersion`), so at range the
    hull halts (`throttle 0`, `steer 0`), settles to `speed === 0`, waits for a half-`aimTolerance`
    turret alignment and fires cleanly; inside 25 % of max range (≈7 tiles) it fires on the move.
  - Stationary shots require a tighter turret tolerance (half `aimTolerance`).
- Skips shots that would cross a friendly ground hull or splash a friendly unit (`friendlyFire: true`).
- Evades incoming artillery impact zones, reverses out of blocks, and sends an empty MBT home to
  resupply at spawn until it has 1/3 of its magazine.

## Results (this branch, `tactics-v3`)

| Benchmark | Old (main) | New (`tactics-v3`) |
|---|---|---|
| Local vs 4 house bots, 30 seeds, 240 games | 225–15 (93.8 %) | **231–9 (96.3 %)** |
| Re-recorded real opponent orders, 13 real losses/draws × 2 games = 26 games | 7–19, Σ objective diff −97,637 | **26–0, Σ objective diff +191,782** |
| Exact server rules `s3.0.1`, 3 seeds × 4 house bots × 2 sides | — | **24–0–0**, 0 tick errors |

The old baseline reproduced its original recorded games exactly (7–19) when replayed against the
recorded opponent orders, confirming the replay harness is faithful. The real-game re-runs use the
opponents' recorded orders (non-adaptive proxy), so +191k objective margin is an indication, not a
ladder prediction.

## Files

- `controller.js` — the uploaded controller (`globalThis.controller = { draft, hello, tick }`).

## Local test

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 10 --vs brawler,holder,random,hunter
```
