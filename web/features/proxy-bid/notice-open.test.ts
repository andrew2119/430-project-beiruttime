import {describe,it,expect} from 'vitest';
import {createTurns,noticePlace} from './notice-open';
describe('where a notice opens',()=>{
  it('opens the record its service names, in the reader language',()=>{
    expect(noticePlace('/prices?quote_id=q1','en')).toBe('/en/prices?quote_id=q1');
    expect(noticePlace('/watches/w1','ar')).toBe('/ar/watches/w1');
    expect(noticePlace('/buying?reservation_id=r1','en')).toBe('/en/buying?reservation_id=r1');
    expect(noticePlace('/seller/verification','en')).toBe('/en/seller/verification');
    expect(noticePlace('/operations/verification','en')).toBe('/en/operations/verification');
  });
  it('opens Inbox for a case notice that names only My buying, so the press is never a dead one',()=>{
    expect(noticePlace('/buyer','en')).toBe('/en/inbox');
  });
  it('opens Inbox for any address outside the allowed places',()=>{
    for(const url of ['','/account','/watchesx','//elsewhere.test/watches','https://elsewhere.test/watches']) expect(noticePlace(url,'ar')).toBe('/ar/inbox');
  });
});
describe('a late notice answer',()=>{
  it('moves the person only for the latest press',()=>{
    const turns=createTurns(),first=turns.take(),second=turns.take();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
  it('moves nobody once the card has gone',()=>{
    const turns=createTurns(),pressed=turns.take();
    turns.drop();
    expect(pressed()).toBe(false);
  });
});
