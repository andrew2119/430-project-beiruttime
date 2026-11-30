'use client';
import { WatchViewer } from '@/features/watch3d/watch-viewer';
import type { PreviewAppearance } from './preview';

/** The watch the buyer is configuring; the shared viewer supplies the still picture and the turnable model. */
// The engraving sits on the case back; the watch turns to it while the buyer works on it.
export default function WatchStage({label,turnLabel,turnHint,appearance,engraving='',back=false}:{label:string;turnLabel:string;turnHint:string;appearance:PreviewAppearance;engraving?:string;back?:boolean}) {
  return <WatchViewer className="bo-watch" label={label} turnLabel={turnLabel} turnHint={turnHint} parts={appearance} engraving={engraving} angle={back&&engraving?'back':'three-quarter'}/>;
}
