import type { Locale } from '@/lib/i18n';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { WatchViewer, type WatchAngle } from '@/features/watch3d/watch-viewer';

/**
 * Unlisted render stage for the watch model, in the shared page composition. The picture run opens
 * it at fixed angles and keeps the frames as the viewer's still pictures (`?angle=front`,
 * `?angle=three-quarter`, `?angle=back`) and as the logo emblem (`?view=emblem`, strapless, front).
 * Wait for `.bt-watch3d[data-ready="true"]`, then shoot that element, or read the canvas with
 * `toDataURL('image/png')` for a transparent frame (the stage keeps its drawing buffer).
 */
export function WatchModelView({locale,angle,emblem}:{locale:Locale;angle:WatchAngle;emblem:boolean}) {
  const ar = locale === 'ar';
  return <PageFrame>
    <PageHeader title={ar ? 'نموذج الساعة' : 'Watch model'}/>
    <PageBody>
      <div className="bt-watch3d-stage" data-view={emblem ? 'emblem' : 'still'}>
        <WatchViewer label={ar ? 'ساعة بيروت تايم' : 'Beirut Time watch'} angle={angle} interactive={false}
          parts={emblem ? {strap:{visible:false}} : undefined} />
      </div>
    </PageBody>
  </PageFrame>;
}
