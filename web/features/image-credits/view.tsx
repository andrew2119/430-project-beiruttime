import Image from 'next/image';
import { StatusBadge } from '@beirut-time/ui';
import { Card, Verbatim } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { copy } from '@/features/listing-editor/copy';
import manifest from '../../../demo/images-manifest.json';
import catalogue from '../../../demo/catalogue-images.json';

/** Every demo picture with its author, licence and source, the sample watches and the catalogue alike. */
export function ImageCreditsView({locale}:{locale:Locale}) {
  const t = copy(locale);
  return <PageFrame>
    <PageHeader title={t.credits} lead={t.creditsIntro}/>
    <PageBody>
      <div className="discovery-grid">{[...manifest.assets, ...catalogue.assets].map(asset=><Card as="article" kind="media" className="discovery-watch-card" key={asset.id}>
        <div className="discovery-credit-image"><Image src={'/demo/watches/'+asset.file} alt={locale==='ar'?asset.alt_ar:asset.alt_en} width={asset.local_dimensions[0]} height={asset.local_dimensions[1]} unoptimized sizes="(max-width:850px) 90vw, 400px"/></div>
        <div className="discovery-card-copy discovery-credit-copy">
          <div><StatusBadge>{t.demo}</StatusBadge></div>
          <h2><Verbatim>{asset.title}</Verbatim></h2>
          <p><Verbatim>{asset.author}</Verbatim> · <Verbatim>{asset.license}</Verbatim></p>
          <p>{t.changes}</p>
          <div className="discovery-header-links"><a className="discovery-text-link" href={asset.source_url} target="_blank" rel="noreferrer">{t.source} ↗</a><a className="discovery-text-link" href={asset.license_url} target="_blank" rel="noreferrer">{t.license} ↗</a></div>
        </div>
      </Card>)}</div>
    </PageBody>
  </PageFrame>;
}
