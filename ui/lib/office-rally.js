// Coordinates relative to the court. X runs through the net, Z along it.
// Plan one flight ahead so the receiver can move and wind up before impact.
const mix = (a, b, t) => a + (b - a) * t;
const clamp = x => Math.min(1, Math.max(0, x));
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));
const TABLE_CONTACT = 1.30;
const FLOOR_CONTACT = .15;

function arc(from, to, duration, lift, curve = 0) {
  // Clear the tape with the whole ball, including low, fast returns.
  if (from.x * to.x < 0) {
    const t = from.x / (from.x - to.x);
    const clearance = (from.table ? 1.77 : 2.01) - mix(from.y, to.y, t);
    lift = Math.max(lift, clearance / (4 * t * (1 - t)));
  }
  return { from, to, duration, lift, curve };
}

function sample(segment, elapsed, ball) {
  const { from, to, duration, lift, curve } = segment;
  const t = clamp(elapsed / duration);
  const weight = 4 * t * (1 - t);
  ball.x = mix(from.x, to.x, t);
  ball.y = mix(from.y, to.y, t) + lift * weight;
  ball.z = mix(from.z, to.z, t) + curve * weight;
  // The shuttle's feather skirt trails the cork.
  ball.angle = Math.atan2(to.x - from.x, from.y - to.y - 4 * lift * (1 - 2 * t));
}

// Stable across breaks and side changes without consuming the match RNG.
function playingStyle(id) {
  let hash = 2166136261;
  for (const ch of String(id)) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  return ((hash >>> 8) % 1001) / 1000 - .5;
}

export class RacketGame {
  constructor(activity, random = Math.random) {
    this.table = activity === 'pingpong';
    this.random = random;
    this.home = this.table ? 3.18 : 5.115;
    this.ball = { x: 0, y: 0, z: 0, angle: 0 };
    this.players = {};
    this.matches = new Map();
    this.score = { '-1': 0, 1: 0 };
    this.phase = 'waiting';
  }

  range(min, max) { return mix(min, max, this.random()); }

  setPlayers(left, right) {
    if (left === this.left && right === this.right) return;
    // A partner can return to work mid-rally. Recover the other player's
    // current stance instead of teleporting them back to their starting spot.
    if (this.left && this.right && !this.gameOver) {
      this.matches.set(this.pair, {
        left: this.left, score: { ...this.score }, server: this.server, firstServer: this.firstServer,
      });
      if (this.matches.size > 64) this.matches.delete(this.matches.keys().next().value);
    }
    const previous = this.players;
    this.players = {};
    if (left) this.players[-1] = left === this.left ? previous[-1] : { depth: this.home, lane: 0 };
    if (right) this.players[1] = right === this.right ? previous[1] : { depth: this.home, lane: 0 };
    this.left = left;
    this.right = right;
    this.phase = 'waiting';
    this.gameOver = false;
    if (!left || !right) return;
    this.pair = JSON.stringify([left, right].sort());
    this.style = { '-1': playingStyle(left), 1: playingStyle(right) };
    const match = this.matches.get(this.pair);
    this.matches.delete(this.pair);
    if (match) {
      const direction = match.left === left ? 1 : -1;
      this.score = { '-1': match.score[-direction], 1: match.score[direction] };
      this.server = direction * match.server;
      this.firstServer = direction * match.firstServer;
    } else {
      this.score = { '-1': 0, 1: 0 };
      this.server = this.random() < .5 ? -1 : 1;
      this.firstServer = this.server;
    }
    this.serve();
    this.frame();
  }

  hit(side, kind, depth, y, z) {
    const backhand = side * z < -.12 && y < 1.95 && kind !== 'serve';
    const reach = this.table ? .57 : y > 2.3 ? .63 : .99;
    const grip = kind === 'serve' ? .06 : backhand ? -.19 : .54;
    return { table: this.table, side, kind, x: side * depth, y, z, grip, reach, backhand };
  }

  start(phase, segments) {
    this.phase = phase;
    this.elapsed = 0;
    this.segments = segments;
    this.duration = segments.reduce((sum, s) => sum + s.duration, 0);
    for (const side of [-1, 1]) {
      const player = this.players[side];
      player.startDepth = player.depth;
      player.startLane = player.lane;
      player.incoming = this.next.side === side && phase !== 'point';
      player.targetDepth = player.incoming ? Math.abs(this.next.x) + this.next.reach : (this.table ? this.home : 4.05);
      player.targetLane = player.incoming ? this.next.z - side * this.next.grip : 0;
      player.stride = Math.min(1, Math.hypot(player.targetDepth - player.depth, player.targetLane - player.lane));
    }
  }

