/*! Grokbot Visual Office, Copyright 2026 贾维斯豆, Apache-2.0.
 * Copied from themes/default.js at 8ec800f639c1af4a6502d803a1dbb59d8c0066b6.
 * Adaptation: ES-module export and isolated palette; robot drawing/actions unchanged.
 * See LICENSE and NOTICE in this directory. */
  var P = {
    skyTop: '#4aa8ff', skyBottom: '#d4f0ff', sun: '#fff6c8', sunCore: '#ffffff',
    cloud: '#ffffff', cloudShade: '#d9ecfb', cloudShade2: '#bcdaf3',
    wood: ['#d39d64', '#c98f58', '#dca972'], woodSeam: '#b37b47',
    stone: '#e8ebf0', stone2: '#eef1f5', stoneSeam: '#d3d9e2',
    meet: '#f1f4f8', meetSeam: '#dde3eb', rug: '#efe4d1', rugEdge: '#d8c4a2', boss: '#f6f8fb',
    wall: '#f8f9fb', wallL: '#eceff4', wallShade: '#dfe4eb', gold: '#e2b24c', goldDark: '#b8862b', goldLight: '#f6d98a',
    glass: '#a8dcff', glassTop: '#d9f1ff', base: '#eef1f6', baseL: '#dbe1ea', baseDark: '#c3ccd8',
    outline: '#5b6679', white: '#ffffff', shade: '#e3e8ef', shade2: '#c9d1dc', visor: '#1d2943',
    screen: '#20304f', glow: '#7fe3ff', red: '#ff3b47'
  };
