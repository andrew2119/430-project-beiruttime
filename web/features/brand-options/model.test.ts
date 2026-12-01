import { describe, expect, it } from 'vitest';
import type { Configuration, SelectionWrite } from '@contracts/contracts-catalog/options';
import { engravingLines, matchesAcknowledgedSelection, priceChange } from './model';
const body: SelectionWrite = {brand_id:'brand',base_model:'base',caliber:'caliber',component:'dial',option_id:'option',option_revision:3,expected_revision:7,reference_ids:['a','b']};
const configuration = (): Configuration => ({
  id:'config',brand_id:'brand',base_model:'base',caliber:'caliber',revision:8,state:'saved_not_submitted',feasibility:'not_assessed',reference_ids:['a','b'],updated_at:'2026-11-04T06:00:00Z',
  selections:[{kind:'dial',component:'dial',option_id:'option',option_revision:3,reference_ids:['b','a'],current:true,
    definition:{component:'dial',label:{en:'Sample dial',ar:'ميناء نموذجي'},base_models:['base'],calibers:['caliber'],available:true,
      details:{dial:{en:'Sample',ar:'نموذج'},hands:{en:'Sample',ar:'نموذج'},markers:{en:'Sample',ar:'نموذج'},provenance:'original',source_reference:'sample'}}}],
});
describe('uncertain selection reconciliation', () => {
  it('accepts only a newer authoritative revision with the exact binding', () => {
    expect(matchesAcknowledgedSelection(configuration(),'dial',body)).toBe(true);
    expect(matchesAcknowledgedSelection({...configuration(),revision:7},'dial',body)).toBe(false);
    expect(matchesAcknowledgedSelection({...configuration(),revision:6},'dial',body)).toBe(false);
  });
  it.each(['brand_id','base_model','caliber'] as const)('does not conflate another %s', key => {
    expect(matchesAcknowledgedSelection({...configuration(),[key]:'other'},'dial',body)).toBe(false);
  });
  it('does not conflate another component, option revision, reference attachment or kind', () => {
    for(const mismatch of [{component:'case' as const},{option_id:'other'},{option_revision:4},{reference_ids:['a']}]) {
      expect(matchesAcknowledgedSelection(configuration(),'dial',{...body,...mismatch})).toBe(false);
    }
    expect(matchesAcknowledgedSelection(configuration(),'material',body)).toBe(false);
  });
});

describe('engraving text', () => {
  it('keeps the lines as they will be engraved', () => {
    expect(engravingLines('\n  For Rania \r\n1998  \n\n', 3, 24)).toBe('For Rania\n1998');
    expect(engravingLines('لرانيا', 3, 24)).toBe('لرانيا');
  });
  it('refuses text that cannot be engraved as typed', () => {
    expect(engravingLines('   \n ', 3, 24)).toBeNull();
    expect(engravingLines('a\n\nb', 3, 24)).toBeNull();
    expect(engravingLines('a\nb\nc\nd', 3, 24)).toBeNull();
    expect(engravingLines('x'.repeat(25), 3, 24)).toBeNull();
    expect(engravingLines('a‮b', 3, 24)).toBeNull();
    expect(engravingLines('a\u2066b\u2069', 3, 24)).toBeNull();
    expect(engravingLines('a\u200fb', 3, 24)).toBeNull();
  });
  it('counts a character outside the basic plane once', () => {
    expect(engravingLines('\u{1F570}'.repeat(24), 3, 24)).not.toBeNull();
  });
  it('prices a dial design by its own listed change, and waits for the quote when it lists none', () => {
    const design = {dial:{en:'Sector',ar:'قطاعي'},hands:{en:'Leaf',ar:'ورقية'},markers:{en:'Baton',ar:'خطية'},provenance:'original' as const,source_reference:'arz-dial-sector'};
    expect(priceChange('dial', {...design,price_change_usd_minor:15000})).toBe(15000);
    expect(priceChange('dial', design)).toBeNull();
  });
  it('has no price change of its own unless the brand lists one', () => {
    expect(priceChange('engraving', {position:'case_back',max_lines:3,max_line_length:24})).toBeNull();
    expect(priceChange('engraving', {position:'case_back',max_lines:3,max_line_length:24,price_change_usd_minor:null})).toBeNull();
    expect(priceChange('engraving', {position:'case_back',max_lines:3,max_line_length:24,price_change_usd_minor:15000})).toBe(15000);
  });
  it('treats a changed engraving as a different selection', () => {
    const body = {brand_id:'b',base_model:'m',caliber:'c',component:'case',option_id:'o',option_revision:1,expected_revision:0,reference_ids:[],engraving_text:'A'} as SelectionWrite;
    const saved = {kind:'engraving',component:'case',option_id:'o',option_revision:1,reference_ids:[],engraving_text:'B'};
    const config = {revision:1,brand_id:'b',base_model:'m',caliber:'c',selections:[saved]} as unknown as Configuration;
    expect(matchesAcknowledgedSelection(config, 'engraving', body)).toBe(false);
    expect(matchesAcknowledgedSelection(config, 'engraving', {...body, engraving_text:'B'})).toBe(true);
  });
});
