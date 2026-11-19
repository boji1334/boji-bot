// Shared silhouette and eyes for the lightweight portrait and the office head.
// Coordinates are in a 100 × 100 square; there is no portrait body or faceplate.
export const HEAD_PROFILES=Object.freeze(['round','squircle','bean','pebble','spark']);
const outlines=new Map();
export function headOutline(profile='round'){
 if(!outlines.has(profile)){
  const points=[];
  for(let i=0;i<80;i++){
   const a=i/80*Math.PI*2,c=Math.cos(a),s=Math.sin(a);let x,y;
   if(profile==='squircle'){x=38*Math.sign(c)*Math.abs(c)**.55;y=38*Math.sign(s)*Math.abs(s)**.55;}
   else if(profile==='bean'){const r=1+.12*Math.sin(a)-.08*Math.cos(2*a);x=39*c*r;y=38*s*r;}
   else if(profile==='pebble'){x=36*Math.sign(c)*Math.abs(c)**.78;y=41*Math.sign(s)*Math.abs(s)**.78;const xx=x;x=xx*.966-y*.259;y=xx*.259+y*.966;}
   else if(profile==='spark'){const r=34+6*Math.cos(5*a-.4);x=c*r;y=s*r;}
   else{x=40*c;y=40*s;}
   points.push(Object.freeze([50+x,50+y]));
  }
  outlines.set(profile,Object.freeze(points));
 }
 return outlines.get(profile);
}
export function headPath(profile){return headOutline(profile).map(([x,y],i)=>`${i?'L':'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('')+'Z';}
export const HEAD_EYES=Object.freeze([{x:39,y:39,width:8,height:20},{x:59,y:35,width:8,height:20}]);
export function insideHead(x,y,profile){const p=headOutline(profile);let inside=false;for(let i=0,j=p.length-1;i<p.length;j=i++){const a=p[i],b=p[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;}return inside;}
// Used by the office texture generator without Canvas or a DOM.
export function headPixel(x,y,p,closed=false){
 if(!insideHead(x,y,p.profile))return null;
 for(const e of HEAD_EYES){const cx=e.x+4,cy=e.y+10,dx=x-cx,dy=y-cy,angle=-.42;const xx=dx*Math.cos(angle)+dy*Math.sin(angle),yy=-dx*Math.sin(angle)+dy*Math.cos(angle),h=closed?3:20;const qy=Math.max(Math.abs(yy)-(h/2-Math.min(4,h/2)),0),radius=Math.min(4,h/2);if((xx/4)**2+(qy/radius)**2<=1)return p.face;}
 return p.shell;
}
