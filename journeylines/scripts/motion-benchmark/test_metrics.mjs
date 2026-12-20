import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleMotion,poseDelta,shortestAngle,summarize } from './metrics.mjs';
import { createFixtures } from './fixtures.mjs';
const pose=(lon,zoom=4,bearing=0)=>({center:[lon,0],zoom,pitch:30,bearing});
test('wrapping and known constant-speed planar proxy',()=>{
  assert.equal(shortestAngle(179,-179),2);
  assert.equal(shortestAngle(-179,179),-2);
  assert.equal(shortestAngle(720,1),1);
  const d=poseDelta(pose(179),pose(-179),720);
  assert.ok(d.km>220&&d.km<225);
  assert.ok(Math.abs(d.proxyX-2/360*512*16/720)<1e-10);
  const r=sampleMotion({sample:ms=>pose(ms/1000),totalMs:2000,fps:60,width:720});
  assert.equal(r.frames.length,121);
  assert.ok(Math.abs(r.summary.proxyScreenWidthsPerSec.p95-512*16/360/720)<1e-9);
  assert.ok(r.summary.proxyAcceleration.max<1e-9);
  assert.ok(r.summary.proxyJerk.max<1e-7);
});
test('known zoom, pitch and bearing rates and invalid data',()=>{
  const r=sampleMotion({sample:ms=>({center:[0,0],zoom:4+ms/1000,pitch:30+2*ms/1000,bearing:179+3*ms/1000}),totalMs:1000});
  assert.ok(Math.abs(r.summary.zoomPerSec.p95-1)<1e-10);
  assert.ok(Math.abs(r.summary.pitchDegPerSec.p95-2)<1e-10);
  assert.ok(Math.abs(r.summary.bearingDegPerSec.p95-3)<1e-9);
  assert.throws(()=>sampleMotion({sample:()=>pose(NaN),totalMs:100}),/Non-finite/);
  assert.throws(()=>sampleMotion({sample:()=>pose(0),totalMs:100,fps:0}),/Invalid/);
  assert.equal(summarize([NaN,null,undefined]).p95,null);
});
test('deliberate camera seam reports the discontinuity',()=>{
  const r=sampleMotion({sample:ms=>pose(ms<500?0:1,ms<500?4:5),totalMs:1000,boundaries:[{ms:500,label:'injected cut'}]});
  assert.equal(r.seams[0].zoomDelta,1);
  assert.ok(r.seams[0].centerDeltaKm>100);
});
test('existing eight fixture scenes are deterministic, finite and seam-continuous',()=>{
  const fixtures=createFixtures();
  assert.equal(fixtures.length,8);
  for(const f of fixtures){
    const a=sampleMotion({...f,fps:60,width:720}),b=sampleMotion({...f,fps:60,width:720});
    assert.deepEqual(a,b,f.id);
    assert.ok(a.frames.every(r=>Number.isFinite(r.lon)&&Number.isFinite(r.zoom)&&Math.abs(r.bearing)<=25.0001),f.id);
    assert.ok(a.seams.every(s=>s.zoomDelta<.001&&s.centerDeltaKm<.02&&s.bearingDeltaDeg<.001),f.id);
    if(f.id==='shared-home')assert.equal(a.seams.filter(s=>s.label==='shared-home bridge').length,2);
  }
});
