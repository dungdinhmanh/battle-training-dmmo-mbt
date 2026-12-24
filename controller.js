// battle.training — Armor controller (Season 3 s3.0.1)
// Leaderboard meta mode: drafts 2 missile carriers + 2 drones (the composition
// used by every top-20 bot); drones hold steady LOS for 50-tick locks; missiles
// focus-fire high-value targets (missile > artillery > spotter drone > MBT/APC),
// double-tap hard targets, preempt lower-value locks, kite ground threats and
// hold the central objective. Falls back to 3x MBT tactics on rulesets without
// missile/drone: whole squad takes the highest-weight point first, then splits
// a garrison + flank captures with sticky roles, fixed aiming and resupply.

const FP = 65536;
const FULL = 4096;
const DRAFT = ["mbt", "mbt", "mbt"];
const META_DRAFT = ["missile", "missile", "drone", "drone"];

let R = null;
let MAP = null;
let SIDE = 0;
let W = 0;
let H = 0;
let TERRAIN = null;
let FIELDS = [];
let LOCK_OPEN = 0;
let CENTER_W = 4;
let HAS_CENTER_LOCK = false;

// Season 3 leaderboard meta: 2 missile carriers + 2 spotting drones.
let META = false;
let CENTER_IDX = -1;
let FOE_SPAWN = null;
let ATK_DIR = { x: 1, y: 0 };
let ATK_PERP = { x: 0, y: 1 };
let MAP_CENTER_P = [0, 0];
let META_OBJ = -1;
let META_FLANK_HELD_AT = 0;
let META_HAD_FLANK = false;
const DRONE_WING = new Map();
const SEEN_KINDS = new Set();
const META_TARGET = new Map();
const META_RESUPPLY = new Set();
const ENEMY_MEM = new Map();
const AIM_TRACK = new Map();
let AIM_DELAY_TICKS = 0;

const stall = new Map();
const ASSIGNED = new Map();
let PRIMARY = -1;
let SPLIT_DONE = false;
const resupplyMode = new Set();
let HOME = null;
let HOME_FIELD = null;
const RESUPPLY_STOP = 0.75; // tiles from home centre
let lastSmoke = -999;
let lastMine = -999;

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function tileOf(v) { return Math.floor(v / FP); }
function centreOf(t) { return Math.round((t + 0.5) * FP); }
function angleTo(ax, ay, bx, by) {
  return Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
}
function angDiff(a, b) {
  let d = (b - a) & (FULL - 1);
  return d > FULL / 2 ? d - FULL : d;
}
function cosA(a) { return Math.cos((a / FULL) * 2 * Math.PI); }
function sinA(a) { return Math.sin((a / FULL) * 2 * Math.PI); }
function passableT(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return (R.terrainSpeed[TERRAIN[ty * W + tx]] ?? 0) > 0;
}
function passableFP(x, y) {
  return passableT(tileOf(x), tileOf(y));
}

function buildField(tx, ty) {
  const f = new Uint16Array(W * H);
  f.fill(65535);
  let sx = tx, sy = ty;
  if (!passableT(sx, sy)) {
    let found = false;
    for (let r = 1; r < 30 && !found; r++) {
      for (let dy = -r; dy <= r && !found; dy++) {
        for (let dx = -r; dx <= r && !found; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = tx + dx, ny = ty + dy;
          if (passableT(nx, ny)) { sx = nx; sy = ny; found = true; }
        }
      }
    }
    if (!found) return f;
  }
  const q = new Int32Array(W * H);
  let head = 0, tail = 0;
  const s = sy * W + sx;
  f[s] = 0;
  q[tail++] = s;
  while (head < tail) {
    const i = q[head++];
    const x = i % W;
    const y = (i - x) / W;
    const nd = f[i] + 1;
    if (x > 0) { const j = i - 1; if (f[j] === 65535 && passableT(x - 1, y)) { f[j] = nd; q[tail++] = j; } }
    if (x < W - 1) { const j = i + 1; if (f[j] === 65535 && passableT(x + 1, y)) { f[j] = nd; q[tail++] = j; } }
    if (y > 0) { const j = i - W; if (f[j] === 65535 && passableT(x, y - 1)) { f[j] = nd; q[tail++] = j; } }
    if (y < H - 1) { const j = i + W; if (f[j] === 65535 && passableT(x, y + 1)) { f[j] = nd; q[tail++] = j; } }
  }
  return f;
}

function fieldAt(fi, u) {
  const tx = tileOf(u.x), ty = tileOf(u.y);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return 999;
  const v = fi[ty * W + tx];
  return v === 65535 ? 999 : v;
}

function waypoint(u, fi) {
  const tx = tileOf(u.x), ty = tileOf(u.y);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return null;
  let cur = fi[ty * W + tx];
  if (cur === 65535) {
    let best = null, bd = 1e9;
    for (let r = 1; r <= 8 && !best; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = tx + dx, ny = ty + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          if (fi[ny * W + nx] < 65535) {
            const dd = Math.hypot(dx, dy);
            if (dd < bd) { bd = dd; best = [nx, ny]; }
          }
        }
      }
    }
    if (!best) return null;
    return [centreOf(best[0]), centreOf(best[1])];
  }
  let best = null, bestScore = 1e9;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = tx + dx, ny = ty + dy;
      if (!passableT(nx, ny)) continue;
      if (dx && dy && (!passableT(tx + dx, ty) || !passableT(tx, ty + dy))) continue;
      const nf = fi[ny * W + nx];
      if (nf >= cur) continue;
      const cx = centreOf(nx), cy = centreOf(ny);
      const dd = Math.hypot(cx - u.x, cy - u.y) / FP;
      const score = nf * 10 + dd;
      if (score < bestScore) { bestScore = score; best = [cx, cy]; }
    }
  }
  if (best) return best;
  return [centreOf(tx), centreOf(ty)];
}

function clearAhead(u, ang) {
  const c = cosA(ang), s = sinA(ang);
  for (const ahead of [FP * 0.8, FP * 1.6]) {
    if (!passableFP(u.x + c * ahead, u.y + s * ahead)) return false;
  }
  return true;
}

