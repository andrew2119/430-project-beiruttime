# A new page, from the shared foundation

Start an unlisted read-free page from the repository root:

```
pnpm --filter beirut-time-web new:page -- notes "Collector notes" "ملاحظات الجامع" "Your English content" "المحتوى العربي" "This page has no server data."
```

A thin bilingual entry supplies branded metadata, renders the shared PageFrame/PageHeader/PageBody composition, and declares its delivery row. The internal area's loading and error boundaries apply. Keep unfinished destinations unlisted and do not add sample answers to real marketplace flows.

For a server-backed page, use `definePageRead` or `definePagedRead` and mount the same key and request the route could later warm. Keep a previous answer only when the current access and selected keys are explicitly compatible. Page-local controls and filters may opt into foreground priority with `data-bt-glance="page"`; history can restore an inner scroll container with a stable `data-bt-scroll-key`. Do not cache private answers on disk or warm audited reads, private notification data or commands.

Every page starts with:

1. One shared frame/header, genuine loading/empty/error faces and an explicit title in both languages.
2. A delivery declaration starts off. Static and safe-first-read routes, once approved, may request the full destination payload; code-only must use a reviewed independent module, and open-only routes never warm. Prefetch dispatch does not establish readiness.
3. One access-partitioned memory cache, retained content while refreshing, a shaped placeholder only without an answer, and a quiet notice only during a real foreground retry.
4. One answer arrival per view/access; no refresh, filter, revisit or keyboard replay. No route/locale key around editable children.
5. A row in the shared page table with the exact source, content selector, read policy and a reason for no reads. Measurements start as **owed**. No new page can opt into frozen migration debt.
6. Named focused tests, zero-warning lint/types/source/page-contract checks, the shared worst-case data, and the production page-size comparison. Browser, device, emitted-chunk and press-time measurements remain owed until separately performed.

Draw new elements on the component board first. Reuse that approved composition directly; a second private recipe is not a starting template. Sprint 1 pages remain in `web/tests/page-migration.json` with exact bytes and their rebuild reason, not passing speed verdicts.
