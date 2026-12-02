import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipboardList } from "lucide-react";
import { describe, expect, it } from "vitest";
import { Select } from '@beirut-time/ui';
import { Segmented } from '@beirut-time/ui/foundation';
import { ListingSkeleton } from './row-skeleton';

describe("Shared seller controls", () => {
  it.each(["Watch details", "تفاصيل الساعة"])('keeps the translated "%s" step tab in the one tab row', label => {
    const html = renderToStaticMarkup(createElement(Segmented, {
      semantics: "tabs", label, value: "facts", onValueChange: () => {},
      options: [{ value: "facts", label, icon: createElement(ClipboardList) }, { value: "review", label: "Review", icon: createElement(ClipboardList) }],
    }));
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab" aria-selected="true"');
    expect(html).toContain('role="tab" aria-selected="false"');
    expect(html).toContain('bt-segmented');
    expect(html).toContain(label);
  });
  it("reserves the source cover geometry while announcing loading once", () => {
    const html = renderToStaticMarkup(createElement(ListingSkeleton, {label:"Loading watches"}));
    expect(html).toContain('role="status" aria-label="Loading watches"');
    expect(html.match(/data-media="cover"/g)).toHaveLength(5);
    expect(html.match(/bt-row-skeleton-copy/g)).toHaveLength(5);
  });
  it("keeps the lazy Select trigger named, disabled and selected without mounting a menu", () => {
    const html = renderToStaticMarkup(createElement(Select, {
      value:"auction", options:[{value:"auction",label:"Ordinary auction"}],
      "aria-label":"Sale method", onValueChange:() => {}, disabled:true,
    }));
    expect(html).toContain('aria-label="Sale method"');
    expect(html).toContain('aria-haspopup="menu" aria-expanded="false"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('Ordinary auction');
    expect(html).not.toContain('role="menu"');
  });
});
