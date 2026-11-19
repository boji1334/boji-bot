// Older embedded browsers can parse the UI but lack these Array methods.
// Install before rendering, without changing implementations already present.
const maxLength=9007199254740991;
function object(value){if(value===null||value===undefined)throw new TypeError('Array receiver required');return Object(value);}
function lengthOf(value){return Math.min(Math.max(Math.floor(Number(value.length)||0),0),maxLength);}
function define(name,value){if(typeof Array.prototype[name]!=='function')Object.defineProperty(Array.prototype,name,{value,writable:true,configurable:true});}
define('at',function(index){const receiver=object(this),length=lengthOf(receiver);let n=Number(index)||0;n=n<0?Math.ceil(n):Math.floor(n);const k=n>=0?n:length+n;return k<0||k>=length?undefined:receiver[k];});
define('findLast',function(predicate,thisArg){const receiver=object(this),length=lengthOf(receiver);if(typeof predicate!=='function')throw new TypeError('Predicate must be callable');for(let i=length-1;i>=0;i--){const value=receiver[i];if(predicate.call(thisArg,value,i,receiver))return value;}return undefined;});
