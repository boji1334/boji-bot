import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Native browser module; no DOM is touched at import time.
import { watchVisibleMotion } from "../ui/lib/visible-motion.js";
import fs from "node:fs";
afterEach(()=>vi.unstubAllGlobals());
describe("reply avatar visibility budget",()=>{
 it("shares one observer and visibility listener, mounts only in-view avatars and cleans up",()=>{
  let notify:any;const observers:any[]=[];const listeners=new Map();const doc={visibilityState:"visible",addEventListener:vi.fn((key,fn)=>listeners.set(key,fn)),removeEventListener:vi.fn(key=>listeners.delete(key))};
  class Observer {observe=vi.fn();unobserve=vi.fn();disconnect=vi.fn();constructor(fn:any){notify=fn;observers.push(this);}}
  vi.stubGlobal("document",doc);vi.stubGlobal("IntersectionObserver",Observer);const a={},b={},changeA=vi.fn(),changeB=vi.fn();const offA=watchVisibleMotion(a,changeA),offB=watchVisibleMotion(b,changeB);
  try{expect(observers).toHaveLength(1);expect(doc.addEventListener).toHaveBeenCalledTimes(1);expect(changeA).toHaveBeenLastCalledWith(false);notify([{target:a,isIntersecting:true}]);expect(changeA).toHaveBeenLastCalledWith(true);expect(changeB).toHaveBeenLastCalledWith(false);doc.visibilityState="hidden";listeners.get("visibilitychange")();expect(changeA).toHaveBeenLastCalledWith(false);doc.visibilityState="visible";listeners.get("visibilitychange")();expect(changeA).toHaveBeenLastCalledWith(true);notify([{target:a,isIntersecting:false},{target:b,isIntersecting:true}]);expect(changeA).toHaveBeenLastCalledWith(false);expect(changeB).toHaveBeenLastCalledWith(true);}finally{offA();offB();}expect(observers[0].unobserve).toHaveBeenCalledTimes(2);expect(observers[0].disconnect).toHaveBeenCalledTimes(1);expect(listeners.size).toBe(0);
 });
 it("cleans up fallback listeners when IntersectionObserver is absent",()=>{const doc={visibilityState:"visible",addEventListener:vi.fn(),removeEventListener:vi.fn()};vi.stubGlobal("document",doc);vi.stubGlobal("IntersectionObserver",undefined);const change=vi.fn(),off=watchVisibleMotion({},change);expect(change).toHaveBeenLastCalledWith(true);off();expect(doc.removeEventListener).toHaveBeenCalledTimes(1);});
 it("uses the configured Bot portrait and native state animations without polling or new assets",()=>{const avatar=fs.readFileSync("ui/components/message-avatar.js","utf8"),chat=fs.readFileSync("ui/screens/chat.js","utf8");expect(avatar).toContain("bot=${bot}");expect(avatar).toContain("state=${state}");expect(avatar).toContain("visible &&");expect(avatar).not.toMatch(/setInterval|requestAnimationFrame|fetch\(/);expect(chat).toContain('it.role !== "user" && html`<${MessageAvatar}');expect(chat).toContain('with-avatar');expect(chat).toMatch(/\[items, generating, stopping, pending, chipsAfter, lang, canOpen, bot(?:, [\w, ]+)?\]/);});
});