function steerTo(u, spec, wx, wy, o, allowFan) {
  let want = angleTo(u.x, u.y, wx, wy);
  // gentle separation from friendly ground units ahead
  for (const f of o.units) {
    if (!f.alive || f.id === u.id || f.kind === "drone") continue;
    const dx = f.x - u.x, dy = f.y - u.y;
    const dd = Math.hypot(dx, dy) / FP;
    if (dd < 2.4) {
      const fa = angleTo(u.x, u.y, f.x, f.y);
      if (Math.abs(angDiff(want, fa)) < 700) {
        want = (want + ((u.id & 1) ? 420 : -420)) & (FULL - 1);
        break;
      }
    }
  }
  if (allowFan && !clearAhead(u, want)) {
    for (const off of [341, 683, 1024, 1365]) {
      if (clearAhead(u, (want + off) & (FULL - 1))) { want = (want + off) & (FULL - 1); break; }
      if (clearAhead(u, (want - off) & (FULL - 1))) { want = (want - off) & (FULL - 1); break; }
    }
  }
  const d = angDiff(u.heading, want);
  const steer = clamp(Math.round((d * FP) / Math.max(1, spec.turnRate)), -FP, FP);
  const ad = Math.abs(d);
  const throttle = ad > 512 ? Math.round(FP * 0.15) : ad > 256 ? Math.round(FP * 0.5) : FP;
  return { steer, throttle };
}

function predictPos(c, u, spec) {
  const dx = c.x - u.x, dy = c.y - u.y;
  const dFP = Math.hypot(dx, dy);
  let ticks;
  if (spec.gun.mode === "indirect") ticks = 40 + dFP / FP;
  else ticks = dFP / Math.max(1, spec.gun.shellSpeed || 131072);
  if (ticks > 160) ticks = 160;
  const sp = c.speed || 0;
  const vx = cosA(c.heading) * sp;
  const vy = sinA(c.heading) * sp;
  return [clamp(Math.round(c.x + vx * ticks), FP * 0.5, (W - 0.5) * FP), clamp(Math.round(c.y + vy * ticks), FP * 0.5, (H - 0.5) * FP)];
}

function lineClear(u, tx, ty, o, marginTiles) {
  if (!R.friendlyFire) return true;
  const vx = tx - u.x, vy = ty - u.y;
  const l2 = vx * vx + vy * vy;
  if (l2 < 1) return true;
  for (const f of o.units) {
    if (!f.alive || f.id === u.id || f.kind === "drone") continue;
    let t = ((f.x - u.x) * vx + (f.y - u.y) * vy) / l2;
    if (t <= 0.03 || t >= 0.99) continue;
    const px = u.x + vx * t, py = u.y + vy * t;
    const d = Math.hypot(f.x - px, f.y - py) / FP;
    const fr = (R.units[f.kind].radius || 0) / FP;
    if (d < fr + marginTiles) return false;
  }
  return true;
}

function nearFriend(tx, ty, u, o, radiusTiles) {
  for (const f of o.units) {
    if (!f.alive || f.id === u.id || f.kind === "drone") continue;
    const fr = (R.units[f.kind].radius || 0) / FP;
    if (Math.hypot(f.x - tx, f.y - ty) / FP < radiusTiles + fr) return true;
  }
  return false;
}

function visibleInRange(u, contacts, spec, maxR, minR, antiAirOk) {
  const out = [];
  for (const c of contacts) {
    if (c.kind === "drone" && !antiAirOk) continue;
    const d = Math.hypot(c.x - u.x, c.y - u.y) / FP;
    if (d <= maxR && d >= minR) out.push({ c, d });
  }
  return out;
}

function pickTarget(list) {
  let t = null, bs = Infinity;
  for (const it of list) {
    const c = it.c;
    let s = it.d * (0.4 + (c.hpFrac || 0) / 65536);
    if (c.kind === "artillery" || c.kind === "missile" || c.kind === "drone") s *= 0.72;
    if (c.kind === "scout") s *= 0.85;
    if (s < bs) { bs = s; t = c; }
  }
  return t;
}

function rememberContacts(o) {
  for (const c of o.contacts || []) {
    SEEN_KINDS.add(c.kind);
    ENEMY_MEM.set(c.id, {
      id: c.id,
      kind: c.kind,
      x: c.x,
      y: c.y,
      heading: c.heading || 0,
      speed: c.speed || 0,
      tick: o.tick,
    });
  }
  for (const [id, m] of Array.from(ENEMY_MEM.entries())) {
    if (o.tick - m.tick > 320) ENEMY_MEM.delete(id);
  }
}

function predictedMemoryPoint(m, o) {
  const age = Math.min(80, Math.max(0, o.tick - m.tick));
  const x = clamp(Math.round(m.x + cosA(m.heading) * (m.speed || 0) * age), FP * 0.5, (W - 0.5) * FP);
  const y = clamp(Math.round(m.y + sinA(m.heading) * (m.speed || 0) * age), FP * 0.5, (H - 0.5) * FP);
  return [x, y];
}

function preaimPoint(u, spec, o) {
  const gun = spec.gun || {};
  if (gun.mode !== "direct" || gun.lockTicks || u.kind === "engineer" || u.kind === "drone") return null;
  const maxR = (gun.maxRange || 0) / FP;
  const minR = (gun.minRange || 0) / FP;
  let best = null;
  let bestScore = Infinity;
  for (const m of ENEMY_MEM.values()) {
    const age = o.tick - m.tick;
    if (age > 120) continue;
    const p = predictedMemoryPoint(m, o);
    const d = Math.hypot(p[0] - u.x, p[1] - u.y) / FP;
    if (d < minR || d > maxR) continue;
    const score = age * 0.05 + d;
    if (score < bestScore) {
      bestScore = score;
      best = p;
    }
  }
  if (!best && FOE_SPAWN) {
    const d = Math.hypot(FOE_SPAWN[0] - u.x, FOE_SPAWN[1] - u.y) / FP;
    if (d >= minR && d <= maxR) best = FOE_SPAWN;
  }
  return best;
}

function trackAimTarget(u, tgt, o) {
  let rec = AIM_TRACK.get(u.id);
  if (!rec || rec.id !== tgt.id) {
    rec = { id: tgt.id, firstTick: o.tick, lastTick: o.tick };
  } else {
    rec.lastTick = o.tick;
  }
  AIM_TRACK.set(u.id, rec);
  return rec;
}

