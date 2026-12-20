#!/usr/bin/env python3
"""WP5.1 video motion benchmark. Uses FFmpeg/libvidstab + NumPy; no APK execution.
The estimated similarity transform describes apparent image motion, not the
proprietary renderer's camera pose. Low-confidence and cut-adjacent frames
are excluded, with coverage reported. Source footage never enters the repo.
"""
import argparse, csv, hashlib, json, math, os, re, subprocess, tempfile, zipfile
from pathlib import Path
import numpy as np

SCHEMA = "globehoppers.video-motion.v1"
APK_MEMBER = "res/raw/assets_multwelcome1x160sapp.mp4"
FIELDS = re.compile(r"\(LM\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)\)")
def run(args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout
def describe(xs):
    a=np.asarray([x for x in xs if x is not None and np.isfinite(x)],dtype=float)
    if not a.size:return dict(count=0,mean=None,p50=None,p95=None,max=None)
    return dict(count=int(a.size),mean=float(a.mean()),p50=float(np.percentile(a,50)),p95=float(np.percentile(a,95)),max=float(a.max()))
def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()

def parse_motion(path):
    data={}
    for line in path.read_text().splitlines():
        m=re.match(r"Frame\s+(\d+)",line)
        if m:data[int(m.group(1))-1]=np.asarray([[float(x) for x in match] for match in FIELDS.findall(line)],dtype=float).reshape(-1,7)
    return data

def parse_scenes(path):
    scores={}; index=None
    for line in path.read_text().splitlines():
        match=re.search(r"frame:\s*(\d+)",line)
        if match:index=int(match.group(1))
        match=re.search(r"lavfi\.scd\.score=([\d.]+)",line)
        if match and index is not None:scores[index]=float(match.group(1))
    return scores

def fit_similarity(vectors,w,h,seed=51):
    """Robust least-squares similarity field with spatial consensus.

    vidstab reports local block displacements, not guaranteed feature matches.
    Fit dx=tx+a*x-b*y, dy=ty+b*x+a*y in centered pixel coordinates.
    Similarity is a deliberately limited approximation of pitched globe motion.
    """
    if len(vectors)<6:return dict(accepted=False,reason='insufficient_vectors',vectors=len(vectors))
    points=vectors[:,2:4]-np.array([w/2,h/2])
    motion=vectors[:,:2]
    # Ignore extreme / malformed displacements and weakly textured blocks.
    valid=np.isfinite(vectors).all(axis=1)&(vectors[:,5]>=.05)&(np.linalg.norm(motion,axis=1)<.35*max(w,h))
    points,motion=points[valid],motion[valid]
    n=len(points)
    if n<6:return dict(accepted=False,reason='insufficient_vectors',vectors=n)
    rng=np.random.default_rng(seed)
    if n<=18:
        pairs=np.array([(i,j) for i in range(n) for j in range(i+1,n)])
    else:
        pairs=rng.integers(0,n,size=(160,2))
    p,q=pairs.T
    dp=points[q]-points[p]; dm=motion[q]-motion[p]
    denom=np.sum(dp*dp,axis=1)
    good=denom>(min(w,h)*.09)**2
    p,q,dp,dm,denom=p[good],q[good],dp[good],dm[good],denom[good]
    if len(p)==0:return dict(accepted=False,reason='poor_spatial_coverage',vectors=n)
    a=np.sum(dp*dm,axis=1)/denom
    b=(dp[:,0]*dm[:,1]-dp[:,1]*dm[:,0])/denom
    x,y=points.T
    tx=motion[p,0]-a*points[p,0]+b*points[p,1]
    ty=motion[p,1]-b*points[p,0]-a*points[p,1]
    predx=tx[:,None]+a[:,None]*x-b[:,None]*y
    predy=ty[:,None]+b[:,None]*x+a[:,None]*y
    residual=np.hypot(predx-motion[None,:,0],predy-motion[None,:,1])
    threshold=max(1.75,min(w,h)*.005)
    masks=residual<=threshold;counts=masks.sum(axis=1)
    # Most inliers first, then lowest mean inlier residual.
    error=np.where(masks,residual,0).sum(axis=1)/np.maximum(counts,1)
    best=np.lexsort((error,-counts))[0]; mask=masks[best]
    if mask.sum()<6:return dict(accepted=False,reason='insufficient_consensus',vectors=n)
    # Refine on the inliers and reassess consensus, rather than assuming the
    # two-vector candidate gives an accurate transform.
    for _ in range(2):
        px,py=points[mask].T
        A=np.empty((len(px)*2,4))
        A[0::2]=np.column_stack([np.ones(len(px)),np.zeros(len(px)),px,-py])
        A[1::2]=np.column_stack([np.zeros(len(px)),np.ones(len(px)),py,px])
        v=np.linalg.lstsq(A,motion[mask].reshape(-1),rcond=None)[0]
        tx,ty,a,b=v
        residual=np.hypot(tx+a*x-b*y-motion[:,0],ty+b*x+a*y-motion[:,1])
        mask=residual<=threshold
        if mask.sum()<6:return dict(accepted=False,reason='insufficient_consensus',vectors=n)
    xy=points[mask]; span=np.ptp(xy,axis=0)/[w,h]
    quadrants=len(set(zip(xy[:,0]>=0,xy[:,1]>=0)))
    confidence=float(mask.mean())
    meta=dict(vectors=n,inliers=int(mask.sum()),inlier_fraction=confidence,span_x=float(span[0]),span_y=float(span[1]),quadrants=quadrants,
              residual_px=float(np.median(residual[mask])))
    scale=math.hypot(1+a,b)
    if confidence<.45 or min(span)<.25 or quadrants<3 or not .6<scale<1.65:
        return dict(accepted=False,reason='poor_consensus_or_coverage',**meta)
    return dict(accepted=True,reason='accepted',translate_x_widths=float(tx/w),translate_y_widths=float(ty/w),
                scale_log2=float(math.log2(scale)),rotation_deg=float(math.degrees(math.atan2(b,1+a))),**meta)

def analyze(video, out, fps=30, max_width=480, cut_threshold=10., source=None, exclude_ranges=()):
    out.mkdir(parents=True,exist_ok=True)
    info=json.loads(run(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate,avg_frame_rate:format=duration','-of','json',str(video)]))
    stream=info['streams'][0]; ow,oh=stream['width'],stream['height']
    # Limit longest dimension; retain aspect. Motion translations use image width.
    ratio=min(1,max_width/max(ow,oh))
    w=max(2,int(ow*ratio/2)*2);h=max(2,int(oh*ratio/2)*2)
    if min(w,h)<120:raise ValueError('Footage too small or narrow for robust block matching')
    with tempfile.TemporaryDirectory(prefix='gh-motion-') as temp:
        # Filter paths are passed relative to a private cwd to avoid escaping.
        tmp=Path(temp)
        filt=f'fps={fps},scale={w}:{h},scdet=threshold={cut_threshold},metadata=mode=print:key=lavfi.scd.score:file=scenes.txt,vidstabdetect=shakiness=8:accuracy=12:stepsize=4:mincontrast=0.10:result=motions.trf'
        subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-threads','1','-filter_threads','1','-noautorotate','-i',str(video.resolve()),'-vf',filt,'-an','-f','null','-'],cwd=tmp,check=True,env={**os.environ,'OMP_NUM_THREADS':'1'})
        vectors=parse_motion(tmp/'motions.trf'); scores=parse_scenes(tmp/'scenes.txt')
    if not vectors:raise ValueError('No decoded motion frames')
    # Cut detector is a candidate detector; fades and fast motion may also exceed it.
    candidates=sorted(i for i,s in scores.items() if s>=cut_threshold and i>0)
    pad=max(1,round(fps*.10))
    excluded={i for c in candidates for i in range(max(0,c-pad),c+pad+1)}
    frames=[];last=None;last_acc=None
    for i in range(max(vectors)+1):
        row={'frame':i,'time_s':i/fps,'scene_score':scores.get(i),'cut_candidate':i in candidates}
        if i==0 or i in excluded:
            row.update(accepted=False,reason='initial_frame' if i==0 else 'cut_neighborhood')
        elif any(a<=i/fps<b for a,b in exclude_ranges):
            row.update(accepted=False,reason='manual_edit_exclusion')
        else:
            row.update(fit_similarity(vectors.get(i,np.empty((0,7))),w,h,51+i))
        if row['accepted']:
            vx=row['translate_x_widths']*fps;vy=row['translate_y_widths']*fps
            row.update(apparent_pan_widths_s=math.hypot(vx,vy),apparent_zoom_log2_s=abs(row['scale_log2'])*fps,apparent_rotation_deg_s=abs(row['rotation_deg'])*fps)
            if last is not None:
                ax=(vx-last[0])*fps;ay=(vy-last[1])*fps
                row['apparent_pan_accel_widths_s2']=math.hypot(ax,ay)
                if last_acc is not None:row['apparent_pan_jerk_widths_s3']=math.hypot(ax-last_acc[0],ay-last_acc[1])*fps
                last_acc=(ax,ay)
            last=(vx,vy)
        else:last=None;last_acc=None
        frames.append(row)
    valid=[r for r in frames if r['accepted']]
    metrics=['apparent_pan_widths_s','apparent_zoom_log2_s','apparent_rotation_deg_s','apparent_pan_accel_widths_s2','apparent_pan_jerk_widths_s3','residual_px']
    # Segment at excluded edit neighborhoods, including manual montage intervals.
    # Low-confidence measurements stay in each span as explicit coverage loss.
    segments=[];start=None
    for i in range(len(frames)+1):
        allowed=i<len(frames) and frames[i]['reason'] not in ('cut_neighborhood','manual_edit_exclusion','initial_frame')
        if allowed and start is None:start=i
        if not allowed and start is not None:
            part=frames[start:i];ok=[r for r in part if r['accepted']]
            segments.append(dict(start_s=start/fps,end_s=i/fps,frames=len(part),accepted=len(ok),coverage=len(ok)/len(part),
                                 summary={k:describe([r.get(k) for r in ok]) for k in metrics}))
            start=None
    reasons={}
    for r in frames:
        reason=r['reason'];reasons[reason]=reasons.get(reason,0)+1
    report=dict(schema=SCHEMA,kind='video-optical-motion',source=source or {'filename':video.name,'sha256':sha(video)},
                source_video={'width':ow,'height':oh,'r_frame_rate':stream.get('r_frame_rate'),'duration_s':float(info['format']['duration']) if info.get('format',{}).get('duration') not in (None,'N/A') else None},
                config=dict(fps=fps,width=w,height=h,max_dimension=max_width,cut_threshold=cut_threshold,cut_pad_frames=pad),
                manual_exclusion_ranges_s=[list(x) for x in exclude_ranges],frame_count=len(frames),accepted_frames=len(valid),accepted_fraction=len(valid)/len(frames),reasons=reasons,
                cut_candidate_times_s=[i/fps for i in candidates],summary={k:describe([r.get(k) for r in valid]) for k in metrics},segments=segments,
                caveats=['Apparent similarity motion only; not actual camera state or true map frame rate.',
                         'Moving actors, overlaid text, perspective, editing and low texture can bias or invalidate estimates.',
                         'Candidate cuts and neighboring frames excluded; cut scores do not prove a camera cut.',
                         'Rates are from resampled footage; acceleration/jerk amplify quantization and matching noise. Compare like-for-like clips and coverage, not global promo aggregates.'])
    (out/'video-motion.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
    fields=list(dict.fromkeys(k for r in frames for k in r))
    with (out/'video-motion.csv').open('w',newline='') as f:
        writer=csv.DictWriter(f,fieldnames=fields);writer.writeheader();writer.writerows(frames)
    return report

def compare(reference,candidate):
    if any(r.get('schema')!=SCHEMA or r.get('kind')!='video-optical-motion' for r in (reference,candidate)):raise ValueError('Both inputs must be video-motion reports')
    # Same sample rate, analysis dimensions and cut threshold prevent false comparisons.
    if reference['config']!=candidate['config']:raise ValueError('Incompatible analysis configuration; match aspect, resolution, sampling and cut settings')
    def stat(r,key):return r['summary'][key]['p95']
    keys=['apparent_pan_widths_s','apparent_zoom_log2_s','apparent_rotation_deg_s','apparent_pan_accel_widths_s2','apparent_pan_jerk_widths_s3']
    result={k:{'reference_p95':stat(reference,k),'candidate_p95':stat(candidate,k),
               'relative_change_pct':(stat(candidate,k)/stat(reference,k)-1)*100 if stat(reference,k) not in (None,0) and stat(candidate,k) is not None else None} for k in keys}
    return {'schema':'globehoppers.video-comparison.v1','coverage':{'reference':reference['accepted_fraction'],'candidate':candidate['accepted_fraction']},
            'comparison_warning':'Diagnostic only; clips must depict matched routes, framing, visual style and editing. Low confidence is not zero movement. No similarity pass/fail score.', 'metrics':result}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    src=parser.add_mutually_exclusive_group(required=True)
    src.add_argument('--apk',type=Path);src.add_argument('--video',type=Path);src.add_argument('--compare',nargs=2,type=Path,metavar=('REFERENCE_JSON','CANDIDATE_JSON'))
    parser.add_argument('--exclude',action='append',default=[],metavar='START:END',help='Exclude an observed montage edit/fade interval (seconds); repeatable.');parser.add_argument('--out',type=Path,required=True);parser.add_argument('--fps',type=int,default=30);parser.add_argument('--max-dimension',type=int,default=480);parser.add_argument('--cut-threshold',type=float,default=10.)
    args=parser.parse_args()
    if not 1<=args.fps<=60 or not 240<=args.max_dimension<=960 or not 0<args.cut_threshold<=100:parser.error('Invalid analysis configuration')
    try:
        exclude_ranges=[tuple(map(float,r.split(':'))) for r in args.exclude]
        if any(len(r)!=2 or not all(map(math.isfinite,r)) or r[0]<0 or r[1]<=r[0] for r in exclude_ranges):raise ValueError()
    except ValueError:parser.error('Exclusion must be a finite START:END range with 0 <= START < END')
    if args.compare:
        args.out.mkdir(parents=True,exist_ok=True)
        report=compare(*(json.loads(x.read_text()) for x in args.compare))
        (args.out/'video-comparison.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n')
        print(json.dumps(report,indent=2));return
    if args.apk:
        with tempfile.TemporaryDirectory(prefix='gh-reference-') as temp, zipfile.ZipFile(args.apk) as apk:
            member=apk.getinfo(APK_MEMBER)
            if member.file_size>100*1024*1024:raise ValueError('Embedded demo exceeds bounded extraction size')
            video=Path(temp)/'reference.mp4'
            with apk.open(member) as a,video.open('wb') as b:
                while chunk:=a.read(1024*1024):b.write(chunk)
            src={'kind':'user-supplied-apk-demo','apk_sha256':sha(args.apk),'member':APK_MEMBER,'video_sha256':sha(video)}
            report=analyze(video,args.out,args.fps,args.max_dimension,args.cut_threshold,src,exclude_ranges)
    else:report=analyze(args.video,args.out,args.fps,args.max_dimension,args.cut_threshold,exclude_ranges=exclude_ranges)
    print(json.dumps({k:report[k] for k in ('frame_count','accepted_frames','accepted_fraction','reasons','cut_candidate_times_s','summary')},indent=2))
if __name__=='__main__':main()
