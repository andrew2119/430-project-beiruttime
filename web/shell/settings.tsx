'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Languages, Moon, ShieldCheck, Sun, SunMoon, UserRound } from 'lucide-react';
import { Avatar, ButtonLink, Card, MiddleTruncate, Segmented, Skeleton, State } from '@beirut-time/ui/foundation';
import { useSession, useSessionState } from '@/features/identity/session';
import { useTheme } from './theme-provider';
import { useLocale, useLocaleChange } from './locale-context';
import { PageFrame, PageHeader, PageBody } from '@/shell/foundation/page';
import { usePageTitle } from './foundation/page-title';
import { backToLanding, GUEST_LANDING, landingHref, useLanding } from './foundation/landing';
import { AnswerArrival } from '@/lib/page-speed/arrival';

const noChange = () => () => {};

export function SettingsPage() {
  // A choice drawn by the server cannot answer a tap until the page is running, so it waits for that.
  const running = useSyncExternalStore(noChange, () => true, () => false);
  const locale = useLocale(), ar = locale === 'ar', changeLocale = useLocaleChange();
  const session = useSession(), sessionState = useSessionState(), landing = useLanding();
  const { theme, cycleTheme } = useTheme();
  usePageTitle(ar ? 'الإعدادات' : 'Settings', locale);
  const [section, setSection] = useState('profile');
  useEffect(() => {
    const tray = document.getElementById('main-content');
    if (!tray) return;
    const spy = () => {
      const top = tray.getBoundingClientRect().top, pinned = parseFloat(getComputedStyle(tray).scrollPaddingTop) || 0;
      const active = ['profile','security','language','appearance'].filter(id => {
        const node = document.getElementById(`settings-${id}`);
        if (!node) return false;
        // A section jumped to lands under the pinned header, which in a short window is below the usual line.
        const landing = pinned + (parseFloat(getComputedStyle(node).scrollMarginTop) || 0) + 1;
        return node.getBoundingClientRect().top <= top + Math.max(tray.clientHeight * .3, landing);
      }).pop();
      if (active) setSection(active);
    };
    tray.addEventListener('scroll', spy, {passive:true});
    return () => tray.removeEventListener('scroll', spy);
  }, []);
  const profile = ar ? 'الملف الشخصي' : 'Profile';
  const language = ar ? 'اللغة' : 'Language';
  const appearance = ar ? 'المظهر' : 'Appearance';
  const security = ar ? 'الأمان' : 'Security';
  const sections = [{id:'profile',label:profile,icon:<UserRound/>},{id:'security',label:security,icon:<ShieldCheck/>},{id:'language',label:language,icon:<Languages/>},{id:'appearance',label:appearance,icon:<SunMoon/>}];
  const textLink = 'font-semibold text-primary-ink underline underline-offset-4';
  const accountLinks = session ? [{href:`/${locale}/account`,label:ar ? 'إدارة الحساب' : 'Manage account',variant:'outline' as const}]
    : [{href:`/${locale}/account`,label:ar ? 'تسجيل الدخول' : 'Sign in',variant:'default' as const},{href:`/${locale}/account?mode=register`,label:ar ? 'إنشاء حساب' : 'Create account',variant:'outline' as const}];
  const linkButton = (link: {href:string; label:string; variant:'default'|'outline'}) => <ButtonLink raised key={link.href} prefetch variant={link.variant} href={link.href}>{link.label}</ButtonLink>;
  const accountActions = accountLinks.map(linkButton);
  const sectionLinks = () => sections.map(item => <ButtonLink key={item.id} variant="ghost" href={`#settings-${item.id}`} aria-current={section === item.id ? 'location' : undefined}
    onClick={event => {if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;event.preventDefault();setSection(item.id);document.getElementById(`settings-${item.id}`)?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});}}>{item.label}</ButtonLink>);
  const sectionLabel = ar ? 'أقسام الإعدادات' : 'Settings sections';
  return <div className="bt-settings-page"><PageFrame>
    <PageHeader title={ar ? 'الإعدادات' : 'Settings'} count={ar ? 'الملف الشخصي والأمان واللغة ومظهر بيروت تايم.' : 'Your profile, security, language and Beirut Time’s appearance.'}
      tabs={<div className="bt-settings-tabs"><Segmented label={sectionLabel} value={section} locale={locale} options={sections.map(({id,label,icon}) => ({value:id,label,icon}))} onValueChange={id => {
        setSection(id);
        document.getElementById(`settings-${id}`)?.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
      }}/></div>}
      actions={<ButtonLink raised prefetch variant="outline" disabled={!landing} href={landingHref(locale, landing ?? GUEST_LANDING)}>{landing ? backToLanding(locale, landing) : ar ? 'العودة' : 'Back'}</ButtonLink>}/>
    <PageBody><AnswerArrival view="settings"><div className="bt-settings-layout">
      <aside className="bt-settings-index"><Card><nav aria-label={sectionLabel}>{sectionLinks()}</nav></Card></aside>
      <div className="bt-page-example-stack">
      <section id="settings-profile"><Card><h2 className="bt-heading">{profile}</h2>
        {sessionState === 'restoring' ? <Skeleton size="title"/> : session ? <><Avatar name={session.account.display_name} label={profile}/><p className="bt-text">{session.account.display_name}</p><p className="bt-text"><MiddleTruncate text={session.account.email} kind="email"/></p>{accountActions}</> :
          <State kind={sessionState === 'unavailable' ? 'error' : 'empty'} headingLevel={3}
            title={sessionState === 'unavailable' ? (ar ? 'تعذر استعادة جلستك.' : 'Your session could not be restored.') : (ar ? 'أنت تتصفح كزائر.' : 'You are browsing as a guest.')}
            body={sessionState === 'unavailable' ? (ar ? 'سجّل الدخول مجدداً أو حاول لاحقاً.' : 'Sign in again or try later.') : (ar ? 'سجّل الدخول أو أنشئ حساباً لحجز الساعات وتقديم العروض.' : 'Sign in or create an account to reserve watches and make offers.')}>{accountActions}</State>}
      </Card></section>
      <section id="settings-security"><Card className="grid gap-3"><h2 className="bt-heading">{security}</h2>
        <p className="bt-text"><Link className={textLink} href={`/${locale}/account/security`}>{ar ? 'تسجيل الدخول بخطوتين' : 'Two-factor sign-in'}</Link></p>
        <p className="bt-text">{linkButton({href:`/${locale}/account#change-password`,label:ar ? 'تغيير كلمة المرور' : 'Change password',variant:'outline'})}</p>
        <p className="bt-text"><Link className={textLink} href={`/${locale}/account/data`}>{ar ? 'بياناتك: التنزيل أو الحذف' : 'Your data: download or delete'}</Link></p>
      </Card></section>
      <section id="settings-language"><Card className="grid gap-3"><h2 className="bt-heading">{language}</h2>
        <Segmented disabled={!running} label={language} value={locale} locale={locale} onValueChange={next => {if (next === 'en' || next === 'ar') changeLocale(next);}}
          options={[{value:'en',label:<span lang="en">English</span>,icon:<span lang="en">A</span>},{value:'ar',label:<span lang="ar">العربية</span>,icon:<span lang="ar">ع</span>}]}/>
        <p className="bt-text">{ar ? 'تتغير اللغة هنا مع الاحتفاظ بمدخلاتك واختياراتك دون إرسالها.' : 'Language changes here while keeping your inputs and selections without submitting them.'}</p>
      </Card></section>
      <section id="settings-appearance"><Card className="grid gap-3"><h2 className="bt-heading">{appearance}</h2>
        <Segmented disabled={!running} className="bt-settings-themes" label={appearance} value={theme} locale={locale} onValueChange={next => {if (next !== theme) cycleTheme();}}
          options={(['light','dark'] as const).map(mode => ({value:mode,icon:<span className="bt-settings-shot" data-theme={mode} aria-hidden="true"><span className="bt-settings-shot-rail"><i data-on/><i/><i/></span><span className="bt-settings-shot-tray"><span className="bt-settings-shot-sheet"><b/><i/><i data-short/></span><span className="bt-settings-shot-bar"><em/><i/></span></span></span>,label:<span className="bt-settings-theme-label">{mode === 'light' ? <Sun aria-hidden="true"/> : <Moon aria-hidden="true"/>}{mode === 'light' ? (ar ? 'فاتح' : 'Light') : (ar ? 'داكن' : 'Dark')}</span>}))}/>
        <p className="bt-text">{ar ? 'تُحفظ تفضيلات المظهر واللغة في هذا المتصفح.' : 'Appearance and language are kept in this browser.'}</p>
      </Card></section>
    </div></div></AnswerArrival></PageBody>
  </PageFrame></div>;
}
