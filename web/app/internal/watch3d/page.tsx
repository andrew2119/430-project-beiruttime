import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import { WatchViewer, type WatchAngle } from '@/features/watch3d/watch-viewer';

type Props = {searchParams:Promise<{angle?:string|string[];view?:string|string[]}>};
const one = (value?:string|string[]) => Array.isArray(value) ? value[0] : value;

export const metadata: Metadata = {title:{absolute:'Watch model · Beirut Time'},robots:{index:false,follow:false}};

/**
 * Unlisted render stage for the watch model. The picture run opens it at fixed angles and keeps the
 * frames as the viewer's still pictures (`?angle=front`, `?angle=three-quarter`, `?angle=back`) and as the logo
 * emblem (`?view=emblem`, strapless, front). Wait for `.bt-watch3d[data-ready="true"]`, then shoot that element, or read the
 * canvas with `toDataURL('image/png')` for a transparent frame (the stage keeps its drawing buffer).
 */
export default async function WatchModelStage({searchParams}:Props) {
  const query = await searchParams, emblem = one(query.view) === 'emblem';
  const asked = one(query.angle), angle: WatchAngle = !emblem && (asked === 'three-quarter' || asked === 'back') ? asked : 'front';
  return <div className="bt-watch3d-stage" data-view={emblem ? 'emblem' : 'still'}>
    <WatchViewer label={(await getLocale()) === 'ar' ? 'ساعة بيروت تايم' : 'Beirut Time watch'} angle={angle} interactive={false}
      parts={emblem ? {strap:{visible:false}} : undefined} />
  </div>;
}
