import {describe, expect, it} from 'vitest';
// @ts-expect-error Browser-side simulation.
import {RacketGame} from '../ui/lib/office-rally.js';

function match(activity: string, seed = 57) {
  const game = new RacketGame(activity, () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  game.setPlayers('left', 'right');
  return game;
}

describe.each(['pingpong', 'badminton'])('%s singles', activity => {
  it('plays legal serves, clears the net, scores faults and varies the shots', () => {
    const game = match(activity);
    const strokes = new Set<string>();
    const outcomes = new Set<string>();
    const table = activity === 'pingpong';
    for (let n = 0; n < 480; n++) {
      const prevServer = game.server;
      const prevOutcome = game.outcome;
      const prevScore = { ...game.score };
      game.update(game.duration - game.elapsed);
      if (game.phase === 'point') {
        outcomes.add(prevOutcome);
        const side = prevOutcome === 'miss' ? game.last.side : -game.last.side;
        expect(game.score[side]).toBe(prevScore[side] + 1);
        expect(game.score[-side]).toBe(prevScore[-side]);
        const a = game.score[-1], b = game.score[1];
        const changes = (a + b) % 2 === 0 || Math.min(a, b) >= 10;
        expect(game.server).toBe(table ? (changes ? -prevServer : prevServer) : side);
        continue;
      }
      if (game.phase !== 'flight') continue;
      const {kind, side, x, y, z} = game.last;
      strokes.add(kind);
      expect(game.next.side).toBe(-side);
      const player = game.players[side];
      expect(player.depth - game.last.reach).toBeCloseTo(Math.abs(x));
      expect(player.lane + side * game.last.grip).toBeCloseTo(z);
      if (kind === 'smash') expect(y).toBeGreaterThan(table ? 1.95 : 3);
      if (kind === 'serve') {
        expect(side).toBe(game.server);
        if (table) expect(Math.abs(x)).toBeGreaterThan(2.5);
        else {
          expect(y).toBeLessThan(1.15);
          expect(Math.sign(z)).toBe(game.score[side] % 2 === 0 ? -side : side);
          expect(z * game.next.z).toBeLessThan(0);
          expect(Math.abs(game.next.x)).toBeGreaterThan(2.225);
        }
      }
      const bounces = [];
      for (const {from, to, lift} of game.segments) {
        if (from.x * to.x < 0) {
          const t = from.x / (from.x - to.x);
          const netHeight = from.y + t * (to.y - from.y) + 4 * lift * t * (1 - t);
          expect(netHeight).toBeGreaterThan(table ? 1.769 : 2.009);
        }
        if (table && to.y === 1.30) {
          expect(Math.abs(to.x)).toBeLessThan(2.5);
          expect(Math.abs(to.z)).toBeLessThan(1.325);
          bounces.push(Math.sign(to.x));
        }
        if (!table && to.y < .2) expect(game.outcome).toBeTruthy();
      }
      if (table && game.outcome !== 'wide' && game.outcome !== 'net') {
        expect(bounces).toEqual(kind === 'serve' ? [side, -side] : [-side]);
      }
    }
    expect(outcomes).toEqual(new Set(['miss', 'net', 'wide']));
    expect(strokes).toEqual(new Set(table ? ['serve','drive','chop','smash','block'] : ['serve','drive','net','lift','drop','smash']));
  });

  it('finishes a point before voluntary departure and remembers the pair across a side swap', () => {
    const game = match(activity);
    for (let i = 0; i < 50 && game.phase !== 'point'; i++) {
      expect(game.playingPoint('left')).toBe(true);
      game.update(game.duration - game.elapsed);
    }
    expect(game.phase).toBe('point');
    expect(game.playingPoint('right')).toBe(false);
    const { score, server, firstServer, style } = game;
    game.setPlayers(undefined, 'right');
    game.setPlayers('third', 'right');
    expect(game.score).toEqual({ '-1': 0, 1: 0 });
    game.setPlayers('right', 'left');
    expect(game.score).toEqual({ '-1': score[1], 1: score[-1] });
    expect(game.server).toBe(-server);
    expect(game.firstServer).toBe(-firstServer);
    expect(game.style[1]).toBe(style[-1]);
    game.gameOver = true;
    game.setPlayers(null, null);
    game.setPlayers('left', 'right');
    expect(game.score).toEqual({ '-1': 0, 1: 0 });
  });

  it('keeps the same score and ball path at 15 and 30 fps, freezes and releases a court', () => {
    const a = match(activity), b = match(activity);
    for (let i = 0; i < 900; i++) {
      a.update(1 / 15);
      b.update(1 / 30);
      b.update(1 / 30);
      expect(a.score).toEqual(b.score);
      expect(a.ball.x).toBeCloseTo(b.ball.x, 6);
    }
    const frozen = JSON.stringify(a);
    a.update(0);
    expect(JSON.stringify(a)).toBe(frozen);
    a.setPlayers(null, 'right');
    a.update(3);
    expect(a.phase).toBe('waiting');
    expect(a.players[1].lane).toBeCloseTo(0, 3);
    a.setPlayers('new', 'right');
    expect(a.phase).toBe('serve');
    expect(a.score).toEqual({'-1': 0, 1: 0});
  });
});
