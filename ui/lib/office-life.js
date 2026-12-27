// Pure, deterministic room behavior. No network, timers, model calls or physics.
export const BREAK_ACTIVITIES = ["browse", "read", "tea", "nap", "billiards", "relax", "pingpong", "badminton"];
export function activityFloor(state) {
  return state === 'idle' || state === 'offline' ? 1 : 0;
}

export const hashBot = id => [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
export function chooseRestSpot(spots, id, current = -1, preferred, excluded = []) {
  const owned = spots.findIndex(s => s.taken === id);
  const allowed = s => !excluded.includes(s.activity);
  if (current < 0 && owned >= 0 && !preferred && allowed(spots[owned])) return owned;
  const prior = spots[current]?.activity;
  const start = preferred ? BREAK_ACTIVITIES.indexOf(preferred) : prior ? (BREAK_ACTIVITIES.indexOf(prior) + 1) % BREAK_ACTIVITIES.length : hashBot(id) % BREAK_ACTIVITIES.length;
  // Wait for the next activity when occupied; don't starve a station by skipping it.
  const activity = Array.from({length: BREAK_ACTIVITIES.length}, (_, i) => BREAK_ACTIVITIES[(Math.max(0, start) + i) % BREAK_ACTIVITIES.length]).find(a => !excluded.includes(a));
  const free = spots.map((s, i) => s.activity === activity && (!s.taken || s.taken === id) ? i : -1).filter(i => i >= 0);
  if (free.length) return free[hashBot(id) % free.length];
  if (owned >= 0 && allowed(spots[owned])) return owned;
  return spots.findIndex(s => !s.taken && allowed(s));
}
export function breakDuration(id, activity) {
  return ({browse: 12, read: 29, tea: 23, nap: 36, billiards: 40, relax: 20, pingpong: 34, badminton: 38}[activity] || 20) + hashBot(id + activity) % 8;
}
// Cooldown is per bot and measured in active visual time, independent of shot paths.
export const billiardsCooldown = id => 240 + hashBot(id) % 61;
// Segment against inflated furniture footprints. Also used to smooth A* corners.
export function roomPathClear(from, to, obstacles, radius = .38) {
  return !obstacles.some(o => {
    let near = 0, far = 1;
    for (const [axis, min, max] of [['x', o.minX - radius, o.maxX + radius], ['z', o.minZ - radius, o.maxZ + radius]]) {
      const delta = to[axis] - from[axis];
      if (Math.abs(delta) < 1e-9) { if (from[axis] <= min || from[axis] >= max) return false; }
      else { const a = (min - from[axis]) / delta, b = (max - from[axis]) / delta; near = Math.max(near, Math.min(a, b)); far = Math.min(far, Math.max(a, b)); if (near >= far - 1e-9) return false; }
    }
    return near < far - 1e-9;
  });
}
const navigationGrids = new WeakMap();
// Inflated footprint navigation: computed on destination changes, never per frame.
// Eight neighbors, no diagonal corner cutting. The final seat approach is explicit.
export function roomRoute(from, to, obstacles, radius = .38) {
  const step = .4, minX = -14.2, minZ = -9.2, cols = 72, rows = 47, total = cols * rows;
  const world = n => ({x: minX + (n % cols) * step, z: minZ + Math.floor(n / cols) * step});
  const index = p => Math.max(0, Math.min(rows - 1, Math.round((p.z - minZ) / step))) * cols + Math.max(0, Math.min(cols - 1, Math.round((p.x - minX) / step)));
  // Furniture is fixed for a floor's lifetime. Reuse its grid for all destinations.
  let grid = navigationGrids.get(obstacles);
  if (!grid || grid.count !== obstacles.length || grid.radius !== radius) {
    const blocked = new Uint8Array(total);
    for (let n = 0; n < total; n++) { const p = world(n); blocked[n] = obstacles.some(o => p.x > o.minX - radius && p.x < o.maxX + radius && p.z > o.minZ - radius && p.z < o.maxZ + radius) ? 1 : 0; }
    grid = {blocked, count: obstacles.length, radius}; navigationGrids.set(obstacles, grid);
  }
  const {blocked} = grid;
  const nearest = p => { const n = index(p); if (!blocked[n]) return n; let best = -1, distance = Infinity; for (let i = 0; i < total; i++) if (!blocked[i]) { const q = world(i), d = (q.x-p.x)**2+(q.z-p.z)**2; if(d < distance){distance=d; best=i;} } return best; };
  const start = nearest(from), end = nearest(to); if(start < 0 || end < 0) return [];
  const cost = new Float64Array(total).fill(Infinity), parent = new Int32Array(total).fill(-1), closed = new Uint8Array(total), heap = [];
  const heuristic = n => {const a = world(n), b = world(end); return Math.hypot(a.x-b.x,a.z-b.z)/step;};
  const push = (n, score) => { let i=heap.length;heap.push({n,score});while(i){const p=(i-1)>>1;if(heap[p].score<=score)break;heap[i]=heap[p];i=p;}heap[i]={n,score}; };
  const pop = () => { const first=heap[0], last=heap.pop();if(heap.length){let i=0;while(i*2+1<heap.length){let c=i*2+1;if(c+1<heap.length&&heap[c+1].score<heap[c].score)c++;if(heap[c].score>=last.score)break;heap[i]=heap[c];i=c;}heap[i]=last;}return first.n; };
  cost[start]=0;push(start,heuristic(start));
  while(heap.length){const n=pop();if(closed[n])continue;closed[n]=1;if(n===end)break;const x=n%cols,z=Math.floor(n/cols);
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]){const xx=x+dx,zz=z+dz;if(xx<0||xx>=cols||zz<0||zz>=rows)continue;const next=zz*cols+xx;if(blocked[next]||closed[next]||(dx&&dz&&(blocked[z*cols+xx]||blocked[zz*cols+x])))continue;const c=cost[n]+(dx&&dz?Math.SQRT2:1);if(c<cost[next]){cost[next]=c;parent[next]=n;push(next,c+heuristic(next));}}
  }
  if(!closed[end]) return []; // No straight-line fallback through a desk.
  const cells=[];for(let n=end;n!==start;n=parent[n])cells.push(n);cells.reverse();
  const points=[];let direction='';for(let i=0;i<cells.length;i++){const prev=i?cells[i-1]:start,n=cells[i],d=`${n%cols-prev%cols},${Math.floor(n/cols)-Math.floor(prev/cols)}`;if(i&&d!==direction)points.push(world(prev));direction=d;}if(cells.length)points.push(world(end));
  if(!obstacles.some(o=>to.x>o.minX-radius&&to.x<o.maxX+radius&&to.z>o.minZ-radius&&to.z<o.maxZ+radius))points.push({x:to.x,z:to.z});
  const smooth=[];let anchor=from,first=0;
  while(first<points.length){let next=first;for(let i=points.length-1;i>first;i--)if(roomPathClear(anchor,points[i],obstacles,radius)){next=i;break;}smooth.push(points[next]);anchor=points[next];first=next+1;}
  return smooth.filter((p,i)=>Math.hypot(p.x-(i?smooth[i-1]:from).x,p.z-(i?smooth[i-1]:from).z)>.025);
}
