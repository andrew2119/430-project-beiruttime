'use client';
import type { RefObject } from 'react';
import { Toaster } from '@beirut-time/ui/foundation';
/** The one notice outlet for a page outside the app frame. */
export function AppToaster({label,dismissLabel,contentRef}: {label:string; dismissLabel:string; contentRef:RefObject<HTMLElement|null>}) {return <Toaster label={label} dismissLabel={dismissLabel} contentRef={contentRef}/>;}
