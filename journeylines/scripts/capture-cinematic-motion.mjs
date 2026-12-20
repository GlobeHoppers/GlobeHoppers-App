#!/usr/bin/env node
/** Opt-in capture against GlobeHoppers itself; never installs/runs third-party APK. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { summarize } from './motion-benchmark/metrics.mjs';
const { chromium }=createRequire(import.meta.url)('playwright');
const {values}=parseArgs({options:{
  url:{type:'string',default:'http://127.0.0.1:5173/cinematic/'},out:{type:'string',required:true},
  start:{type:'string',default:'0'},seconds:{type:'string',default:'4'},fps:{type:'string',default:'30'},
  size:{type:'string',default:'720'},preset:{type:'string',default:'local'},
  'live-seconds':{type:'string',default:'5'},'tile-wait-ms':{type:'string',default:'3000'},
  'history':{type:'boolean',default:false},'chromium-path':{type:'string'}
}});
if(!values.out)throw Error('--out is required');
const fps=Number(values.fps),size=Number(values.size),start=Number(values.start)*1000,seconds=Number(values.seconds),live=Number(values['live-seconds']),tileWait=Number(values['tile-wait-ms']);
if(!Number.isInteger(fps)||fps<1||fps>60||!Number.isInteger(size)||size<240||size>1920||size%2||
  ![start,seconds,live,tileWait].every(Number.isFinite)||start<0||seconds<=0||seconds>120||live<0||live>120||tileWait<0||tileWait>30000)
  throw Error('Invalid capture parameters');
const url=new URL(values.url);
url.searchParams.set('capture','1');url.searchParams.set('motionBenchmark','1');url.searchParams.set('map',values.preset);
url.searchParams.delete('exhibition');
if(values.history)url.searchParams.delete('demo');else url.searchParams.set('demo','1');
fs.mkdirSync(values.out,{recursive:true});
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'gh-motion-frames-'));
let browser;
try{
  browser=await chromium.launch({headless:true,...(values['chromium-path']?{executablePath:values['chromium-path']}:{}),
  args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage','--no-sandbox']});
  const page=await browser.newPage({viewport:{width:size,height:size},deviceScaleFactor:1});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url.toString(),{waitUntil:'domcontentloaded',timeout:30000});
  await page.waitForFunction(()=>window.__CINEMATIC_GLOBEHOPPERS__?.getState().ready,null,{timeout:120000});
  const meta=await page.evaluate(()=>{const a=window.__CINEMATIC_GLOBEHOPPERS__;return{duration:a.durationMs,version:a.version,benchmark:typeof a.renderMotionFrame==='function'};});
  if(!meta.benchmark)throw Error('The supplied build lacks opt-in WP5.1 benchmark instrumentation');
  if(start+seconds*1000>meta.duration+.01)throw Error('Clip exceeds playlist duration');
  const count=Math.floor(seconds*fps+1e-9);
  if(count<2)throw Error('Clip must contain at least two frames');
  const frames=[];
  for(let i=0;i<count;i++){
    const ms=start+i*1000/fps;
    const frame=await page.evaluate(async({ms,tileWait})=>{
      const a=window.__CINEMATIC_GLOBEHOPPERS__,deadline=performance.now()+tileWait;
      let result=await a.renderMotionFrame(ms);
      while(!result.tilesLoaded&&performance.now()<deadline){
        await new Promise(r=>setTimeout(r,100));result=await a.renderMotionFrame(ms);
      }
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      return result;
    },{ms,tileWait});
    if(Math.abs(frame.elapsedMs-ms)>.5)throw Error('Playback timestamp drift at frame '+i);
    frames.push({frame:i,requestedMs:ms,...frame});
    await page.screenshot({path:path.join(folder,String(i).padStart(6,'0')+'.png'),animations:'disabled',type:'png'});
  }
  const video=path.resolve(values.out,'globehoppers-motion.mp4');
  const result=spawnSync('ffmpeg',['-v','error','-y','-framerate',String(fps),'-i',path.join(folder,'%06d.png'),'-c:v','libx264','-crf','15','-pix_fmt','yuv420p',video],{encoding:'utf8'});
  if(result.status!==0)throw Error('FFmpeg capture encoding failed: '+result.stderr);
  let trace=null;
  if(live>0){
    await page.evaluate(async ms=>{const a=window.__CINEMATIC_GLOBEHOPPERS__;await a.renderMotionFrame(ms);a.startMotionTrace();a.play();},start);
    await page.waitForTimeout(live*1000);
    trace=await page.evaluate(()=>{const a=window.__CINEMATIC_GLOBEHOPPERS__,trace=a.stopMotionTrace();a.pause();return trace;});
    if(!trace||trace.events.length<2)throw Error('Insufficient MapLibre render callback telemetry');
    const intervals=trace.events.slice(1).map((e,i)=>e.wallMs-trace.events[i].wallMs);
    trace.summary={renderCallbacks:trace.events.length,callbackIntervalsMs:summarize(intervals),callbackIntervalsOver33ms:intervals.filter(x=>x>33.34).length,
      tilesReadyCallbacks:trace.events.filter(x=>x.tilesLoaded).length,bufferingCallbacks:trace.events.filter(x=>x.buffering).length,
      firstPlaybackMs:trace.events[0].playbackMs,lastPlaybackMs:trace.events.at(-1).playbackMs};
  }
  const report={schema:'globehoppers.browser-motion.v1',version:meta.version,preset:values.preset,history:values.history,startMs:start,fps,viewport:size,
    capturedFrames:frames.length,tilesReadyFrames:frames.filter(f=>f.tilesLoaded).length,frames,trace,errors,
    notes:['Deterministic seek capture does not measure real-time FPS.','Live trace intervals are MapLibre render callbacks, not physical display presents; software/headless results are environment-specific.','Any non-ready tile frames must be excluded or recaptured before matching visual benchmarks.']};
  fs.writeFileSync(path.join(values.out,'browser-motion.json'),JSON.stringify(report,null,2)+'\n');
  if(errors.length)throw Error('Browser runtime errors: '+errors.join('; '));
  console.log(JSON.stringify({capturedFrames:report.capturedFrames,tilesReadyFrames:report.tilesReadyFrames,trace:trace?.summary,errors},null,2));
}finally{try{await browser?.close();}finally{fs.rmSync(folder,{recursive:true,force:true});}}