  serve() {
    this.count = 0;
    this.winner = 0;
    const side = this.server;
    const court = this.score[side] % 2 === 0 ? -side : side;
    const z = this.table ? this.range(-.74, .74) : court * this.range(.84, 1.48);
    this.next = this.hit(side, 'serve', this.table ? 2.63 : 2.67, this.table ? 1.67 : 1.1, z);
    const held = { ...this.next, y: this.table ? 1.61 : 1.44 };
    this.last = null;
    this.outcome = null;
    this.start('serve', [arc(held, held, .36, 0), arc(held, this.next, this.range(.62, .82), this.table ? .72 : .06)]);
  }

  tableShot(from) {
    const { side, kind } = from;
    const serve = kind === 'serve';
    const attack = kind === 'smash';
    const high = !serve && !attack && this.random() < .31;
    const roll = this.random();
    const aggression = this.style[-side];
    let reply = attack ? 'block' : roll < .24 - aggression * .28 ? 'chop' : 'drive';
    if (high) reply = roll < .78 + aggression * .32 ? 'smash' : 'drive';
    const lane = this.range(.32, 1.10) * (this.random() < .58 ? -Math.sign(from.z || 1) : Math.sign(from.z || 1));
    const to = this.hit(-side, reply, this.range(2.56, 2.86),
      high ? this.range(1.97, 2.1) : this.range(1.52, 1.79), lane);
    const bounce = (x, z) => ({ table: true, x, y: TABLE_CONTACT, z });
    const far = bounce(-side * this.range(1.12, 1.95), mix(from.z, lane, .79));
    const segments = [];
    let start = from;
    if (serve) {
      start = bounce(side * this.range(1.32, 1.97), mix(from.z, lane, .18));
      segments.push(arc(from, start, .19, .04));
    }
    const time = ({ smash: .44, chop: .93, serve: .80, block: .61 }[kind] ?? .69) * this.range(.89, 1.11);
    const spin = this.range(-1, 1) * (kind === 'chop' || serve ? .24 : .08);
    segments.push(arc(start, far, time * .72, attack ? .10 : high ? .68 : .36, spin));
    segments.push(arc(far, to, time * .28, high ? .16 : .065, -spin * .24));
    return { to, segments };
  }

  shuttleShot(from) {
    const { side, kind } = from;
    const serve = kind === 'serve';
    const roll = this.random();
    const lift = kind === 'lift' || (serve && roll < .56);
    const short = kind === 'drop' || (serve && !lift) || kind === 'net';
    const smash = kind === 'smash';
    let reply, depth, height, duration, liftHeight;
    if (lift) {
      reply = this.random() < .64 + this.style[-side] * .48 ? 'smash' : this.random() < .6 ? 'drop' : 'lift';
      depth = this.range(4.14, 5.13);
      height = reply === 'smash' ? 3.07 : 2.57;
      duration = this.range(1.28, 1.68);
      liftHeight = this.range(1.84, 2.78);
    } else if (short) {
      reply = !serve && kind !== 'net' && roll < .33 ? 'net' : 'lift';
      depth = serve ? this.range(2.35, 2.86) : this.range(1.10, 1.82);
      height = this.range(1.02, 1.48);
      duration = this.range(.89, 1.15);
      liftHeight = kind === 'drop' ? .26 : .84;
    } else {
      reply = roll < .57 ? 'lift' : 'drive';
      depth = this.range(2.58, 4.06);
      height = smash ? 1.06 : 1.76;
      duration = smash ? this.range(.42, .54) : this.range(.64, .84);
      liftHeight = smash ? .035 : .36;
    }
    const sign = serve || this.random() < .58 ? -Math.sign(from.z) : Math.sign(from.z);
    const lane = sign * this.range(serve ? .86 : .21, 2.29);
    const to = this.hit(-side, reply, depth, height, lane);
    return { to, segments: [arc(from, to, duration, liftHeight)] };
  }