function fireOrders(u, spec, o, order) {
  // Returns true when the hull should hold still this tick to aim/fire cleanly.
  let wantHalt = false;
  const contacts = o.contacts || [];
  if (!contacts.length) return false;
  const gun = spec.gun || { mode: "none" };

  // Missile carrier (lock-on)
  if (gun.lockTicks) {
    let tgt = null;
    if (u.lockTarget) {
      for (const c of contacts) if (c.id === u.lockTarget) { tgt = c; break; }
    }
    if (!tgt) {
      let bd = Infinity;
      for (const c of contacts) {
        const d = Math.hypot(c.x - u.x, c.y - u.y);
        if (d < bd) { bd = d; tgt = c; }
      }
    }
    if (tgt) {
      order.target = tgt.id;
      const d = Math.hypot(tgt.x - u.x, tgt.y - u.y) / FP;
      if (u.reload === 0 && u.ammo !== 0 && u.lockTicks >= gun.lockTicks && d >= gun.minRange / FP && d <= gun.maxRange / FP) {
        order.fire = true;
      }
    }
    return false;
  }

  let mainFired = false;
  if (gun.mode === "direct") {
    const maxR = gun.maxRange / FP;
    const list = visibleInRange(u, contacts, spec, maxR, gun.minRange / FP, !!gun.antiAir);
    const tgt = pickTarget(list);
    if (tgt) {
      const rec = trackAimTarget(u, tgt, o);
      const pred = predictPos(tgt, u, spec);
      order.aimAt = pred;
      const err = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, pred[0], pred[1])));
      const splashT = (gun.splash || 0) / FP;
      const clear = lineClear(u, pred[0], pred[1], o, 0.35) &&
        !(splashT > 0 && nearFriend(pred[0], pred[1], u, o, splashT + 0.5));
      const settled = o.tick - rec.firstTick >= AIM_DELAY_TICKS;
      if (settled && u.reload === 0 && u.ammo !== 0 && clear) {
        // Moving/turning the hull adds deterministic spread (mbt: ±3.5°).
        // - stationary: wait for a tight turret alignment (half aimTolerance) and zero dispersion;
        // - moving, close range: keep moving, target is big enough for the normal tolerance;
        // - moving, far: stop the hull (throttle/steer 0), settle, then fire cleanly.
        const dTgt = Math.hypot(pred[0] - u.x, pred[1] - u.y) / FP;
        const aimTol = Math.max(2, Math.floor(gun.aimTolerance * 0.5));
        const closeR = Math.min(8, maxR * 0.25);
        if (u.speed === 0) {
          wantHalt = true;
          if (err <= aimTol) {
            order.fire = pred;
            mainFired = true;
          }
        } else if (dTgt <= closeR && err <= gun.aimTolerance) {
          order.fire = pred;
          mainFired = true;
        } else {
          wantHalt = true;
        }
      }
    }
  } else if (gun.mode === "indirect") {
    const list = visibleInRange(u, contacts, spec, gun.maxRange / FP, gun.minRange / FP, false);
    const tgt = pickTarget(list);
    if (tgt) {
      const pred = predictPos(tgt, u, spec);
      order.aimAt = pred;
      const splashT = (gun.splash || 0) / FP;
      if (u.reload === 0 && u.ammo !== 0 &&
          !nearFriend(pred[0], pred[1], u, o, splashT + 1.0)) {
        order.fire = pred;
        mainFired = true;
      }
    }
  }

  // secondary weapon (engineer MG, artillery MG)
  if (!mainFired && spec.secondary && u.reload2 === 0) {
    const sec = spec.secondary;
    const maxR = sec.maxRange / FP;
    const list = visibleInRange(u, contacts, spec, maxR, 0, sec.antiAir !== false);
    let tgt = null, bd = Infinity;
    for (const it of list) { if (it.d < bd) { bd = it.d; tgt = it.c; } }
    if (tgt) {
      if (gun.mode === "direct") {
        // engineer: MG fires straight along hull; artillery: turret
        if (u.kind === "engineer") {
          const wa = angleTo(u.x, u.y, tgt.x, tgt.y);
          if (Math.abs(angDiff(u.heading, wa)) <= sec.aimTolerance && lineClear(u, tgt.x, tgt.y, o, 0.2)) {
            order.fire = true;
          }
        } else {
          const pred = predictPos(tgt, u, sec);
          order.aimAt = pred;
          const err = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, pred[0], pred[1])));
          if (err <= sec.aimTolerance && lineClear(u, pred[0], pred[1], o, 0.2)) order.fire = true;
        }
      }
    }
  }
  return wantHalt;
}

function objectiveChoice(u, o) {
  const tx = tileOf(u.x), ty = tileOf(u.y);
  let best = -1, bs = -1;
  for (let i = 0; i < o.objectives.length; i++) {
    const ob = o.objectives[i];
    if (HAS_CENTER_LOCK && ob.weight >= CENTER_W && o.tick < LOCK_OPEN) continue;
    let fv = 999;
    if (tx >= 0 && ty >= 0 && tx < W && ty < H) {
      const rv = FIELDS[i][ty * W + tx];
      if (rv < 65535) fv = rv;
    }
    let w = ob.weight * (u.kind === "apc" ? 2 : 1);
    let score = w / (1 + fv * 0.08);
    if (ob.owner === SIDE && ob.state === "held") score *= 0.12;
    else if (ob.state === "contested") score *= 1.15;
    if (score > bs) { bs = score; best = i; }
  }
  return best;
}

function choosePrimary(o) {
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  let best = 0, bs = -Infinity;
  for (let i = 0; i < o.objectives.length; i++) {
    const ob = o.objectives[i];
    const tcx = ob.x / FP, tcy = ob.y / FP;
    // highest weight wins; ties go to the point closest to the map centre
    const s = ob.weight * 1000 - Math.hypot(tcx - cx, tcy - cy);
    if (s > bs) { bs = s; best = i; }
  }
  return best;
}

