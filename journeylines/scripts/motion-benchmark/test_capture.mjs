import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn,spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const html=`<!doctype html><style>body{margin:0}canvas{width:100vw;height:100vh}</style><canvas width="320" height="320"></canvas><script>
const ctx=document.querySelector('canvas').getContext('2d');let ms=0,trace=null,playing=false,interval;
function draw(){ctx.fillStyle='#123456';ctx.fillRect(0,0,320,320);for(let x=0;x<320;x+=12){ctx.fillStyle=x%24?'#89a5ca':'#d6b47b';ctx.fillRect((x+ms/10)%320,30+x/4,8,140)}if(trace)trace.events.push({wallMs:performance.now(),playbackMs:ms,tilesLoaded:true,buffering:false});}
draw();
window.__CINEMATIC_GLOBEHOPPERS__={version:'synthetic-test-fixture',durationMs:10000,getState:()=>({ready:true}),renderMotionFrame:async time=>{ms=time;draw();return {elapsedMs:ms,pose:{center:[0,0],zoom:4,pitch:0,bearing:0},tilesLoaded:true};},
startMotionTrace(){trace={startWallMs:performance.now(),events:[]};},stopMotionTrace(){const t=trace;trace=null;return {...t,endWallMs:performance.now()};},
play(){playing=true;interval=setInterval(()=>{ms+=16;draw()},16)},pause(){playing=false;clearInterval(interval)}};
</script>`;
test('capture CLI produces playable deterministic video and callback telemetry against synthetic browser fixture',async()=>{
  const out=fs.mkdtempSync(path.join(os.tmpdir(),'gh-capture-test-'));
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(html);});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const capture=fileURLToPath(new URL('../capture-cinematic-motion.mjs',import.meta.url));
    const args=[capture,'--url','http://127.0.0.1:'+server.address().port,'--out',out,'--fps','10','--seconds','.4','--size','320','--live-seconds','.25'];
    if(process.env.CHROMIUM_PATH)args.push('--chromium-path',process.env.CHROMIUM_PATH);
    const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});let output='';
    child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
    assert.equal(code,0,output);
    const report=JSON.parse(fs.readFileSync(path.join(out,'browser-motion.json'),'utf8'));
    assert.equal(report.capturedFrames,4);assert.equal(report.tilesReadyFrames,4);
    assert.ok(report.trace.summary.renderCallbacks>=2);
    assert.equal(report.frames[3].elapsedMs,300);
    const ff=spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=nb_frames,width,height','-of','json',path.join(out,'globehoppers-motion.mp4')],{encoding:'utf8'});
    assert.equal(ff.status,0,ff.stderr);const [stream]=JSON.parse(ff.stdout).streams;
    assert.equal(Number(stream.nb_frames),4);assert.equal(stream.width,320);assert.equal(stream.height,320);
  }finally{await new Promise(r=>server.close(r));fs.rmSync(out,{recursive:true,force:true});}
});
