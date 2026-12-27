/*! Grokbot Visual Office, Copyright 2026 贾维斯豆, Apache-2.0.
 * Adapted at 8ec800f639c1af4a6502d803a1dbb59d8c0066b6: ES modules, bounded rendering and lifecycle, real Bot states.
 * See LICENSE, NOTICE and UPSTREAM.json in this directory. */
/* Grokbot Visual Office · adapted theme "竹窗小院 / Courtyard studio".
 * Room and clothing are procedural; cached heads reuse existing Bot artwork. Apache-2.0 licensed with the project.
 * To make a new theme, copy this file, keep the same exported functions, and change the drawing.
 * Coordinates: sprites are anchored at the TOP (north) ground corner of their tile footprint. */
export default function registerTheme(PO) {
  var TW = 32, TH = 16, HW = 16, HH = 8, WALL_H = 46, BASE_H = 18;
  var P = {
    skyTop: '#e6e5d9', skyBottom: '#f3eee1', sun: '#e3c9a2', sunCore: '#f7f2e7',
    cloud: '#f7f2e7', cloudShade: '#d9ecfb', cloudShade2: '#bcdaf3',
    wood: ['#bfa37b', '#aa8e67', '#c7ae88'], woodSeam: '#9f845f',
    stone: '#d6d5c7', stone2: '#dedbce', stoneSeam: '#bdbfaf',
    meet: '#dcd9cc', meetSeam: '#c5c2b5', rug: '#c7c8ae', rugEdge: '#a2aa8c', boss: '#d8d1bc',
    wall: '#ece6d7', wallL: '#ded6c4', wallShade: '#c7bda9', gold: '#8d6d43', goldDark: '#6e5436', goldLight: '#bca379',
    glass: '#a6b7a5', glassTop: '#d1d8c4', base: '#bbbcae', baseL: '#a2a698', baseDark: '#8d9588',
    outline: '#4c554c', white: '#f7f2e7', shade: '#d9d0bc', shade2: '#bfb59d', visor: '#35463c',
    screen: '#34443c', glow: '#92ad8f', red: '#a54a3c'
  };
  var theme = { id: 'default', name: 'Courtyard studio', tile: { w: TW, h: TH }, wallH: WALL_H, baseH: BASE_H, palette: P,
    css: { '--accent': '#3a8dde', '--gold': '#c9952d', '--bg': '#eaf6ff', '--panel': 'rgba(255,255,255,.96)', '--ink': '#25324a' } };

  /* ---------- helpers ---------- */
  function mk(w, h, rf) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); var x = c.getContext('2d', rf ? { willReadFrequently: true } : undefined); x.imageSmoothingEnabled = false; return c; }
  function rng(seed) { var s = seed >>> 0 || 1; return function () { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 10000) / 10000; }; }
  function R(c, x, y, w, h, col) { c.fillStyle = col; c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }
  function line(c, x0, y0, x1, y1, col) { // pixel line, no anti-aliasing
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    var dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1, e = dx + dy; c.fillStyle = col;
    for (var i = 0; i < 2000; i++) { c.fillRect(x0, y0, 1, 1); if (x0 === x1 && y0 === y1) break; var e2 = 2 * e; if (e2 >= dy) { e += dy; x0 += sx; } if (e2 <= dx) { e += dx; y0 += sy; } }
  }
  function poly(c, pts, col) { c.fillStyle = col; c.beginPath(); c.moveTo(pts[0][0], pts[0][1]); for (var i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]); c.closePath(); c.fill(); }
  /* crisp the edges: alpha -> 0/255, then a 1px outline around the opaque shape */
  function crisp(cv, outline) {
    var c = cv.getContext('2d'), im = c.getImageData(0, 0, cv.width, cv.height), d = im.data, w = cv.width, h = cv.height;
    for (var i = 3; i < d.length; i += 4) d[i] = d[i] < 120 ? 0 : 255;
    if (outline) {
      var o = hex(outline), src = new Uint8Array(w * h); for (var j = 0; j < w * h; j++) src[j] = d[j * 4 + 3] ? 1 : 0;
      for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) { var k = y * w + x; if (src[k]) continue;
        if ((x > 0 && src[k - 1]) || (x < w - 1 && src[k + 1]) || (y > 0 && src[k - w]) || (y < h - 1 && src[k + w])) { d[k * 4] = o[0]; d[k * 4 + 1] = o[1]; d[k * 4 + 2] = o[2]; d[k * 4 + 3] = 255; } }
    }
    c.putImageData(im, 0, 0); return cv;
  }
  function hex(h) { h = h.replace('#', ''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  function mix(a, b, t) { var A = hex(a), B = hex(b); return 'rgb(' + A.map(function (v, i) { return Math.round(v + (B[i] - v) * t); }).join(',') + ')'; }
  function diamond(c, cx, top, col) { c.fillStyle = col; for (var r = 0; r < TH; r++) { var hw = r < HH ? (r + 1) * 2 : (TH - r) * 2; c.fillRect(cx - hw, top + r, hw * 2, 1); } }
  /* iso point inside a sprite: footprint units (x,y), height z px */
  function ptr(ax, ay) { return function (x, y, z) { return [ax + (x - y) * HW, ay + (x + y) * HH - (z || 0)]; }; }
  function box(c, p, x0, y0, x1, y1, z0, z1, top, left, right) {
    poly(c, [p(x0, y1, z0), p(x1, y1, z0), p(x1, y1, z1), p(x0, y1, z1)], left);
    poly(c, [p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), p(x1, y0, z1)], right);
    poly(c, [p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)], top);
  }
  function sprite(w, h, z, draw, opt) { // footprint w x h tiles, height z px
    opt = opt || {}; var pad = 3, cw = (w + h) * HW + pad * 2, ch = (w + h) * HH + z + pad * 2;
    var cv = mk(cw, ch, 1), ax = h * HW + pad, ay = z + pad; draw(cv.getContext('2d'), ptr(ax, ay), cv);
    if (!opt.soft) crisp(cv, opt.outline === false ? null : (opt.outline || P.outline));
    return { img: cv, ax: ax, ay: ay };
  }
  theme.helpers = { mk: mk, R: R, line: line, poly: poly, crisp: crisp, diamond: diamond, box: box, sprite: sprite, rng: rng, mix: mix };

  /* ---------- sky (screen/buffer space) ---------- */
  // Cached paper, quiet distant hills and bamboo. No floating towers or animated sky.
  var skyCache = null;
  theme.drawSky = function (c, w, h) {
    if (!skyCache || skyCache.width !== w || skyCache.height !== h) {
      skyCache = mk(w, h); var g = skyCache.getContext('2d'), random = rng(612);
      R(g, 0, 0, w, h, '#e8e6da');
      for (var n = 0; n < w * h / 140; n++) R(g, random() * w, random() * h, 1, 1, n % 2 ? '#e0ded1' : '#eeece1');
      [[0.10, '#d4dbcd'], [0.16, '#bdcbbd'], [0.22, '#a6b8a8']].forEach(function (layer, i) {
        var points = [[0, h * 0.4]];
        for (var x = 0; x <= w + 8; x += 8) points.push([x, h * Number(layer[0]) + Math.sin(x / (79 + i * 23) + i * 2) * h * 0.035 + Math.sin(x / 27 + i) * 4]);
        points.push([w, h * 0.4]); poly(g, points, layer[1]);
      });
      // Three stems, with short leaves; the room remains the dominant drawing.
      [w * 0.035, w * 0.065, w * 0.94].forEach(function (x, i) {
        var y = h * (0.18 + i * 0.025), end = h * 0.61;
        line(g, x, end, x + 9, y, '#839d82');
        for (var sy = y + 7; sy < end; sy += 23) {
          line(g, x + 3, sy, x + 22, sy - 10, '#839d82');
          poly(g, [[x + 11, sy - 4], [x + 29, sy - 16], [x + 19, sy - 3]], '#97aa8c');
          poly(g, [[x + 4, sy + 1], [x - 14, sy - 10], [x - 6, sy + 3]], '#97aa8c');
        }
      });
      R(g, w * 0.87, h * 0.075, 19, 19, '#b66a53');
      g.fillStyle = '#f6ecdb'; g.font = '10px "SimSun", serif'; g.textAlign = 'center'; g.fillText('闲', w * 0.87 + 9, h * 0.075 + 13);
    }
    c.drawImage(skyCache, 0, 0);
  };
  theme.drawForeground = function () {};

  /* ---------- static layer: floor, walls, platform ---------- */
  theme.buildStatic = function (L, iso, W, H) {
    var cv = mk(W, H), c = cv.getContext('2d'), F = function (x, y) { return x < 0 || y < 0 || x >= L.cols || y >= L.rows ? '.' : L.floor[y][x]; };
    // A grounded stone terrace, without floating support columns.
    // platform sides (front edges)
    for (var y = 0; y < L.rows; y++) for (var x = 0; x < L.cols; x++) {
      if (F(x, y) === '.') continue;
      if (F(x + 1, y) === '.') { var E = iso.toWorld(x + 1, y); for (var i = 0; i < HW; i++) { var px = E.x - i - 1, py = E.y + Math.floor(i / 2) + 1;
        R(c, px, py, 1, BASE_H, P.base); R(c, px, py, 1, 2, P.gold); R(c, px, py + BASE_H - 6, 1, 6, P.baseL); R(c, px, py + BASE_H - 1, 1, 1, P.baseDark); if ((x + i) % 8 === 0) R(c, px, py + 3, 1, BASE_H - 8, P.baseL); } }
      if (F(x, y + 1) === '.') { var Wp = iso.toWorld(x, y + 1); for (var j = 0; j < HW; j++) { var qx = Wp.x + j, qy = Wp.y + Math.floor(j / 2) + 1;
        R(c, qx, qy, 1, BASE_H, P.baseL); R(c, qx, qy, 1, 2, P.goldDark); R(c, qx, qy + BASE_H - 6, 1, 6, P.baseDark); R(c, qx, qy + BASE_H - 1, 1, 1, '#aab5c4'); if ((y + j) % 8 === 0) R(c, qx, qy + 3, 1, BASE_H - 8, P.base); } }
    }
    // floor tiles
    for (y = 0; y < L.rows; y++) for (x = 0; x < L.cols; x++) {
      var f = F(x, y); if (f === '.') continue; var N = iso.toWorld(x, y), top = N.y, cx = N.x;
      if (f === 'w') { diamond(c, cx, top, P.wood[(x * 7 + y * 3) % 3 === 0 ? 2 : 0]);
        for (var k = 1; k < 4; k++) { var a = iso.toWorld(x, y + k / 4), b = iso.toWorld(x + 1, y + k / 4); line(c, a.x + 1, a.y, b.x - 1, b.y, k === 2 ? P.woodSeam : P.wood[1]); }
        var s0 = iso.toWorld(x + ((x * 13 + y * 5) % 3 + 1) / 4, y); line(c, s0.x, s0.y + 1, s0.x - 3, s0.y + 2, P.woodSeam);
      } else if (f === 's' || f === 'b') { diamond(c, cx, top, f === 'b' ? P.boss : (x + y) % 2 ? P.stone : P.stone2);
        var n1 = iso.toWorld(x, y + 1), e1 = iso.toWorld(x + 1, y); line(c, n1.x, n1.y, cx, top, P.stoneSeam); line(c, cx, top, e1.x - 1, e1.y, P.stoneSeam);
      } else if (f === 'm') { diamond(c, cx, top, P.meet); var w1 = iso.toWorld(x, y + 1); line(c, w1.x, w1.y, cx, top, P.meetSeam); line(c, cx, top, cx + HW - 1, top + HH - 1, P.meetSeam);
      } else if (f === 'r') { diamond(c, cx, top, P.rug);
        var edge = function (dx, dy) { return F(x + dx, y + dy) !== 'r'; };
        if (edge(0, -1)) line(c, cx, top + 1, cx + HW - 2, top + HH, P.rugEdge); if (edge(-1, 0)) line(c, cx, top + 1, cx - HW + 2, top + HH, P.rugEdge);
        if (edge(1, 0)) line(c, cx + HW - 2, top + HH, cx, top + TH - 2, P.rugEdge); if (edge(0, 1)) line(c, cx - HW + 2, top + HH, cx, top + TH - 2, P.rugEdge);
        if ((x + y) % 2 === 0) R(c, cx - 1, top + HH - 1, 2, 2, P.rugEdge);
      }
      // gold rim on the platform edge
      if (F(x + 1, y) === '.') line(c, cx + HW - 1, top + HH - 1, cx, top + TH - 1, P.gold);
      if (F(x, y + 1) === '.') line(c, cx - HW, top + HH, cx - 1, top + TH - 1, P.gold);
    }
    theme._bossCenter = iso.toWorld(11.5, 9.5);
    // back walls
    if (L.walls.back_y) for (x = 0; x < L.cols; x++) { if (F(x, 0) === '.') continue; wallSeg(c, iso, x, 'y', inRange(x, L.walls.windows_y0), x % 4 === 0); }
    if (L.walls.back_x) for (y = 0; y < L.rows; y++) { if (F(0, y) === '.') continue; wallSeg(c, iso, y, 'x', inRange(y, L.walls.windows_x0), y % 4 === 0, L.walls.painting_x0); }
    var O = iso.toWorld(0, 0); R(c, O.x - 3, O.y - WALL_H - 3, 6, WALL_H + 3, P.wall); R(c, O.x - 3, O.y - WALL_H - 4, 6, 3, P.gold); R(c, O.x + 1, O.y - WALL_H, 2, WALL_H, P.wallShade);
    return cv;
  };
  function inRange(v, rs) { return (rs || []).some(function (r) { return v >= r[0] && v <= r[1]; }); }
  function ring(c, x, y, rad, col) { c.fillStyle = col; for (var a = 0; a < 360; a += 1.2) { var r = a * Math.PI / 180; c.fillRect(Math.round(x + Math.cos(r) * rad * HW * 1.414 / 1.0), Math.round(y + Math.sin(r) * rad * HH * 1.414), 1, 1); } }
  function wallSeg(c, iso, i, axis, win, pillar, painting) {
    var N = axis === 'y' ? iso.toWorld(i, 0) : iso.toWorld(0, i), dir = axis === 'y' ? 1 : -1;
    for (var k = 0; k < HW; k++) {
      var x = N.x + dir * k + (dir < 0 ? -1 : 0), bottom = N.y + Math.floor(k / 2), top = bottom - WALL_H;
      R(c, x, top, 1, WALL_H, axis === 'y' ? P.wall : P.wallL);
      R(c, x, top - 4, 1, 4, '#52645b'); R(c, x, top - 5, 1, 1, '#79877a');
      R(c, x, bottom - 5, 1, 5, '#8b7960');
      if (win && k > 1 && k < HW - 1) {
        R(c, x, top + 7, 1, WALL_H - 17, '#c1cfb9');
        if (k % 5 === 2) R(c, x, top + 7, 1, WALL_H - 17, '#7b7358');
        for (var q = 14; q < WALL_H - 10; q += 11) R(c, x, top + q, 1, 1, '#7b7358');
        R(c, x, top + 6, 1, 2, '#857459'); R(c, x, bottom - 10, 1, 2, '#857459');
      }
      if (painting && axis === 'x' && i >= painting[0] && i <= painting[1] && k > 2 && k < HW - 2) {
        var py = top + 10, mid = (i - painting[0]) * HW + k;
        R(c, x, py, 1, 20, '#a5906e'); R(c, x, py + 1, 1, 18, '#eee5d0');
        var ridge = 5 + Math.round(3 * Math.sin(mid / 5));
        R(c, x, py + 18 - ridge, 1, ridge, '#8f9e87');
        R(c, x, py + 18 - Math.round(ridge / 2), 1, Math.round(ridge / 2), '#657f6d');
      }
      if (pillar && k < 2) R(c, x, top, 1, WALL_H - 4, '#8a7154');
    }
  }

  /* ---------- furniture sprites ---------- */
  var SPR = {};
  theme.sprites = function (o) {
    var key = o.type + '|' + (o.w || 1) + 'x' + (o.h || 1) + '|' + (o.axis || '') + '|' + (o.v || 0) + '|' + (o.face ? o.face.join(',') : '');
    if (SPR[key]) return SPR[key];
    var f = MAKERS[o.type]; return (SPR[key] = f ? f(o) : []);
  };
  function backSide(face) { return face ? [-face[0], -face[1]] : [0, 0]; }
  var MAKERS = {
    desk: function () {
      var s = sprite(1, 1, 30, function (c, p) {
        box(c, p, 0.08, 0.06, 0.88, 0.94, 0, 12, P.white, P.shade, P.shade2);
        poly(c, [p(0.08, 0.94, 12), p(0.88, 0.94, 12), p(0.88, 0.94, 11), p(0.08, 0.94, 11)], P.gold);
        poly(c, [p(0.88, 0.06, 12), p(0.88, 0.94, 12), p(0.88, 0.94, 11), p(0.88, 0.06, 11)], P.gold);
        box(c, p, 0.12, 0.1, 0.4, 0.5, 2, 11, P.shade, '#d6dde7', '#c5cedb'); // drawer
        // monitor facing +x
        box(c, p, 0.28, 0.38, 0.36, 0.62, 12, 14, P.shade2, P.shade2, P.shade2);
        poly(c, [p(0.32, 0.12, 15), p(0.32, 0.88, 15), p(0.32, 0.88, 29), p(0.32, 0.12, 29)], P.white);
        poly(c, [p(0.34, 0.16, 16.5), p(0.34, 0.84, 16.5), p(0.34, 0.84, 27.5), p(0.34, 0.16, 27.5)], P.screen);
        for (var k = 0; k < 4; k++) { var a = p(0.35, 0.22, 25 - k * 2.6), b = p(0.35, 0.22 + 0.12 + ((k * 37) % 5) * 0.08, 25 - k * 2.6); line(theme._c = c, a[0], a[1], b[0], b[1], k % 2 ? '#8fe3ff' : '#ffd77a'); }
        poly(c, [p(0.52, 0.3, 12.5), p(0.7, 0.3, 12.5), p(0.7, 0.72, 12.5), p(0.52, 0.72, 12.5)], '#dfe5ee'); // keyboard
        poly(c, [p(0.6, 0.78, 12.5), p(0.7, 0.78, 12.5), p(0.7, 0.86, 12.5), p(0.6, 0.86, 12.5)], P.white);
      });
      s.screen = { x: 0.34, y: 0.5, z: 22 }; return [s];
    },
    chair: function (o) {
      var bk = backSide(o.face || [-1, 0]);
      var seat = sprite(1, 1, 22, function (c, p) {
        box(c, p, 0.46, 0.46, 0.54, 0.54, 0, 6, '#8a94a6', '#8a94a6', '#6f7a8c');
        poly(c, [p(0.3, 0.3, 1), p(0.7, 0.3, 1), p(0.7, 0.7, 1), p(0.3, 0.7, 1)], '#7d8798');
        box(c, p, 0.24, 0.24, 0.76, 0.76, 6, 9, '#5f6b80', '#4f5a6d', '#465063');
      });
      var x0 = 0.24, x1 = 0.76, y0 = 0.24, y1 = 0.76;
      if (bk[0] > 0) { x0 = 0.7; x1 = 0.8; } else if (bk[0] < 0) { x0 = 0.2; x1 = 0.3; } else if (bk[1] > 0) { y0 = 0.7; y1 = 0.8; } else { y0 = 0.2; y1 = 0.3; }
      var back = sprite(1, 1, 24, function (c, p) { box(c, p, x0, y0, x1, y1, 8, 21, '#6b778c', '#556075', '#4b5568'); poly(c, [p(x0, y1, 21), p(x1, y1, 21), p(x1, y1, 20), p(x0, y1, 20)], P.gold); });
      var front = bk[0] + bk[1] > 0; // backrest on the camera side -> drawn over the sitter
      seat.bias = -0.4; back.bias = front ? 0.35 : -0.35; return [seat, back];
    },
    boss_desk: function (o) {
      var s = sprite(o.w || 1, o.h || 3, 20, function (c, p) {
        box(c, p, 0.1, 0.05, 0.85, 2.95, 0, 14, P.white, P.shade, P.shade2);
        poly(c, [p(0.1, 2.95, 14), p(0.85, 2.95, 14), p(0.85, 2.95, 12), p(0.1, 2.95, 12)], P.gold);
        poly(c, [p(0.85, 0.05, 14), p(0.85, 2.95, 14), p(0.85, 2.95, 12), p(0.85, 0.05, 12)], P.gold);
        poly(c, [p(0.85, 0.05, 7), p(0.85, 2.95, 7), p(0.85, 2.95, 6), p(0.85, 0.05, 6)], P.glow);
        // low command console: a glowing glass slab tilted toward the boss (no tall monitors, so the boss stays visible)
        poly(c, [p(0.2, 0.4, 15), p(0.5, 0.4, 17), p(0.5, 2.6, 17), p(0.2, 2.6, 15)], '#bfeaff');
        poly(c, [p(0.24, 0.6, 15.5), p(0.46, 0.6, 16.6), p(0.46, 1.4, 16.6), p(0.24, 1.4, 15.5)], '#8fd8ff');
        poly(c, [p(0.24, 1.6, 15.5), p(0.46, 1.6, 16.6), p(0.46, 2.4, 16.6), p(0.24, 2.4, 15.5)], '#8fd8ff');
        var e = p(0.85, 1.5, 9); R(c, e[0] - 2, e[1] - 2, 4, 4, P.gold); R(c, e[0] - 1, e[1] - 1, 2, 2, P.goldLight);
      });
      return [s];
    },
    meeting_table: function (o) {
      return [sprite(o.w || 3, o.h || 2, 20, function (c, p) {
        box(c, p, 1.3, 0.8, 1.7, 1.2, 0, 9, P.shade2, P.shade2, '#b9c3d1');
        box(c, p, 0.15, 0.15, 2.85, 1.85, 9, 12, P.white, P.shade, P.shade2);
        poly(c, [p(0.15, 1.85, 12), p(2.85, 1.85, 12), p(2.85, 1.85, 11), p(0.15, 1.85, 11)], P.gold);
        poly(c, [p(2.85, 0.15, 12), p(2.85, 1.85, 12), p(2.85, 1.85, 11), p(2.85, 0.15, 11)], P.gold);
        poly(c, [p(1.1, 0.75, 12.5), p(1.9, 0.75, 12.5), p(1.9, 1.25, 12.5), p(1.1, 1.25, 12.5)], '#cfeefe');
        [[0.6, 0.5], [2.3, 1.4], [0.7, 1.4]].forEach(function (q) { var a = p(q[0], q[1], 13); R(c, a[0] - 2, a[1] - 1, 4, 2, '#dfe5ee'); });
      })];
    },
    bookshelf: function (o) {
      return [sprite(o.w || 2, o.h || 1, 44, function (c, p) {
        box(c, p, 0, 0.05, 2, 0.6, 0, 42, '#aa8e67', '#b57a45', '#a36b3a');
        var r = rng(42), cols = ['#9d6651', '#788c73', '#c7af79', '#608477', '#92806a', '#e2d4b5', '#ae885d', '#526e60'];
        for (var sh = 0; sh < 4; sh++) { var z0 = 3 + sh * 10; poly(c, [p(0.05, 0.6, z0), p(1.95, 0.6, z0), p(1.95, 0.6, z0 + 1), p(0.05, 0.6, z0 + 1)], P.goldDark);
          var x = 0.08; while (x < 1.9) { var bw = 0.06 + r() * 0.05, bh = 5 + Math.floor(r() * 4), col = cols[Math.floor(r() * cols.length)];
            if (r() < 0.12) { x += 0.12; continue; }
            poly(c, [p(x, 0.6, z0 + 1), p(x + bw, 0.6, z0 + 1), p(x + bw, 0.6, z0 + 1 + bh), p(x, 0.6, z0 + 1 + bh)], col); x += bw + 0.01; } }
        poly(c, [p(0, 0.6, 42), p(2, 0.6, 42), p(2, 0.6, 40), p(0, 0.6, 40)], P.gold);
      })];
    },
    coffee_bar: function (o) {
      return [sprite(o.w || 1, o.h || 3, 34, function (c, p) {
        box(c, p, 0.1, 0.05, 0.9, 2.95, 0, 15, P.white, '#aa8e67', '#b57a45');
        for (var k = 1; k < 6; k++) { var a = p(0.9, k * 0.5, 2), b = p(0.9, k * 0.5, 13); line(c, a[0], a[1], b[0], b[1], '#a36b3a'); }
        poly(c, [p(0.1, 0.05, 15), p(0.9, 0.05, 15), p(0.9, 2.95, 15), p(0.1, 2.95, 15)], P.white);
        poly(c, [p(0.9, 0.05, 15), p(0.9, 2.95, 15), p(0.9, 2.95, 14), p(0.9, 0.05, 14)], P.gold);
        poly(c, [p(0.1, 2.95, 15), p(0.9, 2.95, 15), p(0.9, 2.95, 14), p(0.1, 2.95, 14)], P.gold);
        // espresso machine facing +y
        box(c, p, 0.2, 2.1, 0.8, 2.75, 15, 31, '#8d9588', '#9aa6b6', '#8794a6');
        poly(c, [p(0.3, 2.75, 27), p(0.7, 2.75, 27), p(0.7, 2.75, 22), p(0.3, 2.75, 22)], '#2a3448');
        var d = p(0.5, 2.75, 21); R(c, d[0] - 1, d[1], 3, 2, P.white); R(c, d[0] - 4, d[1] - 9, 2, 2, '#ff6a6a'); R(c, d[0] + 3, d[1] - 9, 2, 2, '#46c49a');
        // jars + cups
        [0.5, 0.9, 1.3].forEach(function (y, i) { box(c, p, 0.3, y, 0.5, y + 0.2, 15, 21 + i, '#f7e6c8', '#e3c79a', '#d3b383'); });
        box(c, p, 0.55, 1.6, 0.7, 1.75, 15, 19, P.white, P.shade, P.shade2);
      })];
    },
    stool: function () {
      return [sprite(1, 1, 16, function (c, p) { box(c, p, 0.46, 0.46, 0.54, 0.54, 0, 9, P.gold, P.gold, P.goldDark); poly(c, [p(0.3, 0.3, 1), p(0.7, 0.3, 1), p(0.7, 0.7, 1), p(0.3, 0.7, 1)], P.goldDark);
        box(c, p, 0.28, 0.28, 0.72, 0.72, 9, 12, P.white, P.shade, P.shade2); })].map(function (s) { s.bias = -0.4; return s; });
    },
    arcade: function () {
      var s = sprite(1, 1, 40, function (c, p) {
        box(c, p, 0.15, 0.15, 0.85, 0.75, 0, 38, P.white, '#efe9ff', '#d9cff7');
        poly(c, [p(0.2, 0.75, 34), p(0.8, 0.75, 34), p(0.8, 0.75, 22), p(0.2, 0.75, 22)], '#1c2240');
        for (var k = 0; k < 5; k++) { var a = p(0.26 + k * 0.1, 0.75, 31 - (k % 3) * 2); R(c, a[0], a[1], 2, 2, ['#ff6a6a', '#ffd25a', '#4f9dff', '#46c49a', '#c08bff'][k]); }
        box(c, p, 0.2, 0.75, 0.8, 0.95, 16, 20, '#e9e2ff', '#cdbff5', '#b9a8ee');
        var j = p(0.4, 0.85, 20); R(c, j[0], j[1] - 3, 1, 3, P.outline); R(c, j[0] - 1, j[1] - 4, 3, 2, '#a54a3c'); var b = p(0.65, 0.85, 20); R(c, b[0], b[1] - 1, 2, 1, '#4f9dff');
        poly(c, [p(0.15, 0.75, 38), p(0.85, 0.75, 38), p(0.85, 0.75, 35), p(0.15, 0.75, 35)], '#c08bff');
        poly(c, [p(0.85, 0.15, 38), p(0.85, 0.75, 38), p(0.85, 0.75, 37), p(0.85, 0.15, 37)], P.gold);
      });
      s.screen = { x: 0.5, y: 0.76, z: 28 }; return [s];
    },
    armchair: function (o) {
      var bk = backSide(o.face || [1, 0]);
      return [sprite(1, 1, 22, function (c, p) {
        box(c, p, 0.15, 0.15, 0.85, 0.85, 0, 8, '#fbf6ee', '#eadfcd', '#dccfb9');
        var x0 = 0.15, x1 = 0.85, y0 = 0.15, y1 = 0.85;
        if (bk[0] > 0) x0 = 0.68; else if (bk[0] < 0) x1 = 0.32; else if (bk[1] > 0) y0 = 0.68; else y1 = 0.32;
        box(c, p, x0, y0, x1, y1, 8, 18, '#fbf6ee', '#eadfcd', '#dccfb9');
        poly(c, [p(0.15, 0.85, 1), p(0.85, 0.85, 1), p(0.85, 0.85, 0), p(0.15, 0.85, 0)], P.gold);
      })].map(function (s) { s.bias = bk[0] + bk[1] > 0 ? 0.35 : -0.35; return s; });
    },
    side_table: function () {
      return [sprite(1, 1, 22, function (c, p) { box(c, p, 0.45, 0.45, 0.55, 0.55, 0, 8, P.gold, P.gold, P.goldDark); box(c, p, 0.25, 0.25, 0.75, 0.75, 8, 10, P.white, P.shade, P.gold);
        box(c, p, 0.42, 0.42, 0.58, 0.58, 10, 14, P.white, P.shade, P.shade2); var t = p(0.5, 0.5, 15); R(c, t[0] - 2, t[1] - 3, 4, 3, '#58b368'); R(c, t[0] - 1, t[1] - 5, 2, 2, '#7cd17e'); })];
    },
    pod: function () {
      var base = sprite(1, 1, 14, function (c, p) {
        box(c, p, 0.08, 0.08, 0.92, 0.92, 0, 6, P.white, P.shade, P.shade2);
        poly(c, [p(0.08, 0.92, 3), p(0.92, 0.92, 3), p(0.92, 0.92, 2), p(0.08, 0.92, 2)], P.glow);
        poly(c, [p(0.92, 0.08, 3), p(0.92, 0.92, 3), p(0.92, 0.92, 2), p(0.92, 0.08, 2)], P.glow);
        poly(c, [p(0.2, 0.2, 6.5), p(0.8, 0.2, 6.5), p(0.8, 0.8, 6.5), p(0.2, 0.8, 6.5)], '#dbeaff');
      });
      base.bias = -0.45;
      var dome = sprite(1, 1, 34, function (c, p) {
        var ctr = p(0.5, 0.5, 6), w = 13, h = 26;
        c.fillStyle = 'rgba(180,228,255,0.30)'; c.beginPath(); c.ellipse(ctr[0], ctr[1] - h * 0.48, w, h * 0.55, 0, Math.PI, 0); c.lineTo(ctr[0] + w, ctr[1]); c.lineTo(ctr[0] - w, ctr[1]); c.fill();
        c.fillStyle = 'rgba(255,255,255,0.75)'; c.fillRect(Math.round(ctr[0] - w + 4), Math.round(ctr[1] - h * 0.55), 2, 10); c.fillRect(Math.round(ctr[0] - w + 3), Math.round(ctr[1] - h * 0.55 + 12), 1, 4);
        line(c, ctr[0] - w, ctr[1], ctr[0] + w, ctr[1], P.gold); line(c, ctr[0] - w, ctr[1] - 1, ctr[0] + w, ctr[1] - 1, P.goldLight);
        c.fillStyle = 'rgba(120,150,190,0.55)'; c.beginPath(); c.ellipse(ctr[0], ctr[1] - h * 0.48, w, h * 0.55, 0, Math.PI, 0); c.lineWidth = 1; c.strokeStyle = 'rgba(110,140,180,0.7)'; c.stroke();
      }, { soft: true });
      dome.bias = 0.45; return [base, dome];
    },
    plant: function (o) {
      var v = o.v || 0;
      return [sprite(1, 1, 40, function (c, p) {
        box(c, p, 0.3, 0.3, 0.7, 0.7, 0, 9, P.white, P.shade, P.shade2); poly(c, [p(0.3, 0.7, 7), p(0.7, 0.7, 7), p(0.7, 0.7, 6), p(0.3, 0.7, 6)], P.gold);
        poly(c, [p(0.7, 0.3, 7), p(0.7, 0.7, 7), p(0.7, 0.7, 6), p(0.7, 0.3, 6)], P.gold);
        var t = p(0.5, 0.5, 9), r = rng(5 + v * 17), G = ['#3f9e57', '#58b86a', '#7fd27f', '#2f7f49'];
        if (v === 0) { for (var i = 0; i < 26; i++) { var a = r() * 6.28, d = r() * 9; R(c, t[0] + Math.cos(a) * d * 1.1 - 2, t[1] - 13 + Math.sin(a) * d - 2, 4, 3, G[i % 4]); } }
        else if (v === 1) { R(c, t[0], t[1] - 24, 1, 24, '#8a6a3c'); for (var j = 0; j < 7; j++) { var aa = -Math.PI / 2 + (j - 3) * 0.45; for (var s = 2; s < 12; s++) R(c, t[0] + Math.cos(aa) * s, t[1] - 24 + Math.sin(aa) * s * 0.7 + s * s * 0.05, 2, 2, G[(j + s) % 3]); } }
        else { for (var q = 0; q < 6; q++) { var b = -Math.PI / 2 + (q - 2.5) * 0.5, L = 9 + r() * 6, ex = t[0] + Math.cos(b) * L, ey = t[1] - 4 + Math.sin(b) * L; line(c, t[0], t[1] - 2, ex, ey, '#2f7f49'); c.fillStyle = G[q % 3]; c.beginPath(); c.ellipse(ex, ey, 4, 3, b, 0, 7); c.fill(); } }
      })];
    },
    glass: function (o) {
      var ax = o.axis || 'y';
      var s = sprite(1, 1, 40, function (c, p) {
        var A = ax === 'y' ? [p(0.5, 0, 0), p(0.5, 1, 0)] : [p(0, 0.5, 0), p(1, 0.5, 0)], Hh = 36;
        c.fillStyle = 'rgba(190,232,255,0.32)'; c.beginPath(); c.moveTo(A[0][0], A[0][1]); c.lineTo(A[1][0], A[1][1]); c.lineTo(A[1][0], A[1][1] - Hh); c.lineTo(A[0][0], A[0][1] - Hh); c.closePath(); c.fill();
        line(c, A[0][0], A[0][1] - Hh, A[1][0], A[1][1] - Hh, P.gold); line(c, A[0][0], A[0][1] - 1, A[1][0], A[1][1] - 1, P.goldDark);
        R(c, A[0][0], A[0][1] - Hh, 1, Hh, P.goldLight);
        c.fillStyle = 'rgba(255,255,255,0.7)'; var m = [(A[0][0] * 0.6 + A[1][0] * 0.4), (A[0][1] * 0.6 + A[1][1] * 0.4)]; for (var k = 0; k < 10; k++) c.fillRect(Math.round(m[0] + k * 0.5), Math.round(m[1] - 8 - k * 2), 1, 2);
      }, { soft: true });
      s.bias = 0.1; return [s];
    }
  };

  MAKERS.boss_desk = function (o) {
    return [sprite(o.w || 1, o.h || 3, 24, function (c, p) {
      box(c, p, 0.12, 0.1, 0.9, 2.9, 0, 14, '#a28a63', '#8d7352', '#796046');
      box(c, p, 0.05, 0.05, 0.95, 2.95, 14, 16, '#c5ad82', '#ab9067', '#997b56');
      box(c, p, 0.3, 0.4, 0.7, 1.05, 16, 17, '#e5dbc2', '#d2c5a9', '#c5b697');
      box(c, p, 0.3, 1.85, 0.65, 2.15, 16, 21, '#7b9375', '#5e795f', '#526b55');
    })];
  };
  MAKERS.coffee_bar = function () {
    return [sprite(1, 3, 32, function (c, p) {
      box(c, p, 0.08, 0.08, 0.92, 2.92, 0, 15, '#ad926a', '#947550', '#806240');
      box(c, p, 0.04, 0.04, 0.96, 2.96, 15, 17, '#cdb58c', '#b49a70', '#a58b63');
      [0.5, 1.25, 2.1].forEach(function (y) {
        box(c, p, 0.35, y, 0.65, y + 0.3, 17, 22, '#78997f', '#587b67', '#4d6c5b');
        box(c, p, 0.4, y + 0.04, 0.6, y + 0.24, 22, 24, '#b1bd9b', '#8f9f7d', '#7c8e70');
      });
      box(c, p, 0.65, 1.7, 0.82, 1.9, 17, 20, '#ebe1c9', '#d2c5a7', '#bbac8b');
    })];
  };
  MAKERS.pod = function () {
    var s = sprite(1, 1, 20, function (c, p) {
      box(c, p, 0.12, 0.18, 0.28, 0.82, 0, 8, '#8c7350', '#755e40', '#67543b');
      box(c, p, 0.72, 0.18, 0.88, 0.82, 0, 8, '#8c7350', '#755e40', '#67543b');
      box(c, p, 0.06, 0.1, 0.94, 0.9, 8, 11, '#ac956e', '#927b59', '#7e6748');
      box(c, p, 0.16, 0.2, 0.84, 0.8, 11, 13, '#a5b192', '#8e9f7d', '#7c8d6b');
    }); s.bias = -0.45; return [s];
  };
  MAKERS.arcade = function () {
    return [sprite(1, 1, 43, function (c, p) {
      box(c, p, 0.18, 0.18, 0.82, 0.82, 0, 8, '#b6a183', '#99836a', '#867057');
      var root = p(0.5, 0.5, 8);
      for (var i = 0; i < 3; i++) {
        var x = root[0] + (i - 1) * 4, y = root[1] - 31 + i * 3;
        line(c, x, root[1], x + 2, y, '#60815f');
        for (var k = 0; k < 4; k++) {
          var ly = y + k * 7;
          poly(c, [[x, ly], [x + 10, ly - 5], [x + 5, ly + 1]], '#718c67');
          poly(c, [[x, ly + 2], [x - 9, ly - 3], [x - 5, ly + 3]], '#8b9e78');
        }
      }
    })];
  };
  MAKERS.glass = function (o) {
    return [sprite(1, 1, 31, function (c, p) {
      var across = o.axis !== 'y', a = across ? p(0, 0.5, 0) : p(0.5, 0, 0), b = across ? p(1, 0.5, 0) : p(0.5, 1, 0);
      line(c, a[0], a[1], a[0], a[1] - 28, '#927b58'); line(c, b[0], b[1], b[0], b[1] - 28, '#927b58');
      for (var z = 5; z <= 28; z += 7) line(c, a[0], a[1] - z, b[0], b[1] - z, '#a38d6b');
      for (var k = 1; k < 4; k++) { var x = a[0] + (b[0] - a[0]) * k / 4, y = a[1] + (b[1] - a[1]) * k / 4; line(c, x, y - 5, x, y - 28, '#ab9674'); }
    })];
  };

  /* ---------- characters (drawn directly with rects; anchor = feet centre) ---------- */
  var HAIR = ['#3b2a20', '#6b4a2e', '#1f1f28', '#c98a3a', '#8c4a2f'];
  var DEFAULT_CLOTHES = { style: 'jacket', top: '#62817d', topShade: '#506a67', topLight: '#7b9793', shirt: '#f2ead8', trousers: '#40515b', trouserShade: '#34434b', shoes: '#e2dbca', sole: '#a4aaa0', trim: '#bda776', outline: '#374740' };
  theme.drawCharacter = function (c, X, Y, s) {
    X = Math.round(X); Y = Math.round(Y);
    var fl = s.flip ? -1 : 1, A = s.color || '#4f9dff', appearance = s.appearance || {};
    var wear = appearance.clothes || DEFAULT_CLOTHES, material = appearance.material, O = wear.outline;
    var skin = material ? material.color : (s.kind === 'human' ? '#f2c9a5' : A);
    var skinShade = material ? material.shade : skin;
    function r(x, y, w, h, col) { c.fillStyle = col; c.fillRect(fl > 0 ? X + x : X - x - w, Y + y, w, h); }
    var sit = s.pose === 'sit' || s.pose === 'sleep', bob = s.pose === 'walk' ? (s.frame % 2) : (s.act === 'cheer' ? -Math.abs(Math.round(Math.sin(s.t / 120) * 3)) : 0);
    var dy = (sit ? 4 : 0) + bob, back = s.back, human = s.kind === 'human';
    // shadow
    c.fillStyle = 'rgba(40,70,110,0.18)'; c.fillRect(X - 5, Y - 1, 10, 2); c.fillRect(X - 4, Y, 8, 1);
    // Trousers and real shoes stay separate from the exposed skin/shell.
    if (!sit) {
      var l1 = s.pose === 'walk' && s.frame % 2 ? 1 : 0, l2 = s.pose === 'walk' && !(s.frame % 2) ? 1 : 0;
      function leg(x, lift) {
        r(x, -6 + dy, 4, 5 - lift, O); r(x + 1, -6 + dy, 2, 4 - lift, wear.trousers);
        r(x + 2, -5 + dy, 1, 3 - lift, wear.trouserShade);
        r(x - 1, -2 + dy - lift, 5, 2, O); r(x, -2 + dy - lift, 3, 1, wear.shoes); r(x - 1, -1 + dy - lift, 5, 1, wear.sole);
      }
      leg(-4, l1); leg(1, l2);
    } else {
      r(-5, -7 + dy, 10, 3, O); r(-4, -6 + dy, 3, 2, wear.trousers); r(1, -6 + dy, 3, 2, wear.trousers);
      r(-5, -4 + dy, 4, 1, wear.shoes); r(1, -4 + dy, 4, 1, wear.shoes);
      r(-5, -3 + dy, 4, 1, wear.sole); r(1, -3 + dy, 4, 1, wear.sole);
    }
    // A dressed torso: fabric shading, hem, collar and skin/shell at the neck.
    r(-5, -13 + dy, 10, 8, O); r(-4, -12 + dy, 8, 6, wear.top);
    r(-4, -12 + dy, 1, 5, wear.topLight); r(3, -12 + dy, 1, 5, wear.topShade); r(-4, -6 + dy, 8, 1, wear.topShade);
    r(-2, -13 + dy, 4, 3, O); r(-1, -13 + dy, 2, 3, skin); r(-1, -11 + dy, 2, 1, skinShade);
    if (back) {
      r(-3, -12 + dy, 6, 1, wear.topLight);
      if (wear.style === 'apron') { r(-3, -11 + dy, 1, 5, wear.trim); r(2, -11 + dy, 1, 5, wear.trim); r(-3, -8 + dy, 6, 1, wear.trim); }
      else r(-2, -7 + dy, 4, 1, wear.topShade);
    } else {
      r(-3, -12 + dy, 2, 1, wear.shirt); r(1, -12 + dy, 2, 1, wear.shirt);
      r(-2, -11 + dy, 1, 1, wear.shirt); r(1, -11 + dy, 1, 1, wear.shirt);
      if (wear.style === 'knit') {
        r(-4, -9 + dy, 8, 1, wear.trim); r(-3, -6 + dy, 6, 1, wear.topLight);
      } else if (wear.style === 'apron') {
        r(-3, -12 + dy, 1, 1, wear.trim); r(2, -12 + dy, 1, 1, wear.trim); r(-3, -11 + dy, 6, 5, wear.trim);
        r(-1, -9 + dy, 3, 2, wear.top); r(-1, -9 + dy, 3, 1, wear.topShade);
      } else {
        r(-1, -10 + dy, 2, 4, wear.shirt); r(-2, -10 + dy, 1, 2, wear.topLight); r(1, -10 + dy, 1, 2, wear.topShade);
        r(2, -9 + dy, 2, 1, wear.trim); r(0, -8 + dy, 1, 1, wear.trim);
        if (wear.style === 'coat') { r(-3, -8 + dy, 2, 1, wear.topShade); r(0, -6 + dy, 1, 1, wear.trim); }
      }
    }
    // arms
    var t = s.t || 0, armL = 5, armR = 5, upR = false, upL = false;
    if (s.act === 'type') { armL = 3 + (Math.floor(t / 140) % 2); armR = 3 + (Math.floor(t / 140 + 1) % 2); }
    if (s.act === 'play') { armL = 3 + (Math.floor(t / 90) % 2); armR = 3 + (Math.floor(t / 110) % 2); }
    if (s.act === 'hand' && Math.floor(t / 1600) % 3 !== 2) upR = true;
    if (s.act === 'cheer') { upR = upL = true; }
    if (s.act === 'talk') armR = 4 + (Math.floor(t / 400) % 2);
    // Sleeves/cuffs follow every arm pose; only hands show skin or robot shell.
    function arm(x, length, up) {
      if (up) {
        r(x, -21 + dy, 4, 10, O); r(x + 1, -20 + dy, 2, 2, skin); r(x + 1, -19 + dy, 2, 1, skinShade);
        r(x + 1, -18 + dy, 2, 1, wear.shirt); r(x + 1, -17 + dy, 2, 5, wear.topShade); r(x + 1, -16 + dy, 1, 4, wear.top);
      } else {
        r(x, -13 + dy, 4, length + 3, O); r(x + 1, -12 + dy, 2, length - 1, wear.topShade);
        r(x + 1, -12 + dy, 1, length - 1, wear.top); r(x + 1, -13 + dy + length, 2, 1, wear.shirt);
        r(x + 1, -12 + dy + length, 2, 2, skin); r(x + 1, -11 + dy + length, 2, 1, skinShade);
      }
    }
    arm(-8, armL, upL); arm(4, armR, upR);
    if (s.act === 'cup') { r(-9, -10 + dy, 4, 4, O); r(-8, -9 + dy, 2, 2, P.white); r(-8, -10 + dy, 2, 1, '#8a5a35');
      if (Math.floor(t / 500) % 2) { r(-8, -13 + dy, 1, 1, '#f7f2e7'); r(-7, -15 + dy, 1, 1, '#f7f2e7'); } }
    if (s.act === 'read') { r(-4, -11 + dy, 8, 5, O); r(-3, -10 + dy, 3, 3, '#f7f2e7'); r(0, -10 + dy, 3, 3, '#f4f0e6'); }
    // head
    var hy = -24 + dy, portraitTop = null, halfWidth = 9;
    if (human) {
      var hair = HAIR[s.hair % HAIR.length];
      r(-5, hy, 10, 10, O); r(-4, hy + 1, 8, 8, '#f2c9a5'); r(-5, hy - 1, 10, 4, hair); r(-5, hy + 2, 1, 4, hair); r(4, hy + 2, 1, 4, hair);
      if (back) r(-4, hy + 1, 8, 7, hair);
      else { var blink = Math.floor(t / 2900) % 7 === 0; r(-3, hy + 5, 1, blink ? 1 : 2, '#2a2230'); r(2, hy + 5, 1, blink ? 1 : 2, '#2a2230'); r(-1, hy + 8, 2, 1, '#d98f7a'); if (s.pose === 'sleep') { r(-3, hy + 5, 2, 1, '#2a2230'); r(2, hy + 5, 2, 1, '#2a2230'); } }
    } else if (s.avatar) {
      // The same sidebar head, cropped once and reused; never generated per frame.
      var head = s.avatar, max = Math.max(head.width, head.height), w = head.width / max * 23, h = head.height / max * 23;
      var closed = s.pose === 'sleep' || t % 4700 > 4540;
      portraitTop = Y - 12 + dy - h; halfWidth = Math.max(9, w / 2);
      c.save(); c.translate(X, Y - 12 + dy); c.scale(fl, 1);
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
      c.drawImage(closed ? head.closed : head.open, -w / 2, -h, w, h); c.restore();
    } else {
      r(-7, hy, 14, 11, O); r(-6, hy + 1, 12, 9, P.white); r(-6, hy + 9, 12, 1, P.shade); r(-6, hy + 1, 2, 2, '#f7f2e7');
      if (!back) {
        r(-5, hy + 3, 10, 5, P.visor);
        var sleep = s.pose === 'sleep', bl = Math.floor(t / 3100) % 6 === 0;
        if (sleep) { r(-4, hy + 6, 3, 1, A); r(1, hy + 6, 3, 1, A); }
        else if (s.act === 'stuck') { r(-4, hy + 4, 1, 1, A); r(-2, hy + 6, 1, 1, A); r(-3, hy + 5, 1, 1, A); r(1, hy + 4, 1, 1, A); r(3, hy + 6, 1, 1, A); r(2, hy + 5, 1, 1, A); }
        else { r(-3, hy + 4, 2, bl ? 1 : 3, A); r(1, hy + 4, 2, bl ? 1 : 3, A); r(-3, hy + 4, 1, 1, '#f7f2e7'); r(1, hy + 4, 1, 1, '#f7f2e7'); }
      } else { r(0, hy + 2, 1, 7, P.shade); r(-2, hy + 5, 1, 2, A); }
      if (s.style % 2 === 0) { // headphones
        r(-6, hy - 2, 12, 2, O); r(-5, hy - 1, 10, 1, A); r(-9, hy + 3, 3, 6, O); r(-8, hy + 4, 1, 4, A); r(6, hy + 3, 3, 6, O); r(7, hy + 4, 1, 4, A);
      } else { // antenna + ear lights
        r(0, hy - 4, 1, 4, O); r(-1, hy - 6, 3, 3, O); r(0, hy - 5, 1, 1, A); r(-8, hy + 3, 2, 4, O); r(-8, hy + 4, 1, 2, A); r(6, hy + 3, 2, 4, O); r(7, hy + 4, 1, 2, A);
      }
    }
    if (s.boss) { r(-4, hy - 5, 9, 3, P.goldDark); r(-4, hy - 7, 1, 2, P.gold); r(0, hy - 8, 1, 3, P.gold); r(4, hy - 7, 1, 2, P.gold); r(-3, hy - 4, 7, 1, P.goldLight); }
    return { top: portraitTop === null ? Y + hy - (s.boss ? 8 : 6) : portraitTop, halfWidth: halfWidth };
  };

  /* ---------- effects ---------- */
  var ZG = [[1, 1, 1], [0, 1, 0], [1, 1, 1]];
  theme.drawFx = function (c, kind, x, y, t, o) {
    x = Math.round(x); y = Math.round(y); o = o || {};
    if (kind === 'bang') { var b = Math.floor(t / 300) % 2, by = y - 12 - b;
      R(c, x - 4, by - 10, 9, 11, P.outline); R(c, x - 3, by - 9, 7, 9, P.red); R(c, x - 4, by - 9, 1, 9, P.outline); R(c, x + 4, by - 9, 1, 9, P.outline);
      R(c, x - 1, by + 1, 3, 2, P.outline); R(c, x, by + 1, 1, 1, P.red); R(c, x, by - 8, 1, 5, '#f7f2e7'); R(c, x, by - 2, 1, 1, '#f7f2e7'); R(c, x - 3, by - 9, 1, 1, '#ff8a92'); }
    else if (kind === 'zzz') { for (var i = 0; i < 3; i++) { var ph = ((t / 1400) + i / 3) % 1, zx = x + 4 + Math.round(ph * 8), zy = y - 4 - Math.round(ph * 16); c.globalAlpha = 1 - ph;
        for (var a = 0; a < 3; a++) for (var bb = 0; bb < 3; bb++) if (ZG[a][bb] || (a === 1 && bb === (2 - 1))) R(c, zx + bb, zy + a, 1, 1, '#4f8fe0'); } c.globalAlpha = 1; }
    else if (kind === 'sweat') { var ph2 = (t / 900) % 1; R(c, x + 7, y + 2 + Math.round(ph2 * 8), 2, 3, '#5ab8ff'); R(c, x + 7, y + 2 + Math.round(ph2 * 8), 1, 1, '#f7f2e7'); }
    else if (kind === 'swirl') { for (var k = 0; k < 6; k++) { var an = t / 260 + k * 1.047; R(c, x + Math.round(Math.cos(an) * 6), y - 6 + Math.round(Math.sin(an) * 2.5), 2, 2, k % 2 ? '#ff8a3d' : '#ffc23d'); } }
    else if (kind === 'talk') { R(c, x - 6, y - 12, 13, 8, P.outline); R(c, x - 5, y - 11, 11, 6, '#f7f2e7'); R(c, x - 3, y - 4, 2, 2, P.outline);
      for (var d = 0; d < 3; d++) R(c, x - 3 + d * 3, y - 9, 2, 2, Math.floor(t / 300) % 3 === d ? (o.color || '#4f9dff') : '#bfb59d'); }
    else if (kind === 'holo') { var hx = x - 7, hy = y - 14 - (Math.floor(t / 600) % 2); c.globalAlpha = 0.55; R(c, hx, hy, 14, 9, '#8fe8ff'); c.globalAlpha = 1;
      R(c, hx, hy, 14, 1, '#d6faff'); for (var q = 0; q < 3; q++) { var len = 3 + ((Math.floor(t / 200) + q * 5) % 8); R(c, hx + 2, hy + 2 + q * 2, len, 1, q === 1 ? (o.color || '#f7f2e7') : '#f7f2e7'); } }
    else if (kind === 'glowpulse') { var pa = 0.35 + 0.25 * Math.sin(t / 500); c.globalAlpha = pa; ring(c, x, y, 1.42, '#f7f2e7'); ring(c, x, y, 1.5, P.glow); c.globalAlpha = 1; }
  };
  theme.fireworkColors = ['#ff6a6a', '#ffd25a', '#4f9dff', '#46c49a', '#c08bff', '#f7f2e7', '#ff9f5a'];

  PO.themes = PO.themes || {}; PO.themes['default'] = theme;
}