function updateAssignments(o) {
  const alive = o.units.filter(u => u.alive && u.kind !== "drone");
  const aliveIds = new Set(alive.map(u => u.id));
  for (const id of Array.from(ASSIGNED.keys())) if (!aliveIds.has(id)) ASSIGNED.delete(id);
  const m = o.objectives.length;
  if (!m) return;
  if (PRIMARY < 0 || PRIMARY >= m) PRIMARY = choosePrimary(o);

  if (!SPLIT_DONE) {
    // Phase 1: whole squad fights for the primary (highest-weight) point,
    // even before the centre opens, so it captures immediately at tick 500.
    for (const u of alive) ASSIGNED.set(u.id, PRIMARY);
    const ob = o.objectives[PRIMARY];
    if (alive.length >= 2 && ob.owner === SIDE && ob.state === "held") {
      let enemyNear = false;
      for (const c of o.contacts || []) {
        if (Math.hypot(c.x - ob.x, c.y - ob.y) <= ob.radius + FP) { enemyNear = true; break; }
      }
      if (!enemyNear) {
        const others = [];
        for (let i = 0; i < m; i++) {
          if (i === PRIMARY) continue;
          const oo = o.objectives[i];
          if (oo.owner === SIDE && oo.state === "held") continue;
          others.push(i);
        }
        if (others.length) {
          SPLIT_DONE = true;
          // Keep the closest unit as garrison on the primary point.
          let gar = null, gd = Infinity;
          for (const u of alive) {
            const d = Math.hypot(u.x - ob.x, u.y - ob.y);
            if (d < gd) { gd = d; gar = u; }
          }
          const movers = alive.filter(u => u !== gar);
          others.sort((a, b) => o.objectives[b].weight - o.objectives[a].weight);
          const used = new Set();
          for (const oi of others) {
            let bestU = null, bd = Infinity;
            for (const u of movers) {
              if (used.has(u.id)) continue;
              const d = fieldAt(FIELDS[oi], u);
              if (d < bd) { bd = d; bestU = u; }
            }
            if (!bestU) break;
            ASSIGNED.set(bestU.id, oi);
            used.add(bestU.id);
          }
          for (const u of movers) if (!used.has(u.id)) ASSIGNED.set(u.id, PRIMARY);
          if (gar) ASSIGNED.set(gar.id, PRIMARY);
        }
      }
    }
    return;
  }

  // Phase 2: sticky roles; only backfill a vacated higher-value point by
  // pulling a unit off a lower-weight (non-engaged) point.
  for (const u of alive) if (!ASSIGNED.has(u.id)) ASSIGNED.set(u.id, PRIMARY);
  const covered = new Set();
  for (const u of alive) covered.add(ASSIGNED.get(u.id));
  for (let i = 0; i < m; i++) {
    if (covered.has(i)) continue;
    const w = o.objectives[i].weight;
    let cand = null, bd = Infinity;
    for (const u of alive) {
      const cur = ASSIGNED.get(u.id);
      if (cur === i) continue;
      const cw = o.objectives[cur]?.weight ?? 0;
      if (cw >= w) continue;
      const cob = o.objectives[cur];
      let engaged = false;
      for (const c of o.contacts || []) {
        if (Math.hypot(c.x - cob.x, c.y - cob.y) <= cob.radius) { engaged = true; break; }
      }
      if (engaged) continue;
      const d = fieldAt(FIELDS[i], u);
      if (d < bd) { bd = d; cand = u; }
    }
    if (cand) {
      covered.delete(ASSIGNED.get(cand.id));
      ASSIGNED.set(cand.id, i);
      covered.add(i);
    }
  }
}

function holdPoint(u, o, ob, oi) {
  const mates = [];
  for (const v of o.units) {
    if (v.alive && v.kind !== "drone" && ASSIGNED.get(v.id) === oi) mates.push(v);
  }
  if (mates.length <= 1) return [ob.x, ob.y];
  mates.sort((a, b) => a.id - b.id);
  const idx = Math.max(0, mates.findIndex(v => v.id === u.id));
  const ang = ((idx * FULL) / mates.length + (SIDE ? FULL / 2 : 0)) & (FULL - 1);
  const off = ob.radius * 0.45;
  return [ob.x + Math.round(cosA(ang) * off), ob.y + Math.round(sinA(ang) * off)];
}

function engineerAbilities(u, o, order) {
  if (u.kind !== "engineer") return;
  const ch = u.charges || {};
  const contacts = o.contacts || [];
  let nearest = Infinity;
  for (const c of contacts) {
    const d = Math.hypot(c.x - u.x, c.y - u.y) / FP;
    if (d < nearest) nearest = d;
  }
  if (!order.ability && nearest < 13 && (ch.smoke || 0) > 0 && o.tick - lastSmoke > 80) {
    order.ability = "smoke";
    lastSmoke = o.tick;
  } else if (!order.ability && nearest > 12 && (ch.mine || 0) > 0 && o.tick - lastMine > 35) {
    order.ability = "mine";
    lastMine = o.tick;
  }
}

function droneMove(u, spec, o, order) {
  const contacts = o.contacts || [];
  let goal;
  if (contacts.length) {
    let c = null, bd = Infinity;
    for (const k of contacts) {
      const d = Math.hypot(k.x - u.x, k.y - u.y);
      if (d < bd) { bd = d; c = k; }
    }
    const aa = c.kind === "scout" || c.kind === "apc" || c.kind === "engineer";
    const orad = aa ? 13 : 8;
    const ang = ((o.tick * 6) + u.id * 977) & (FULL - 1);
    goal = [c.x + cosA(ang) * orad * FP, c.y + sinA(ang) * orad * FP];
  } else {
    const oi = objectiveChoice(u, o);
    const ob = o.objectives[oi >= 0 ? oi : 0];
    goal = [ob.x, ob.y];
  }
  const gx = clamp(Math.round(goal[0]), FP * 2, (W - 2) * FP);
  const gy = clamp(Math.round(goal[1]), FP * 2, (H - 2) * FP);
  const want = angleTo(u.x, u.y, gx, gy);
  const d = angDiff(u.heading, want);
  order.steer = clamp(Math.round((d * FP) / Math.max(1, spec.turnRate)), -FP, FP);
  order.throttle = Math.abs(d) > 300 ? Math.round(FP * 0.35) : FP;
}

