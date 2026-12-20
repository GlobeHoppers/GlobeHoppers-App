/** WP5.1: deterministic camera-state measurements. No renderer dependencies. */
export const SCHEMA = 'globehoppers.motion-benchmark.v1';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const shortestAngle = (a, b) => ((b-a+180)%360+360)%360-180;
const rad = x => x*Math.PI/180;
const mercatorY = lat => Math.log(Math.tan(Math.PI/4+rad(clamp(lat,-85.05112878,85.05112878))/2))/(2*Math.PI);
const norm = values => Math.hypot(...values);
export function summarize(values) {
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
  if(!a.length)return {count:0,mean:null,p50:null,p95:null,max:null};
  const p=q=>{const i=(a.length-1)*q,l=Math.floor(i);return a[l]+(a[Math.ceil(i)]-a[l])*(i-l);};
  return {count:a.length,mean:a.reduce((s,x)=>s+x,0)/a.length,p50:p(.5),p95:p(.95),max:a.at(-1)};
}
export function poseDelta(a,b,width=720) {
  if(!a||!b||![...a.center,...b.center,a.zoom,b.zoom,a.pitch,b.pitch,a.bearing,b.bearing].every(Number.isFinite))
    throw Error('Non-finite camera sample');
  const lon=shortestAngle(a.center[0],b.center[0]);
  const lat=b.center[1]-a.center[1];
  const h=Math.sin(rad(lat)/2)**2+Math.cos(rad(a.center[1]))*Math.cos(rad(b.center[1]))*Math.sin(rad(lon)/2)**2;
  // APPROXIMATION: a flat Mercator center shift at midpoint zoom, not actual
  // globe/pitched screen projection. Never compare this directly with video flow.
  const worldPixels=512*2**((a.zoom+b.zoom)/2);
  return {
    km:2*6371.0088*Math.asin(Math.sqrt(clamp(h,0,1))),
    proxyX:lon/360*worldPixels/width,
    proxyY:-(mercatorY(b.center[1])-mercatorY(a.center[1]))*worldPixels/width,
    zoom:b.zoom-a.zoom,pitch:b.pitch-a.pitch,bearing:shortestAngle(a.bearing,b.bearing)
  };
}
export function sampleMotion({sample,totalMs,phaseAt=()=>({type:'unknown',mode:null}),boundaries=[],fps=60,width=720}) {
  if(typeof sample!=='function'||!Number.isFinite(totalMs)||totalMs<=0||!Number.isFinite(fps)||fps<1||fps>240||width<=0)
    throw Error('Invalid sampling configuration');
  const dt=1/fps, frames=[], count=Math.floor(totalMs/1000*fps+1e-9);
  let prev=null,prevV=null,prevA=null;
  for(let i=0;i<=count;i++){
    const ms=i*1000/fps,pose=sample(ms),phase=phaseAt(ms)||{};
    // Validate the first frame too.
    poseDelta(pose,pose,width);
    const row={frame:i,ms,phase:phase.type??'unknown',mode:phase.mode??null,
      lon:pose.center[0],lat:pose.center[1],zoom:pose.zoom,pitch:pose.pitch,bearing:pose.bearing};
    if(prev){
      const d=poseDelta(prev,pose,width);
      const v=[d.proxyX/dt,d.proxyY/dt];
      Object.assign(row,{centerKmPerSec:d.km/dt,proxyScreenWidthsPerSec:norm(v),zoomPerSec:d.zoom/dt,pitchDegPerSec:d.pitch/dt,bearingDegPerSec:d.bearing/dt});
      if(prevV){
        const a=[(v[0]-prevV[0])/dt,(v[1]-prevV[1])/dt];
        row.proxyAcceleration=norm(a);
        if(prevA)row.proxyJerk=norm([(a[0]-prevA[0])/dt,(a[1]-prevA[1])/dt]);
        prevA=a;
      }
      prevV=v;
    }
    frames.push(row);prev=pose;
  }
  const keys=['centerKmPerSec','proxyScreenWidthsPerSec','zoomPerSec','pitchDegPerSec','bearingDegPerSec','proxyAcceleration','proxyJerk'];
  const summarizeRows=rows=>Object.fromEntries(keys.map(k=>[k,summarize(rows.map(r=>Number.isFinite(r[k])?Math.abs(r[k]):null))]));
  const phases={};
  for(const r of frames){const k=r.phase+(r.mode?'/'+r.mode:'');(phases[k]??=[]).push(r);}
  // Direct one-sided camera values at the boundary, independent of sample grid.
  // Large transitions are reported separately from normal frame-to-frame motion.
  const seams=boundaries.filter(b=>b.ms>0&&b.ms<totalMs).map(b=>{
    const before=sample(Math.max(0,b.ms-.001)),after=sample(b.ms);
    const d=poseDelta(before,after,width);
    return {...b,centerDeltaKm:d.km,proxyScreenWidthDelta:norm([d.proxyX,d.proxyY]),
      zoomDelta:Math.abs(d.zoom),pitchDeltaDeg:Math.abs(d.pitch),bearingDeltaDeg:Math.abs(d.bearing)};
  });
  return {fps,width,totalMs,frames,summary:summarizeRows(frames),byPhase:Object.fromEntries(Object.entries(phases).map(([k,rows])=>[k,summarizeRows(rows)])),seams};
}
