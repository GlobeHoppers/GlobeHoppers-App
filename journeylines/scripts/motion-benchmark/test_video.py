import json, math, subprocess, tempfile, unittest
from pathlib import Path
import numpy as np
from analyze_video import analyze, compare, fit_similarity, SCHEMA

class MotionTests(unittest.TestCase):
    def setUp(self):
        # Spread features across all quadrants, like stable background landmarks.
        self.w=self.h=360
        self.points=np.array([(x,y) for x in [50,120,240,310] for y in [50,120,240,310]],dtype=float)
    def vectors(self,tx,ty,scale=1.,rotate=0.):
        x,y=(self.points-[180,180]).T
        a=scale*math.cos(rotate)-1;b=scale*math.sin(rotate)
        dx=tx+a*x-b*y;dy=ty+b*x+a*y
        return np.column_stack([dx,dy,self.points,np.full(len(x),16),np.full(len(x),.25),np.ones(len(x))])
    def test_fit_translation_scale_rotation_and_outliers(self):
        v=self.vectors(5,-3,1.02,.025);v[:4,:2]=[50,-45]
        result=fit_similarity(v,360,360)
        self.assertTrue(result['accepted'],result)
        self.assertAlmostEqual(result['translate_x_widths'],5/360,places=6)
        self.assertAlmostEqual(result['translate_y_widths'],-3/360,places=6)
        self.assertAlmostEqual(result['scale_log2'],math.log2(1.02),places=6)
        self.assertAlmostEqual(result['rotation_deg'],math.degrees(.025),places=6)
    def test_reject_static_small_overlay(self):
        v=self.vectors(0,0);v[:,2:4]=v[:,2:4]*.1+150
        self.assertFalse(fit_similarity(v,360,360)['accepted'])
        self.assertFalse(fit_similarity(v[:4],360,360)['accepted'])
    def test_video_known_pan_cut_and_manual_exclusion(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            rng=np.random.default_rng(51)
            # High-contrast fixed texture with contrasting abrupt scene change.
            base=np.repeat(np.repeat(rng.integers(20,220,(60,90),dtype=np.uint8),6,axis=0),6,axis=1)
            other=np.repeat(np.repeat(rng.integers(125,255,(60,90),dtype=np.uint8),6,axis=0),6,axis=1)
            raw=root/'frames.raw'
            with raw.open('wb') as f:
                for i in range(60):
                    image=base if i<30 else other
                    j=i%30
                    f.write(image[:,j*2:j*2+360].tobytes())
            video=root/'synthetic.mp4'
            subprocess.run(['ffmpeg','-v','error','-f','rawvideo','-pixel_format','gray','-video_size','360x360','-framerate','30','-i',str(raw),'-c:v','libx264','-crf','12','-pix_fmt','yuv420p',str(video)],check=True)
            report=analyze(video,root/'result',30,360,5.,exclude_ranges=[(.25,.35)])
            self.assertEqual(report['frame_count'],60)
            self.assertGreater(report['accepted_fraction'],.50)
            self.assertTrue(any(abs(t-1)<.1 for t in report['cut_candidate_times_s']),report['cut_candidate_times_s'])
            self.assertGreater(report['reasons'].get('manual_edit_exclusion',0),0)
            # 2 px/frame / 360 px * 30 fps = 0.1667 screen widths/s.
            self.assertAlmostEqual(report['summary']['apparent_pan_widths_s']['p50'],1/6,delta=.055)
            self.assertTrue((root/'result/video-motion.csv').is_file())
            self.assertEqual(compare(report,report)['metrics']['apparent_pan_widths_s']['relative_change_pct'],0)
            altered=json.loads(json.dumps(report));altered['config']['fps']=24
            with self.assertRaises(ValueError):compare(report,altered)
    def test_no_matches_are_not_zero(self):
        self.assertFalse(fit_similarity(np.empty((0,7)),360,360)['accepted'])

if __name__=='__main__':unittest.main()
