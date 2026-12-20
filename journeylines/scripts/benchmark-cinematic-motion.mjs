#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SCHEMA,sampleMotion } from './motion-benchmark/metrics.mjs';
import { createFixtures } from './motion-benchmark/fixtures.mjs';
const {values}=parseArgs({options:{out:{type:'string',default:'benchmark-output/motion'},fps:{type:'string',default:'60'},width:{type:'string',default:'720'},fixture:{type:'string'},baseline:{type:'string'}}});
const fps=Number(values.fps),width=Number(values.width);
if(!Number.isFinite(fps)||fps<1||fps>240||!Number.isInteger(width)||width<100||width>4096)throw Error('Invalid fps or viewport width');
const fixtures=createFixtures().filter(f=>!values.fixture||f.id===values.fixture);
if(!fixtures.length)throw Error('Unknown fixture: '+values.fixture);
fs.mkdirSync(values.out,{recursive:true});
const num=x=>Number.isFinite(x)?x.toFixed(3):'—';
const cols=['frame','ms','phase','mode','lon','lat','zoom','pitch','bearing','centerKmPerSec','proxyScreenWidthsPerSec','zoomPerSec','pitchDegPerSec','bearingDegPerSec','proxyAcceleration','proxyJerk'];
const cases=[];
for(const f of fixtures){
  const {frames,...metrics}=sampleMotion({...f,fps,width});
  fs.writeFileSync(path.join(values.out,f.id+'.csv'),cols.join(',')+'\n'+frames.map(r=>cols.map(k=>r[k]??'').join(',')).join('\n')+'\n');
  const peakFrames=Object.fromEntries(['proxyScreenWidthsPerSec','proxyAcceleration','proxyJerk','zoomPerSec','bearingDegPerSec','pitchDegPerSec'].map(k=>{
    const peak=frames.filter(r=>Number.isFinite(r[k])).reduce((best,r)=>!best||Math.abs(r[k])>Math.abs(best[k])?r:best,null);
    return [k,peak?{ms:peak.ms,phase:peak.phase,mode:peak.mode,value:peak[k]}:null];
  }));
  cases.push({id:f.id,description:f.description,geometryNote:f.geometryNote,frameCount:frames.length,peakFrames,...metrics});
}
const report={schema:SCHEMA,kind:'camera-plan',fps,viewportWidth:width,preset:'scenic',notes:[
  'Samples existing cinematic scene/history engine with Scenic Earth zoom adjustment.',
  'Mercator screen-width speeds, acceleration and jerk are proxies, not rendered globe optical flow.',
  'No FPS or GPU performance is inferred from deterministic sampling.',
  'Surface fixtures are explicitly illustrative geometry, not navigation or reviewed routes.'
],cases};
fs.writeFileSync(path.join(values.out,'camera-plan.json'),JSON.stringify(report,null,2)+'\n');
const out=['# Camera plan benchmark','',`Sample rate: ${fps} Hz; viewport width: ${width} px; Scenic Earth pose adjustment.`,'',
'| Fixture | Seconds | Samples | Pan proxy p95 (widths/s) | Pan proxy p95 accel (widths/s²) | Peak zoom/s | Peak bearing °/s | Max seam zoom Δ |',
'|---|---:|---:|---:|---:|---:|---:|---:|'];
for(const c of cases)out.push(`| ${c.id} | ${num(c.totalMs/1000)} | ${c.frameCount} | ${num(c.summary.proxyScreenWidthsPerSec.p95)} | ${num(c.summary.proxyAcceleration.p95)} | ${num(c.summary.zoomPerSec.max)} | ${num(c.summary.bearingDegPerSec.max)} | ${num(Math.max(0,...c.seams.map(s=>s.zoomDelta)))} |`);
out.push('',...report.notes.map(x=>'- '+x));
if(values.baseline){
  const old=JSON.parse(fs.readFileSync(values.baseline,'utf8'));
  if(old.schema!==SCHEMA||old.kind!==report.kind||old.fps!==fps||old.viewportWidth!==width||old.preset!==report.preset)throw Error('Incompatible baseline: match schema, sample rate, viewport and map preset');
  out.push('','## Relative to baseline','','| Fixture | Pan p95 change | Acceleration p95 change | Jerk p95 change |','|---|---:|---:|---:|');
  for(const c of cases){
    const b=old.cases.find(x=>x.id===c.id);if(!b)continue;
    const delta=k=>{const x=b.summary[k].p95,y=c.summary[k].p95;return Number.isFinite(x)&&x>0&&Number.isFinite(y)?((y/x-1)*100).toFixed(1)+'%':'n/a';};
    out.push(`| ${c.id} | ${delta('proxyScreenWidthsPerSec')} | ${delta('proxyAcceleration')} | ${delta('proxyJerk')} |`);
  }
}
fs.writeFileSync(path.join(values.out,'camera-plan.md'),out.join('\n')+'\n');
console.log(out.join('\n'));
