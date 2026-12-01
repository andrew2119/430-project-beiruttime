import type { Metadata } from 'next';
import { getLocale } from '@/shell/locale';
import type { WatchAngle } from '@/features/watch3d/watch-viewer';
import { WatchModelView } from '@/internal/watch3d/view';

type Props = {searchParams:Promise<{angle?:string|string[];view?:string|string[]}>};
const one = (value?:string|string[]) => Array.isArray(value) ? value[0] : value;

export const metadata: Metadata = {title:{absolute:'Watch model · Beirut Time'},robots:{index:false,follow:false}};

/** The watch model's render stage; the view owns the composition and the picture run's notes. */
export default async function WatchModelStage({searchParams}:Props) {
  const query = await searchParams, emblem = one(query.view) === 'emblem';
  const asked = one(query.angle), angle: WatchAngle = !emblem && (asked === 'three-quarter' || asked === 'back') ? asked : 'front';
  return <WatchModelView locale={await getLocale()} angle={angle} emblem={emblem}/>;
}
