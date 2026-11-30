import { describe, expect, it } from 'vitest';
import { spokenLabel } from '@/features/watch3d/watch-viewer';
import en from './en.json';
import ar from './ar.json';

// On live the Arabic watch label read 'معاينة الساعة بالأجزاء التي اخترتها, استخدم مفاتيح الأسهم لتدويرها' with a Latin comma.
describe('the spoken watch label',()=>{
  it('joins the Arabic halves with the Arabic comma',()=>{
    expect(spokenLabel(ar.watchFace,ar.turnHint,'ar')).toBe(`${ar.watchFace}، ${ar.turnHint}`);
    expect(spokenLabel(ar.watchFace,ar.turnHint,'ar')).not.toContain(',');
  });
  it('joins the English halves with a comma',()=>{
    expect(spokenLabel(en.watchFace,en.turnHint,'en')).toBe(`${en.watchFace}, ${en.turnHint}`);
  });
  it('says only the label when there is no hint',()=>{
    expect(spokenLabel(ar.watchFace,undefined,'ar')).toBe(ar.watchFace);
  });
});
