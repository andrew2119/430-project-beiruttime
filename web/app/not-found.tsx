import { headers } from 'next/headers';
import { messages } from '@/lib/i18n';
import { ButtonLink } from '@/shell/primitives';
import { State } from '@beirut-time/ui/foundation';
export default async function NotFound() { const locale = (await headers()).get('x-bt-locale') === 'ar' ? 'ar' : 'en'; const t = messages(locale); return <State headingLevel={1} title={t.notFound} body=""><ButtonLink chonk href={`/${locale}`}>{t.backHome}</ButtonLink></State>; }