var HAIR=['#3b2a20','#6b4a2e','#1f1f28','#c98a3a','#8c4a2f'];
function mix(a,b,t){return '#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('');}
export function drawRobot (c, X, Y, s) {
    X = Math.round(X); Y = Math.round(Y);
    var fl = s.flip ? -1 : 1, A = s.color || '#4f9dff', O = P.outline;
    function r(x, y, w, h, col) { c.fillStyle = col; c.fillRect(fl > 0 ? X + x : X - x - w, Y + y, w, h); }
    var sit = s.pose === 'sit' || s.pose === 'sleep', bob = s.pose === 'walk' ? (s.frame % 2) : (s.act === 'cheer' ? -Math.abs(Math.round(Math.sin(s.t / 120) * 3)) : 0);
    var dy = (sit ? 4 : 0) + bob, back = s.back, human = s.kind === 'human';
    // shadow
    c.fillStyle = 'rgba(40,70,110,0.18)'; c.fillRect(X - 5, Y - 1, 10, 2); c.fillRect(X - 4, Y, 8, 1);
    // legs
    if (!sit) { var l1 = s.pose === 'walk' && s.frame % 2 ? 1 : 0, l2 = s.pose === 'walk' && !(s.frame % 2) ? 1 : 0;
      r(-4, -6 + dy, 3, 6 - l1, O); r(1, -6 + dy, 3, 6 - l2, O); r(-3, -6 + dy, 1, 5 - l1, human ? '#4a5368' : P.white); r(2, -6 + dy, 1, 5 - l2, human ? '#4a5368' : P.white); }
    else { r(-4, -6 + dy - 1, 8, 3, O); r(-3, -6 + dy - 1, 6, 2, human ? '#4a5368' : P.shade); }
    // body
    var body = human ? A : P.white;
    r(-5, -14 + dy, 10, 9, O); r(-4, -13 + dy, 8, 7, body); r(-4, -7 + dy, 8, 1, human ? mix(A, '#000000', 0.2) : P.shade);
    if (!human && !back) { r(-1, -11 + dy, 2, 2, A); if (s.boss) { r(-3, -13 + dy, 1, 3, P.gold); r(2, -13 + dy, 1, 3, P.gold); } }
    if (human && !back) r(-1, -13 + dy, 2, 2, P.white);
    if (back && !human) r(-2, -12 + dy, 4, 4, P.shade);
    // arms
    var t = s.t || 0, armL = 5, armR = 5, upR = false, upL = false;
    if (s.act === 'type') { armL = 3 + (Math.floor(t / 140) % 2); armR = 3 + (Math.floor(t / 140 + 1) % 2); }
    if (s.act === 'play') { armL = 3 + (Math.floor(t / 90) % 2); armR = 3 + (Math.floor(t / 110) % 2); }
    if (s.act === 'hand' && Math.floor(t / 1600) % 3 !== 2) upR = true;
    if (s.act === 'cheer') { upR = upL = true; }
    if (s.act === 'talk') armR = 4 + (Math.floor(t / 400) % 2);
    var skin = human ? '#f2c9a5' : P.shade;
    if (upL) { r(-7, -21 + dy, 3, 9, O); r(-6, -20 + dy, 1, 7, skin); } else { r(-7, -13 + dy, 3, armL + 1, O); r(-6, -12 + dy, 1, armL - 1, human ? A : P.shade); r(-6, -13 + dy + armL - 1, 1, 1, skin); }
    if (upR) { r(4, -21 + dy, 3, 9, O); r(5, -20 + dy, 1, 7, skin); } else { r(4, -13 + dy, 3, armR + 1, O); r(5, -12 + dy, 1, armR - 1, human ? A : P.shade); r(5, -13 + dy + armR - 1, 1, 1, skin); }
    if (s.act === 'cup') { r(-9, -10 + dy, 4, 4, O); r(-8, -9 + dy, 2, 2, P.white); r(-8, -10 + dy, 2, 1, '#8a5a35');
      if (Math.floor(t / 500) % 2) { r(-8, -13 + dy, 1, 1, '#ffffff'); r(-7, -15 + dy, 1, 1, '#ffffff'); } }
    if (s.act === 'read') { r(-4, -11 + dy, 8, 5, O); r(-3, -10 + dy, 3, 3, '#ffffff'); r(0, -10 + dy, 3, 3, '#f4f0e6'); }
    // head
    var hy = -24 + dy;
    if (human) {
      var hair = HAIR[s.hair % HAIR.length];
      r(-5, hy, 10, 10, O); r(-4, hy + 1, 8, 8, '#f2c9a5'); r(-5, hy - 1, 10, 4, hair); r(-5, hy + 2, 1, 4, hair); r(4, hy + 2, 1, 4, hair);
      if (back) r(-4, hy + 1, 8, 7, hair);
      else { var blink = Math.floor(t / 2900) % 7 === 0; r(-3, hy + 5, 1, blink ? 1 : 2, '#2a2230'); r(2, hy + 5, 1, blink ? 1 : 2, '#2a2230'); r(-1, hy + 8, 2, 1, '#d98f7a'); if (s.pose === 'sleep') { r(-3, hy + 5, 2, 1, '#2a2230'); r(2, hy + 5, 2, 1, '#2a2230'); } }
    } else {
      r(-7, hy, 14, 11, O); r(-6, hy + 1, 12, 9, P.white); r(-6, hy + 9, 12, 1, P.shade); r(-6, hy + 1, 2, 2, '#ffffff');
      if (!back) {
        r(-5, hy + 3, 10, 5, P.visor);
        var sleep = s.pose === 'sleep', bl = Math.floor(t / 3100) % 6 === 0;
        if (sleep) { r(-4, hy + 6, 3, 1, A); r(1, hy + 6, 3, 1, A); }
        else if (s.act === 'stuck') { r(-4, hy + 4, 1, 1, A); r(-2, hy + 6, 1, 1, A); r(-3, hy + 5, 1, 1, A); r(1, hy + 4, 1, 1, A); r(3, hy + 6, 1, 1, A); r(2, hy + 5, 1, 1, A); }
        else { r(-3, hy + 4, 2, bl ? 1 : 3, A); r(1, hy + 4, 2, bl ? 1 : 3, A); r(-3, hy + 4, 1, 1, '#ffffff'); r(1, hy + 4, 1, 1, '#ffffff'); }
      } else { r(0, hy + 2, 1, 7, P.shade); r(-2, hy + 5, 1, 2, A); }
      if (s.style % 2 === 0) { // headphones
        r(-6, hy - 2, 12, 2, O); r(-5, hy - 1, 10, 1, A); r(-9, hy + 3, 3, 6, O); r(-8, hy + 4, 1, 4, A); r(6, hy + 3, 3, 6, O); r(7, hy + 4, 1, 4, A);
      } else { // antenna + ear lights
        r(0, hy - 4, 1, 4, O); r(-1, hy - 6, 3, 3, O); r(0, hy - 5, 1, 1, A); r(-8, hy + 3, 2, 4, O); r(-8, hy + 4, 1, 2, A); r(6, hy + 3, 2, 4, O); r(7, hy + 4, 1, 2, A);
      }
    }
    if (s.boss) { r(-4, hy - 5, 9, 3, P.goldDark); r(-4, hy - 7, 1, 2, P.gold); r(0, hy - 8, 1, 3, P.gold); r(4, hy - 7, 1, 2, P.gold); r(-3, hy - 4, 7, 1, P.goldLight); }
    return { top: Y + hy - (s.boss ? 8 : 6) };
  }
