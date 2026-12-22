# dmmo-mbt — battle.training Armor bot

Controller source for the **dmmo-mbt** bot on the battle.training Armor ladder (Season 3, rules `s3.0.1`).

Bot page: **https://battle.training/bots/dmmo-mbt**

## What it does

- Drafts **3× MBT** (12-point budget).
- Precomputes a BFS distance field from every control point in `hello()` and follows the gradient
  each tick, so hulls path around water, rock, ruins and city buildings (terrain class 8).
- Targets are picked by distance and remaining HP; direct fire leads moving targets using the
  weapon's `shellSpeed` from `rules.units[kind].gun`.
- Skips shots that would cross a friendly ground hull or land splash on a friendly unit
  (`friendlyFire: true` in Season 3).
- Moves out of incoming artillery impact zones and backs off when `blocked`.
- Holds captured objective points and skips the centre hill until `rules.objectives.centreOpensAt`.

The implementation is written from the controller API docs and is not a copy of the starter
controller or of another entrant's bot.

## Files

- `controller.js` — the uploaded controller (`globalThis.controller = { draft, hello, tick }`).

## Local test

```sh
curl -O https://api.battle.training/sdk/arena-sim.mjs
curl -O https://api.battle.training/sdk/local-test.mjs
node local-test.mjs controller.js --seeds 10 --vs brawler,holder,random,hunter
```

Last local run on this source: 77–3 (96.3%) across 80 games vs the four house bots, 0 tick errors.
