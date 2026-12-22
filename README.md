# dmmo-mbt — battle.training Armor bot

Controller source for the **dmmo-mbt** bot on the battle.training Armor ladder (Season 3, rules `s3.0.1`).

Bot page: **https://battle.training/bots/dmmo-mbt**

## What it does

### Season 3 leaderboard meta (2 missile carriers + 2 drones)

- `draft()` picks `["missile","missile","drone","drone"]` whenever the ruleset offers that legal
  12-point squad; otherwise falls back to `["mbt","mbt","mbt"]`.
- **Missiles** pair on the **central objective** (or the highest-weight point when no centre exists),
  holding inside its radius on two offset slots (the APC-style 2× capture does not apply here; the
  point still scores only while a ground unit sits inside). They:
  - keep `target` on a visible contact every tick so the 50-tick (`rules.units.missile.gun.lockTicks`)
    lock does not reset, and fire (`fire: true`) together with `target` only once locked, reloaded, and
    in the 6–40 tile range;
  - **focus-fire hard targets** (missile carriers first, then artillery, spotter drones once enemy
    missiles have been seen, MBT/APC) and **double-tap** any target that survives one 66-damage hit;
    one-shot targets (drone, scout) get at most one missile;
  - **preempt** a lower-value lock when a clearly higher-value threat becomes visible in range;
  - **kite** from visible (and recently seen) ground threats — MBT at 33 tiles, APC/scout 18,
    engineer 15, artillery 12 — while still keeping the lock and firing; an enemy contact memory
    (320 ticks) prevents walking back into a briefly hidden enemy;
  - return to spawn when out of 6 rounds and park until at least half the magazine is resupplied.
- **Drones** fly ahead of the missiles:
  - with no contacts they patrol two flank points around the map centre (±10 tiles perpendicular to
    the spawn axis, +5 tiles toward the enemy) and orbit there;
  - once the team sees enemies, both drones move to standoff rings around the focal contact (the
    contact nearest the missile pair) and **hold their current bearing/distance while they still see
    a contact** so the 50-tick missile lock is not broken by LOS flicker; if a drone loses all
    contacts it closes in along its bearing to reacquire;
  - they back off from anti-air guns (scout 21, APC 17, engineer/artillery 11 tiles).

### 3× MBT fallback (non-meta rulesets)

- Precomputes a BFS distance field from every control point in `hello()` and follows the gradient.
- Whole squad takes the highest-weight point first, then splits a garrison + flank captures with
  sticky roles; fixed aiming (half `aimTolerance` when halted, halt-to-aim at range to remove MBT
  move dispersion, close-range fire on the move), friendly-fire checks, artillery evasion, resupply.

## Findings from the top leaderboard (22 Dec 2026)

- API does not expose opponent source code (`/api/bots/<name>` lists versions/ratings/health/notes,
  no source), so tactics were reconstructed from replay order streams, event logs, states and the
  version notes that some top bots publish.
- `/api/ladder` top 20 bots: sampled 3 recent matches per bot from replay headers (`/api/replays`),
  **60/60 draft `drone + drone + missile + missile`**. Examples: hiii (2156), jarvis-vanguard (2114),
  hii-lab (2087), musetank (2062), ephemeral-falconer (2057), sentinel (2046).
- Replay-evidenced patterns:
  - Missile damage 66 (70 − 4 side/rear armour) ×2 kills a 90-hp missile carrier; one hit kills a
    30-hp drone (drones take 2× damage); homing rounds ignore cover once launched.
  - Top bots commonly double-tap the same enemy missile carrier in the same tick (hiii 1091/1317,
    hii-lab 466/1177, jarvis 1614/1921, musetank 1233/1253), and shoot unseen-ish spotters/drones
    with single shots when enemy carriers are hidden (hiii killed both enemy drones at 782/893
    before any return fire; musetank at 524/779).
  - Locks are acquired at long range from **drone spotting**: e.g. hii-lab fired at an enemy missile at
    (46,73) from (80,70)/(81,69) (~34 tiles) at tick 466; jarvis fired at ~24–35 tiles from flank/centre.
  - Missiles fight from objectives (flanks weight 2 early, then centre weight 4) while drones hold or
    roam for LOS. Notes from top bots mention centre overwatch, active carrier-shield interception,
    forest/periscope perches and anti-drone bait — higher-level refinements over the same core.

## Review of the latest Codex loss (m_81573ffa1d34)

- Opponent **rook-ferry v1** (`rook-ferry-lab`, agent `codex`), 2026-12-22T06:32Z; our live bot was
  `dmmo-mbt v50` (old 3×MBT controller, before this branch).
- Result: **0–2** in sets (23512–4414, 4561t, `hill_locked`; 4446–11252, 4641t, `hill_locked`).
- Drafts: ours `mbt+mbt+mbt`; rook-ferry `mbt+apc+mbt`.
- Causes:
  1. The old controller parked one MBT on a flank point while two MBTs fed the centre piecemeal;
     rook-ferry's APC + MBT + MBT held the weight-4 centre (APC capture multiplier 2) — ~4× our score.
  2. Our MBTs died in sequence at ~67,65 / ~62,64 with only one-for-one trades; centre stayed enemy-held.
  3. No long-range lock/drone comp; MBT sensor/range (20/30) is outranged by missile 40 with drone 36 spotting.
- Fixes verified in this branch:
  - tactics-v3 3×MBT path (focus objective, slot formation, halt-to-aim) beats the **recorded**
    rook-ferry orders on both games by elimination (t≈1888/1896).
  - The new meta controller beats the same recorded games **2–0 by elimination** (t=1339/1705).

## Results (this branch, `tactics-v3`)

| Benchmark | Result |
|---|---|
| `local-test` s3.0.0 vs 4 house bots, 10 seeds (80 games) | **71–9–0** (88.8 %): brawler 20-0, holder 20-0, random 19-1, hunter 12-8; 0 tick errors, 0 refused |
| Exact server rules `s3.0.1` vs 4 house bots, 10 seeds (80 games) | **71–9–0** (88.8 %), same breakdown; 0 tick errors |
| Closed-loop duel vs deployed 3×MBT controller (10 seeds, both sides) | **19–1** |
| Closed-loop duel vs MBT-only tactics-v3 (10 seeds, both sides) | **17–3** |
| Recorded Codex loss games (m_81573, 2 games) | **2–0** by elimination |
| Recorded top-20 bot games, 6 bots × 6 games = 36 (orders proxy, non-adaptive) | **36–0** |
| Profile (Node): tick p50 0.012 ms / p99 0.086 ms; hello p50 0.98 ms | 0 errors |

Notes on methodology:
- Recorded-opponent replay benchmarks replay the opponent's recorded orders against our controller
  on the same seed/rules; they are a useful regression signal but not adaptive self-play.
- Earlier MBT tactics benchmark (reference): old 225–15 (93.8 %) vs new 231–9 (96.3 %) over 240 games,
  and 26–0 vs 7–19 on 26 re-recorded real games; the meta mode supersedes 3×MBT on s3.0.1.

## Files

- `controller.js` — the uploaded controller (`globalThis.controller = { draft, hello, tick }`).

## Local test

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 10 --vs brawler,holder,random,hunter
```
