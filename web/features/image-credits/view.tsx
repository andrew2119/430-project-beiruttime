'use client';
import { Badge, Card, ImageFrame } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { copy } from '@/features/listing-editor/copy';
import manifest from '../../../demo/images-manifest.json';

/**
 * Who took each demonstration photograph and under which licence, with links to
 * the original file and the licence terms. Each entry can be linked to directly.
 */
export default function ImageCredits() {
  const locale=useLocale(),t=copy(locale);
  return <PageFrame><PageHeader title={t.credits} count={t.creditsIntro}/><PageBody>
    <ul className="discovery-similar-list">{manifest.assets.map(asset=><li key={asset.id} id={`credit-${asset.id}`}><Card className="discovery-similar-item">
      <ImageFrame className="discovery-credit-frame" src={asset.local_url} alt={locale==='ar'?asset.alt_ar:asset.alt_en} width={asset.local_dimensions[0]!} height={asset.local_dimensions[1]!} placeholder={<span>{asset.title}</span>}/>
      <Badge>{t.demo}</Badge>
      <h2 className="discovery-subtitle"><bdi>{asset.title}</bdi></h2>
      <p className="discovery-credit"><bdi>{asset.author}</bdi> · <bdi>{asset.license}</bdi></p>
      <p className="discovery-help">{t.changes}</p>
      <p className="discovery-header-links discovery-credit-links"><a className="discovery-text-link discovery-link-target" href={asset.source_url} target="_blank" rel="noreferrer">{t.source}</a><a className="discovery-text-link discovery-link-target" href={asset.license_url} target="_blank" rel="noreferrer">{t.license}</a></p>
    </Card></li>)}</ul>
  </PageBody></PageFrame>;
}