  strike() {
    this.last = this.next;
    this.count++;
    const { to, segments } = this.table ? this.tableShot(this.last) : this.shuttleShot(this.last);
    this.next = to;
    const attack = this.last.kind === 'smash';
    const reach = Math.abs(this.players[to.side].lane - to.z);
    const risk = (attack ? .46 : .06) + .06 * this.style[to.side] + .05 * Math.max(0, reach - 1) + .07 * Math.max(0, this.count - 5);
    const error = this.count > 1 ? this.random() : 1;
    this.outcome = null;
    if (error < .035) {
      this.outcome = 'net';
      const { side } = this.last;
      const tape = { x: side * .12, y: this.table ? 1.54 : 1.67, z: mix(this.last.z, to.z, .5) };
      const drop = { ...tape, x: side * .48, y: this.table ? TABLE_CONTACT : FLOOR_CONTACT };
      this.start('flight', [arc(this.last, tape, attack ? .21 : .39, attack ? 0 : .20),
        arc(tape, drop, this.table ? .24 : .45, .09)]);
      return;
    }
    if (error < .073) {
      this.outcome = 'wide';
      const edge = { ...to, x: to.side * 1.98, z: Math.sign(to.z) * (this.table ? 1.65 : 2.97) };
      if (this.table) {
        edge.y = 1.37;
        const drop = { ...edge, x: to.side * 2.46, y: FLOOR_CONTACT, z: edge.z * 1.18 };
        this.start('flight', [arc(this.last, edge, .55, .37), arc(edge, drop, .28, .14)]);
      } else {
        edge.y = FLOOR_CONTACT;
        this.start('flight', [arc(this.last, edge, attack ? .68 : 1.24, attack ? 0 : 1.64)]);
      }
      return;
    }
    if (this.count > 2 && error < risk + .073) {
      this.outcome = 'miss';
      // Continue through the missed contact to the floor, never bounce a shuttle.
      const end = { ...to, x: to.x + to.side * (this.table ? .93 : .69), y: FLOOR_CONTACT };
      if (!this.table) {
        // The lower endpoint changes the minimum arc over the tape.
        segments[0] = arc(this.last, end, segments[0].duration + .18, segments[0].lift);
      } else segments.push(arc(to, end, .29, .30));
    }
    this.start('flight', segments);
  }

  point() {
    this.winner = this.outcome === 'miss' ? this.last.side : -this.last.side;
    this.score[this.winner]++;
    const a = this.score[-1], b = this.score[1];
    const high = Math.max(a, b);
    this.gameOver = (high >= (this.table ? 11 : 21) && Math.abs(a - b) >= 2) || (!this.table && high === 30);
    if (!this.table) this.server = this.winner;
    else if ((a + b) % 2 === 0 || Math.min(a, b) >= 10) this.server *= -1;
    const end = this.segments.at(-1).to;
    this.start('point', [arc(end, end, this.range(.86, 1.46), 0)]);
  }

  playingPoint(id) {
    return (id === this.left || id === this.right) && (this.phase === 'serve' || this.phase === 'flight');
  }

  update(dt) {
    if (this.phase === 'waiting') {
      const player = this.players[-1] || this.players[1];
      if (!player) return;
      const blend = 1 - Math.exp(-5 * dt);
      player.depth = mix(player.depth, this.home, blend);
      player.forward = this.home - player.depth;
      player.lane *= 1 - blend;
      player.hit = null;
      player.step = player.look = player.celebrate = 0;
      return;
    }
    if (!(dt > 0)) return;
    this.elapsed += dt;
    while (this.elapsed >= this.duration) {
      const remaining = this.elapsed - this.duration;
      this.elapsed = this.duration;
      this.frame();
      if (this.phase === 'point') {
        if (this.gameOver) {
          if (this.table) {
            this.firstServer *= -1;
            this.server = this.firstServer;
          }
          this.score = { '-1': 0, 1: 0 };
          this.gameOver = false;
        }
        this.serve();
      } else if (this.outcome) this.point();
      else this.strike();
      this.elapsed = remaining;
    }
    this.frame();
  }

  frame() {
    let time = this.elapsed;
    for (const segment of this.segments) {
      if (time <= segment.duration + 1e-8) {
        sample(segment, time, this.ball);
        break;
      }
      time -= segment.duration;
    }
    const t = this.elapsed / this.duration;
    for (const side of [-1, 1]) {
      const player = this.players[side];
      const incoming = player.incoming;
      const hit = incoming ? this.next : this.last;
      let progress = smooth((t - .19) / .81);
      if (incoming) {
        progress = this.phase === 'serve' ? smooth(this.elapsed / .36) : smooth(t * 1.22);
        if (this.outcome) progress *= this.outcome === 'net' ? .16 : .58;
      }
      player.depth = mix(player.startDepth, player.targetDepth, progress);
      player.forward = this.home - player.depth;
      player.lane = mix(player.startLane, player.targetLane, progress);
      player.step = player.stride * Math.sin(progress * Math.PI * 2);
      const watching = incoming && (this.outcome === 'wide' || this.outcome === 'net');
      player.hit = this.phase === 'point' || watching ? null : hit;
      player.swingTime = incoming ? this.elapsed - this.duration + (this.outcome === 'miss' ? .11 : 0) : this.elapsed;
      if (incoming && this.phase === 'serve') {
        // Keep the ball with the server while they step up, then release it.
        this.ball.x = side * (player.depth - hit.reach);
        this.ball.z = player.lane + side * hit.grip;
      }
      player.look = side * (this.ball.z - player.lane);
      player.celebrate = this.winner === side ? Math.sin(t * Math.PI) : 0;
    }
  }
}