function setupMeta(h) {
  const cx = Math.round((W / 2) * FP), cy = Math.round((H / 2) * FP);
  MAP_CENTER_P = [cx, cy];
  CENTER_IDX = -1;
  let best = Infinity;
  for (let i = 0; i < h.objectives.length; i++) {
    const ob = h.objectives[i];
    const d = Math.hypot(ob.x - cx, ob.y - cy);
    if (d < best) { best = d; CENTER_IDX = i; }
  }
  if (CENTER_IDX < 0 || best > 12 * FP) {
    let bw = -1;
    CENTER_IDX = -1;
    for (let i = 0; i < h.objectives.length; i++) {
      if (h.objectives[i].weight > bw) { bw = h.objectives[i].weight; CENTER_IDX = i; }
    }
  }
  const sp0 = MAP.spawns ? MAP.spawns[SIDE] : null;
  const sp1 = MAP.spawns ? MAP.spawns[1 - SIDE] : null;
  if (sp0 && sp1) {
    const dx = sp1[0] - sp0[0], dy = sp1[1] - sp0[1];
    const len = Math.hypot(dx, dy) || 1;
    ATK_DIR = { x: dx / len, y: dy / len };
    ATK_PERP = { x: -ATK_DIR.y, y: ATK_DIR.x };
    FOE_SPAWN = [Math.round((sp1[0] + 0.5) * FP), Math.round((sp1[1] + 0.5) * FP)];
  } else {
    ATK_DIR = { x: SIDE ? -1 : 1, y: 0 };
    ATK_PERP = { x: 0, y: 1 };
    FOE_SPAWN = [cx, cy];
  }
  DRONE_WING.clear();
  const ds = (h.units || []).filter(u => u.kind === "drone").slice().sort((a, b) => a.id - b.id);
  for (let i = 0; i < ds.length; i++) DRONE_WING.set(ds[i].id, i % 2 === 0 ? -1 : 1);
  SEEN_KINDS.clear();
  META_TARGET.clear();
  META_RESUPPLY.clear();
  ENEMY_MEM.clear();
  META_OBJ = -1;
  META_FLANK_HELD_AT = 0;
  META_HAD_FLANK = false;
}

