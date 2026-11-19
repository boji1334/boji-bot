// Persisted identity silhouettes shared by lightweight portraits and office rigs.
// A persisted avatar key selects appearance only; it never changes a bot's role.
export const BOT_DESIGN = "boji-simple-heads-2";
export const BOT_FORM = Object.freeze({headWidth:.78,headHeight:.64,headDepth:.58,headRadius:.22,eyeWidth:.035,eyeHeight:.055,eyeGap:.25});
export function tint(hex,amount) {const target=amount<0?0:255;return '#'+hex.slice(1).match(/../g).map(v=>Math.round(parseInt(v,16)+(target-parseInt(v,16))*Math.abs(amount)).toString(16).padStart(2,'0')).join('');}
const colors={
  boji:['#817a73','#c6b99f','#817a73'],blue:['#8396a4','#536d82','#8396a4'],yellow:['#bca47d','#917c5b','#bca47d'],
  green:['#a7b5a6','#54816b','#d7d8bf'],red:['#bba49d','#a46761','#dacbb2'],purple:['#b0a9b8','#847098','#73627e'],orange:['#c1ae98','#b58154','#9c7256'],
  law:['#8b9bab','#586b82','#514e65'],health:['#d3dfd7','#709e94','#e3e9df'],finance:['#a9b392','#7c8b55','#4e5c5c'],code:['#9aafb2','#59838c','#516e76'],
  design:['#ceb2ad','#af7c84','#eee0cf'],writing:['#c9b99d','#a18b63','#95816d'],education:['#d6bc98','#b19161','#b49d79'],science:['#9eb9c4','#6a92a8','#e0e7de'],
  data:['#a0bdb5','#668e85','#5d8181'],marketing:['#c8aaa8','#a37d81','#9e776a'],cooking:['#d7c5a3','#a89065','#eee6d7'],translate:['#b8b0c9','#8d7fa8','#8c7f9d'],
};
const ACCENTS={boji:'#46b891',blue:'#4f9dff',yellow:'#e2b24c',green:'#46b891',red:'#ec7275',purple:'#ae8bdf',orange:'#e9a25a'};
const PROFILES=['round','squircle','bean','pebble','spark'];
const FORMS={boji:'round',blue:'squircle',yellow:'bean',green:'pebble',purple:'spark',translate:'spark'};
const SHELLS={boji:'#f5f5f2',blue:'#a6c9ef',yellow:'#e9c673',green:'#94c9ad',red:'#e6a29e',purple:'#a582ef',translate:'#a582ef',orange:'#e4b386'};
export const BOT_IDENTITIES=Object.freeze(Object.fromEntries(Object.entries(colors).map(([key,[shell,trim]],i)=>{const accent=ACCENTS[key]||trim,coat=SHELLS[key]||shell;return[key,Object.freeze({key,design:BOT_DESIGN,animal:'robot',profile:FORMS[key]||PROFILES[i%PROFILES.length],shell:coat,trim:accent,coat,eye:'#252629',face:'#252629',paper:'#ffffff',shellLight:tint(coat,.10),shellShade:tint(coat,-.12),form:BOT_FORM})];})));
export const botIdentity=key=>Object.hasOwn(BOT_IDENTITIES,key)?BOT_IDENTITIES[key]:BOT_IDENTITIES.blue;
