import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Segmented } from '@beirut-time/ui/foundation';

const icon = <svg viewBox="0 0 24 24" />;
const items = (html: string) => html.match(/<(?:a|button|span)\b[^>]*class="bt-segment-item"[^>]*>/g) ?? [];

describe('the one toggle and tab row', () => {
  it('is navigation made of links when its options have pages, marking only the current page', () => {
    const html = renderToStaticMarkup(<Segmented label="Sections" value="inbox" options={[
      { value: 'fees', label: 'Fee previews', href: '/en/prices', icon },
      { value: 'inbox', label: 'Private inbox', href: '/en/inbox', icon },
      { value: 'later', label: 'Later', href: '/en/later', disabled: true },
    ]} />);
    expect(html).toMatch(/^<nav[^>]*aria-label="Sections"/);
    expect(html).not.toMatch(/role="(?:tab|tablist|radio|radiogroup)"/);
    const [fees, inbox, later] = items(html);
    expect(fees).toMatch(/^<a[^>]*href="\/en\/prices"/);
    expect(fees).not.toContain('aria-current');
    expect(inbox).toContain('aria-current="page"');
    expect(inbox).toContain('href="/en/inbox"');
    expect(later).toMatch(/^<span[^>]*role="link"/);
    expect(later).toContain('aria-disabled="true"');
    expect(later).not.toContain('href=');
  });
  it('is a radio group for a choice and a tab list for tabs, with one stop in the tab order', () => {
    const options = [{ value: 'all', label: 'All guidance' }, { value: 'fees', label: 'Fees and returns' }];
    const choice = renderToStaticMarkup(<Segmented label="Reading section" value="fees" options={options} />);
    expect(choice).toMatch(/^<div[^>]*role="radiogroup"[^>]*aria-label="Reading section"/);
    expect(items(choice).map(item => [item.includes('role="radio"'), item.includes('aria-checked="true"'), item.includes('tabindex="0"')])).toEqual([[true, false, false], [true, true, true]]);
    const tabs = renderToStaticMarkup(<Segmented label="Reading section" semantics="tabs" value="all" options={options} />);
    expect(tabs).toContain('role="tablist"');
    expect(items(tabs).map(item => [item.includes('role="tab"'), item.includes('aria-selected="true"'), item.includes('aria-checked')])).toEqual([[true, true, false], [true, false, false]]);
    const panelled = renderToStaticMarkup(<Segmented label="Reading section" semantics="tabs" value="all" options={[{ value: 'all', label: 'All guidance', id: 'tab-all', controls: 'panel-all' }]} />);
    expect(items(panelled)[0]).toContain('id="tab-all"');
    expect(items(panelled)[0]).toContain('aria-controls="panel-all"');
  });
  it('keeps a way in by keyboard when no option is current, and none into a disabled row', () => {
    const options = [{ value: 'a', label: 'A', disabled: true }, { value: 'b', label: 'B' }];
    const open = renderToStaticMarkup(<Segmented label="Pick" value={null} options={options} />);
    expect(items(open).map(item => item.includes('tabindex="0"'))).toEqual([false, true]);
    const shut = renderToStaticMarkup(<Segmented label="Pick" value="b" disabled options={options} />);
    expect(items(shut).every(item => item.includes('disabled=""') && item.includes('tabindex="-1"'))).toBe(true);
  });
  it('draws the icon as decoration and writes counts in the page language', () => {
    const html = renderToStaticMarkup(<Segmented label="الأقسام" locale="ar" value="a" options={[{ value: 'a', label: 'الرسوم', icon, count: 12 }, { value: 'b', label: 'الوارد', icon, count: null }]} />);
    expect(html.match(/class="bt-segment-icon" aria-hidden="true"/g)).toHaveLength(2);
    expect(html.match(/class="bt-segment-count bt-number"/g)).toHaveLength(1);
    expect(html).toContain('>١٢</bdi>');
  });
});
