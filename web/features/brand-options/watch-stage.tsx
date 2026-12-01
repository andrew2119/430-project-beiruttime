'use client';
import { WatchViewer } from '@/features/watch3d/watch-viewer';
import type { PreviewAppearance } from './preview';

/** The watch the buyer is configuring; the shared viewer supplies the still picture and the turnable model. */
export default function WatchStage({label,turnLabel,turnHint,appearance}:{label:string;turnLabel:string;turnHint:string;appearance:PreviewAppearance}) {
  return <WatchViewer className="bo-watch" label={label} turnLabel={turnLabel} turnHint={turnHint} parts={appearance}/>;
}