function pickMetaObjectiveInitial(o) {
  const n = o.objectives.length;
  if (!n) return -1;
  const center = CENTER_IDX;
  let maxFlank = 0;
  for (let i = 0; i < n; i++) if (i !== center) maxFlank = Math.max(maxFlank, o.objectives[i].weight);
  if (center >= 0 && center < n) return center;
  const from = HOME || MAP_CENTER_P;
  const fromObj = { x: from[0], y: from[1] };
  let best = -1, bestScore = -Infinity;
  for (let i = 0; i < n; i++) {
    if (i === center) continue;
    const ob = o.objectives[i];
    if (ob.weight < (maxFlank >= 2 ? 2 : 1)) continue;
    const d = fieldAt(FIELDS[i], fromObj);
    const score = ob.weight * 100 - d;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  if (best >= 0) return best;
  if (center >= 0 && center < n) return center;
  best = 0;
  for (let i = 1; i < n; i++) if (o.objectives[i].weight > o.objectives[best].weight) best = i;
  return best;
}

function updateMetaObjective(o) {
  const n = o.objectives.length;
  if (!n) { META_OBJ = -1; return; }
  if (META_OBJ < 0 || META_OBJ >= n) {
    META_OBJ = pickMetaObjectiveInitial(o);
    META_FLANK_HELD_AT = 0;
    META_HAD_FLANK = false;
    return;
  }
  const center = CENTER_IDX;
  if (center < 0 || center >= n || META_OBJ === center) return;
  if (!HAS_CENTER_LOCK || o.tick < LOCK_OPEN) return;
  const cur = o.objectives[META_OBJ];
  const held = cur.owner === SIDE && cur.state === "held";
  if (held) {
    META_HAD_FLANK = true;
    if (!META_FLANK_HELD_AT) META_FLANK_HELD_AT = o.tick;
  }
  if (META_HAD_FLANK && !held && o.tick > META_FLANK_HELD_AT + 100) META_OBJ = center;
  else if (held && o.tick - META_FLANK_HELD_AT >= 600) META_OBJ = center;
  else if (o.tick >= 2000) META_OBJ = center;
}

function metaSoftKind(kind) {
  return kind === "drone" || kind === "scout";
}

function metaTargetPriority(kind) {
  if (kind === "drone") return 110;
  if (kind === "missile") return 100;
  if (kind === "artillery") return 90;
  if (kind === "mbt") return 70;
  if (kind === "apc") return 60;
  if (kind === "scout") return 50;
  return 40;
}

function assignMetaTargets(o, missiles, contacts) {
  const gun = R.units.missile.gun;
  const minR = gun.minRange / FP, maxR = gun.maxRange / FP;
  const live = new Set(missiles.map(u => u.id));
  for (const id of Array.from(META_TARGET.keys())) if (!live.has(id)) META_TARGET.delete(id);
  // keep valid sticky targets (visible, alive, ammo available), even while reloading
  for (const u of missiles) {
    if (u.ammo === 0) { META_TARGET.delete(u.id); continue; }
    const tid = META_TARGET.get(u.id);
    if (tid === undefined) continue;
    const c = contacts.find(x => x.id === tid);
    if (!c) META_TARGET.delete(u.id);
  }
  // Preempt a lower-value sticky target when a clearly higher-value contact
  // (enemy missile carrier, artillery, or a spotting drone once missiles are seen)
  // becomes visible in range.
  for (const u of missiles) {
    if (u.ammo === 0) continue;
    const tid = META_TARGET.get(u.id);
    if (tid === undefined) continue;
    const cur = contacts.find(x => x.id === tid);
    if (!cur) continue;
    const curPri = metaTargetPriority(cur.kind);
    let best = null, bestPri = curPri + 14;
    for (const c of contacts) {
      if (c.id === tid) continue;
      const pri = metaTargetPriority(c.kind);
      if (pri <= bestPri) continue;
      const d = Math.hypot(c.x - u.x, c.y - u.y) / FP;
      if (d < minR - 2 || d > maxR + 4) continue;
      let others = 0;
      for (const [mid, mt] of META_TARGET) if (mt === c.id && mid !== u.id) others++;
      const cap = metaSoftKind(c.kind) ? 1 : 2;
      if (others >= cap) continue;
      bestPri = pri;
      best = c;
    }
    if (best) META_TARGET.set(u.id, best.id);
  }
  const assigned = new Map();
  for (const [mid, tid] of META_TARGET) {
    if (!assigned.has(tid)) assigned.set(tid, []);
    assigned.get(tid).push(mid);
  }
  // never waste two missiles on a one-shot target
  for (const [tid, ids] of Array.from(assigned.entries())) {
    const c = contacts.find(x => x.id === tid);
    if (!c) continue;
    if (metaSoftKind(c.kind) && ids.length > 1) {
      const byId = new Map(missiles.map(u => [u.id, u]));
      ids.sort((a, b) => {
        const ua = byId.get(a), ub = byId.get(b);
        const la = ua && ua.lockTarget === tid ? ua.lockTicks : -1;
        const lb = ub && ub.lockTarget === tid ? ub.lockTicks : -1;
        if (lb !== la) return lb - la;
        return a - b;
      });
      for (let i = 1; i < ids.length; i++) META_TARGET.delete(ids[i]);
      assigned.set(tid, [ids[0]]);
    }
  }
  // assign remaining missiles to the highest-value visible target
  for (const u of missiles) {
    if (META_TARGET.has(u.id) || u.ammo === 0) continue;
    const cands = [];
    for (const c of contacts) {
      const d = Math.hypot(c.x - u.x, c.y - u.y) / FP;
      if (d < minR - 2 || d > maxR + 4) continue;
      cands.push({ c, d });
    }
    cands.sort((a, b) => {
      const pa = metaTargetPriority(a.c.kind) * 10000 - a.d * 10;
      const pb = metaTargetPriority(b.c.kind) * 10000 - b.d * 10;
      return pb - pa;
    });
    for (const it of cands) {
      const c = it.c;
      const cnt = (assigned.get(c.id) || []).length;
      const cap = metaSoftKind(c.kind) ? 1 : 2;
      if (cnt >= cap) continue;
      META_TARGET.set(u.id, c.id);
      if (!assigned.has(c.id)) assigned.set(c.id, []);
      assigned.get(c.id).push(u.id);
      break;
    }
  }
}

function metaSlot(u, ob, missiles) {
  const sorted = missiles.slice().sort((a, b) => a.id - b.id);
  const idx = sorted.findIndex(v => v.id === u.id);
  const n = sorted.length;
  if (n <= 1) return [ob.x, ob.y];
  const off = Math.min(ob.radius * 0.35, FP * 2.0);
  const sgn = idx === 0 ? -1 : 1;
  return [
    clamp(Math.round(ob.x + ATK_PERP.x * off * sgn), FP * 0.5, (W - 0.5) * FP),
    clamp(Math.round(ob.y + ATK_PERP.y * off * sgn), FP * 0.5, (H - 0.5) * FP),
  ];
}

function metaDroneOrder(d, spec, o, contacts, centroid, order) {
  let gx, gy;
  const wing = DRONE_WING.get(d.id) || ((d.id & 1) ? 1 : -1);
  if (contacts.length) {
    let focal = contacts[0], bd = Infinity;
    for (const c of contacts) {
      const dd = Math.hypot(c.x - centroid[0], c.y - centroid[1]);
      if (dd < bd) { bd = dd; focal = c; }
    }
    const seesAny = contacts.some(c => c.seenBy && c.seenBy.indexOf(d.id) >= 0);
    const rad = (focal.kind === "scout" || focal.kind === "apc" || focal.kind === "engineer") ? 24 : (SEEN_KINDS.has("missile") ? 34 : 21);
    let dx = d.x - focal.x, dy = d.y - focal.y;
    let dist = Math.hypot(dx, dy) / FP;
    if (dist < 0.5) {
      const a0 = (wing > 0 ? 0.9 : -0.9) + (d.id * 0.7);
      dx = Math.cos(a0); dy = Math.sin(a0); dist = 1;
    }
    const bearing = Math.atan2(dy, dx);
    // Hold the current bearing and distance so LOS stays continuous for the 50-tick
    // missile lock. Against enemy missiles, keep sensor-edge separation so our
    // missiles can engage before the enemy gets a free first lock.
    const wantR = SEEN_KINDS.has("missile") ? (seesAny ? clamp(dist, 28, rad) : Math.min(rad, 28)) : (seesAny ? clamp(dist, 7, rad) : 10);
    gx = focal.x + Math.cos(bearing) * wantR * FP;
    gy = focal.y + Math.sin(bearing) * wantR * FP;
    // stay outside anti-air gun range of nearby scouts/APCs/engineers
    for (const c of contacts) {
      const safe = c.kind === "scout" ? 21 : (c.kind === "apc" ? 17 : (c.kind === "engineer" || c.kind === "artillery") ? 11 : 0);
      if (!safe) continue;
      const ddx = gx - c.x, ddy = gy - c.y;
      const dd = Math.hypot(ddx, ddy) / FP;
      if (dd < safe) {
        const ang = dd > 0.01 ? Math.atan2(ddy, ddx) : bearing;
        gx = c.x + Math.cos(ang) * safe * FP;
        gy = c.y + Math.sin(ang) * safe * FP;
      }
    }
  } else {
    gx = MAP_CENTER_P[0] + ATK_PERP.x * wing * 10 * FP + ATK_DIR.x * 5 * FP;
    gy = MAP_CENTER_P[1] + ATK_PERP.y * wing * 10 * FP + ATK_DIR.y * 5 * FP;
    const dd = Math.hypot(gx - d.x, gy - d.y) / FP;
    if (dd < 3) {
      const ang = o.tick * 0.02 + (wing > 0 ? Math.PI : 0) + d.id;
      gx += Math.cos(ang) * 6 * FP;
      gy += Math.sin(ang) * 6 * FP;
    }
  }
  gx = clamp(gx, FP * 1, (W - 1) * FP);
  gy = clamp(gy, FP * 1, (H - 1) * FP);
  if (Math.hypot(gx - d.x, gy - d.y) <= FP * 1.5) {
    order.steer = 0;
    order.throttle = 0;
    return;
  }
  const want = angleTo(d.x, d.y, gx, gy);
  const da = angDiff(d.heading, want);
  order.steer = clamp(Math.round((da * FP) / Math.max(1, spec.turnRate)), -FP, FP);
  order.throttle = Math.abs(da) > 512 ? Math.round(FP * 0.35) : FP;
}

function tickMeta(o) {
  const orders = [];
  const contacts = o.contacts || [];
  const missiles = o.units.filter(u => u.alive && u.kind === "missile").slice().sort((a, b) => a.id - b.id);
  const drones = o.units.filter(u => u.alive && u.kind === "drone").slice().sort((a, b) => a.id - b.id);
  updateMetaObjective(o);
  assignMetaTargets(o, missiles, contacts);

  let cx = MAP_CENTER_P[0], cy = MAP_CENTER_P[1];
  if (missiles.length) {
    cx = 0; cy = 0;
    for (const m of missiles) { cx += m.x; cy += m.y; }
    cx /= missiles.length; cy /= missiles.length;
  } else if (drones.length) {
    cx = 0; cy = 0;
    for (const d of drones) { cx += d.x; cy += d.y; }
    cx /= drones.length; cy /= drones.length;
  }
  for (const d of drones) {
    const order = { id: d.id };
    if (o.canMove) metaDroneOrder(d, R.units.drone, o, contacts, [cx, cy], order);
    orders.push(order);
  }

  const spec = R.units.missile;
  const gun = spec.gun;
  const minR = gun.minRange / FP;
  const maxR = gun.maxRange / FP;
  for (const u of missiles) {
    const order = { id: u.id };
    if (spec.ammo > 0) {
      if (u.ammo === 0) META_RESUPPLY.add(u.id);
      else if (META_RESUPPLY.has(u.id) && u.ammo >= Math.max(3, Math.ceil(spec.ammo / 2))) META_RESUPPLY.delete(u.id);
    }
    // target lock & fire
    const tid = META_TARGET.get(u.id);
    const c = tid !== undefined ? contacts.find(x => x.id === tid) : null;
    if (c) {
      order.target = c.id;
      const d = Math.hypot(c.x - u.x, c.y - u.y) / FP;
      const lockAfter = u.lockTarget === c.id ? u.lockTicks + 1 : 1;
      if (u.reload === 0 && u.ammo !== 0 && lockAfter >= gun.lockTicks && d >= minR && d <= maxR) {
        order.fire = true;
      }
    }
    // movement
    if (o.canMove) {
      let st = stall.get(u.id);
      if (!st) { st = { blockedN: 0, rev: 0, side: 1 }; stall.set(u.id, st); }
      if (u.blocked) st.blockedN++; else st.blockedN = 0;
      if (st.blockedN >= 2 && st.rev <= 0) {
        st.rev = 14;
        st.side = ((u.id + (o.tick >> 4)) & 1) ? 1 : -1;
      }
      let reversing = false;
      if (st.rev > 0) {
        reversing = true;
        st.rev--;
        order.throttle = -Math.round(FP * 0.7);
        order.steer = st.side * FP;
      }
      if (!reversing) {
        let threat = null, bestMargin = 0;
        const seenIds = new Set();
        for (const k of contacts) {
          if (k.kind === "drone") continue;
          seenIds.add(k.id);
          const d = Math.hypot(k.x - u.x, k.y - u.y) / FP;
          let th = 12;
          if (k.kind === "mbt") th = 33;
          else if (k.kind === "apc") th = 18;
          else if (k.kind === "scout") th = 18;
          else if (k.kind === "engineer") th = 15;
          else if (k.kind === "artillery") th = 12;
          else if (k.kind === "missile") th = 8;
          const margin = d - th;
          if (margin < bestMargin) { bestMargin = margin; threat = k; }
        }
        // remember recently seen enemies so a brief LOS loss does not walk us into them
        for (const m of ENEMY_MEM.values()) {
          if (seenIds.has(m.id) || m.kind === "drone") continue;
          const d = Math.hypot(m.x - u.x, m.y - u.y) / FP;
          let th = 10;
          if (m.kind === "mbt") th = 30;
          else if (m.kind === "apc") th = 15;
          else if (m.kind === "scout") th = 15;
          else if (m.kind === "engineer") th = 12;
          else if (m.kind === "artillery") th = 10;
          else if (m.kind === "missile") th = 7;
          const margin = d - th;
          if (margin < bestMargin) { bestMargin = margin; threat = m; }
        }
        if (threat) {
          // retreat while staying in missile range and avoiding impassable tiles / map edges
          const away = angleTo(threat.x, threat.y, u.x, u.y);
          let gx = 0, gy = 0;
          for (const off of [0, 683, -683, 1366, -1366]) {
            const a = (away + off) & (FULL - 1);
            const tx = clamp(u.x + cosA(a) * FP * 12, FP * 2, (W - 2) * FP);
            const ty = clamp(u.y + sinA(a) * FP * 12, FP * 2, (H - 2) * FP);
            if (passableFP(u.x + cosA(a) * FP * 2.5, u.y + sinA(a) * FP * 2.5) &&
                passableFP(u.x + cosA(a) * FP * 4.5, u.y + sinA(a) * FP * 4.5)) {
              gx = tx; gy = ty;
              break;
            }
          }
          if (!gx && !gy) { gx = u.x + cosA(away) * FP * 6; gy = u.y + sinA(away) * FP * 6; }
          const mv = steerTo(u, spec, gx, gy, o, true);
          order.steer = mv.steer;
          order.throttle = mv.throttle;
        } else if (META_RESUPPLY.has(u.id) && HOME && HOME_FIELD) {
          const dHome = Math.hypot(HOME[0] - u.x, HOME[1] - u.y) / FP;
          if (dHome <= RESUPPLY_STOP) {
            order.throttle = 0;
            order.steer = 0;
          } else {
            const wp = waypoint(u, HOME_FIELD) || HOME;
            const mv = steerTo(u, spec, wp[0], wp[1], o, true);
            order.steer = mv.steer;
            order.throttle = mv.throttle;
          }
        } else if (META_OBJ >= 0 && o.objectives[META_OBJ]) {
          const ob = o.objectives[META_OBJ];
          let goal = metaSlot(u, ob, missiles);
          const centerClosed = HAS_CENTER_LOCK && META_OBJ === CENTER_IDX && o.tick < LOCK_OPEN;
          if (centerClosed) {
            const dC = Math.hypot(u.x - ob.x, u.y - ob.y) / FP;
            const standR = Math.max(10, (ob.radius / FP) + 4);
            if (dC < standR) {
              const ang = angleTo(ob.x, ob.y, u.x, u.y);
              goal = [ob.x + cosA(ang) * standR * FP, ob.y + sinA(ang) * standR * FP];
            } else {
              goal = [ob.x, ob.y];
            }
          }
          const dGoal = Math.hypot(goal[0] - u.x, goal[1] - u.y) / FP;
          const dOb = Math.hypot(ob.x - u.x, ob.y - u.y) / FP;
          if (dGoal <= 0.7) {
            order.throttle = 0;
            order.steer = 0;
          } else {
            const wp = dOb > Math.max(7, (ob.radius / FP) * 1.25) ? (waypoint(u, FIELDS[META_OBJ]) || goal) : goal;
            const mv = steerTo(u, spec, wp[0], wp[1], o, true);
            order.steer = mv.steer;
            order.throttle = mv.throttle;
          }
        }
      }
    }
    orders.push(order);
  }
  const handled = new Set();
  for (const u of missiles) handled.add(u.id);
  for (const u of drones) handled.add(u.id);
  for (const u of o.units) {
    if (u.alive && !handled.has(u.id)) orders.push({ id: u.id, throttle: 0, steer: 0 });
  }
  return { units: orders };
}

globalThis.controller = {
  draft(h) {
    const d = h.draft;
    if (!d) return undefined;
    const legalPick = (pick) => pick.length >= d.min && pick.length <= d.max &&
      pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0) <= d.budget &&
      pick.every(k => d.roster.includes(k));
    if (legalPick(META_DRAFT)) return META_DRAFT;
    return legalPick(DRAFT) ? DRAFT : undefined;
  },

  hello(h) {
    R = h.rules;
    MAP = h.map;
    SIDE = h.side;
    W = MAP.width;
    H = MAP.height;
    TERRAIN = MAP.terrain;
    HAS_CENTER_LOCK = typeof R.objectives?.centreOpensAt === "number" && R.objectives.centreOpensAt > 0;
    LOCK_OPEN = HAS_CENTER_LOCK ? R.objectives.centreOpensAt : 0;
    CENTER_W = R.objectives?.centreWeight ?? 4;
    FIELDS = [];
    for (const ob of h.objectives) {
      FIELDS.push(buildField(tileOf(ob.x), tileOf(ob.y)));
    }
    ASSIGNED.clear();
    PRIMARY = -1;
    SPLIT_DONE = false;
    resupplyMode.clear();
    HOME = null;
    HOME_FIELD = null;
    const sp = MAP.spawns && MAP.spawns[SIDE];
    if (sp) {
      HOME = [Math.round((sp[0] + 0.5) * FP), Math.round((sp[1] + 0.5) * FP)];
      HOME_FIELD = buildField(sp[0], sp[1]);
    }
    stall.clear();
    AIM_TRACK.clear();
    ENEMY_MEM.clear();
    AIM_DELAY_TICKS = Math.max(4, Math.round((R.tickHz || 20) * 1.0));
    META = (h.units || []).some(u => u.kind === "missile") && (h.units || []).some(u => u.kind === "drone");
    if (META) setupMeta(h);
  },

  tick(o) {
    rememberContacts(o);
    if (META) return tickMeta(o);
    const orders = [];
    updateAssignments(o);
    for (const [id, rec] of Array.from(AIM_TRACK.entries())) {
      if (o.tick - rec.lastTick > 8) AIM_TRACK.delete(id);
    }
    for (const u of o.units) {
      if (!u.alive) continue;
      const spec = R.units[u.kind];
      const order = { id: u.id };

      let st = stall.get(u.id);
      if (!st) { st = { blockedN: 0, rev: 0, side: 1 }; stall.set(u.id, st); }
      if (u.blocked) st.blockedN++; else st.blockedN = 0;
      if (st.blockedN >= 2 && st.rev <= 0) {
        st.rev = 14;
        st.side = ((u.id + (o.tick >> 4)) & 1) ? 1 : -1;
      }

      // finite-ammo tanks: go home and park when empty
      if (spec.ammo > 0) {
        if (u.ammo === 0) resupplyMode.add(u.id);
        else if (resupplyMode.has(u.id)) {
          const want = Math.max(4, Math.ceil(spec.ammo / 3));
          if (u.ammo >= want) resupplyMode.delete(u.id);
        }
      }
      if (resupplyMode.has(u.id) && HOME && HOME_FIELD) {
        const dHome = Math.hypot(HOME[0] - u.x, HOME[1] - u.y) / FP;
        if (dHome <= RESUPPLY_STOP) {
          order.throttle = 0;
          order.steer = 0;
        } else {
          const wp = waypoint(u, HOME_FIELD) || HOME;
          const mv = steerTo(u, spec, wp[0], wp[1], o, true);
          order.steer = mv.steer;
          order.throttle = mv.throttle;
        }
        orders.push(order);
        continue;
      }

      // weapons (also sets aimAt); returns true when the hull should halt to shoot
      const wantHalt = fireOrders(u, spec, o, order);
      if (!order.aimAt && !order.fire && order.target === undefined) {
        const pre = preaimPoint(u, spec, o);
        if (pre) order.aimAt = pre;
      }
      engineerAbilities(u, o, order);

      let reversing = false;
      if (st.rev > 0) {
        reversing = true;
        st.rev--;
        order.throttle = -Math.round(FP * 0.7);
        order.steer = st.side * FP;
      }

      if (!reversing && o.canMove) {
        if (u.kind === "drone") {
          droneMove(u, spec, o, order);
        } else {
          // evade incoming artillery
          let evadeAng = null;
          if (R.incomingWarnTicks || R.season === "s3") {
            for (const inc of o.incoming || []) {
              if (inc.ticks > 3 && Math.hypot(inc.x - u.x, inc.y - u.y) / FP < 4.6) {
                evadeAng = angleTo(inc.x, inc.y, u.x, u.y);
                break;
              }
            }
          }
          if (evadeAng !== null) {
            const mv = steerTo(u, spec, u.x + cosA(evadeAng) * FP * 8, u.y + sinA(evadeAng) * FP * 8, o, true);
            order.steer = mv.steer;
            order.throttle = FP;
          } else if (wantHalt) {
            // zero hull speed and zero steer -> zero MBT move dispersion
            order.throttle = 0;
            order.steer = 0;
          } else {
            let oi = ASSIGNED.has(u.id) ? ASSIGNED.get(u.id) : -1;
            if (oi < 0) oi = objectiveChoice(u, o);
            if (oi >= 0) {
              const ob = o.objectives[oi];
              const target = holdPoint(u, o, ob, oi);
              const dT = Math.hypot(target[0] - u.x, target[1] - u.y) / FP;
              const rT = ob.radius / FP;
              const single = target[0] === ob.x && target[1] === ob.y;
              const stopR = single ? Math.max(0.8, rT * 0.45) : 0.8;
              if (dT <= stopR) {
                order.throttle = 0;
                order.steer = 0;
              } else {
                let wp;
                if ((single && dT < Math.max(4, rT * 1.1)) || (!single && dT < rT * 1.1)) {
                  wp = target;
                } else {
                  wp = waypoint(u, FIELDS[oi]) || target;
                }
                const mv = steerTo(u, spec, wp[0], wp[1], o, true);
                order.steer = mv.steer;
                order.throttle = mv.throttle;
              }
            }
          }
        }
      }
      orders.push(order);
    }
    return { units: orders };
  },
};
