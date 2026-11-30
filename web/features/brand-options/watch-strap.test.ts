import { describe, expect, it } from 'vitest';
import { CASE_RADIUS, LUG, STRAP_W, strapPath } from '@/features/watch3d/watch-model';

// The Personalize watch once showed its strap floating away from the case; these pin where it meets the lugs.
describe('strap ends meet the lugs',()=>{
  const path=strapPath();
  const lugStart=LUG.y-LUG.length/2, lugEnd=LUG.y+LUG.length/2;
  it('starts inside the case flank, between the lugs',()=>{
    const [y,z]=path[0];
    expect(y).toBeLessThan(CASE_RADIUS);
    expect(y).toBeGreaterThan(lugStart);
    // On the lug's own tilted line, within its depth, so the strap end sits in the lug slot.
    const lugLine=LUG.z-Math.tan(LUG.tilt)*(y-LUG.y);
    expect(Math.abs(z-lugLine)).toBeLessThan(LUG.depth/2);
  });
  it('leaves the lugs along their tilt before it bends',()=>{
    // The first stretch, up to where the strap clears the lug tips (the curl under comes back later).
    const out=path.slice(0,path.findIndex(([y])=>y>lugEnd));
    expect(out.length).toBeGreaterThan(2);
    for(const [y,z] of out)expect(Math.abs(z-(LUG.z-Math.tan(LUG.tilt)*(y-LUG.y)))).toBeLessThan(LUG.depth/2);
  });
  it('fills the gap between the lugs without passing through them',()=>{
    const gap=2*(LUG.x-LUG.width/2);
    expect(STRAP_W).toBeLessThan(gap);
    expect(STRAP_W).toBeGreaterThan(gap*0.95);
  });
  it('runs as one smooth band with no gap or kink',()=>{
    let previous:number|null=null;
    for(let i=1;i<path.length;i+=1){
      const dy=path[i][0]-path[i-1][0], dz=path[i][1]-path[i-1][1];
      expect(Math.hypot(dy,dz)).toBeLessThan(0.1);
      const heading=Math.atan2(dz,dy);
      if(previous!==null)expect(Math.abs(heading-previous)).toBeLessThan(0.12);
      previous=heading;
    }
  });
});
