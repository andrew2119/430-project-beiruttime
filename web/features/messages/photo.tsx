'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, RowSkeleton } from '@beirut-time/ui/foundation';
import type { Photo } from '@contracts/contracts-comms/messages';
import { ApiError, requestBlob } from '@/lib/api/client';
import { refreshSession, useSession } from '@/features/identity/session';
import { useLocale } from '@/shell/locale-context';
import { threadPath } from './reads';
import { copy } from './copy';

const LONGEST_EDGE = 1600;

/** A phone photo is reduced before it leaves the device, so it arrives well inside the request deadline. */
export async function preparePhoto(file:Blob):Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas_unavailable');
  context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('encode_failed')), 'image/jpeg', 0.85));
}

/** A member-only photo: read with the session credential and drawn here, never given a shareable address. */
export function ProtectedPhoto({thread,photo}:{thread:string;photo:Photo}) {
  const t = copy[useLocale()], session = useSession(), canvas = useRef<HTMLCanvasElement>(null);
  const [state,setState] = useState<'loading'|'ready'|'failed'>('loading'), [attempt,setAttempt] = useState(0);
  const token = session?.access_token, fingerprint = session?.access_fingerprint;
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const read = (bearer:string) => requestBlob(`${threadPath(thread)}/photos/${encodeURIComponent(photo.id)}`, {signal:controller.signal, headers:{Authorization:`Bearer ${bearer}`}});
    void (async () => {
      let blob:Blob;
      try { blob = await read(token); }
      catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        const current = await refreshSession();
        if (!current || current.access_fingerprint !== fingerprint) throw error;
        blob = await read(current.access_token);
      }
      const bitmap = await createImageBitmap(blob);
      const surface = canvas.current;
      if (controller.signal.aborted || !surface) return;
      surface.width = bitmap.width; surface.height = bitmap.height;
      surface.getContext('2d')?.drawImage(bitmap, 0, 0); bitmap.close();
      setState('ready');
    })().catch(() => { if (!controller.signal.aborted) setState('failed'); });
    return () => controller.abort();
  }, [thread, photo.id, token, fingerprint, attempt]);
  return <figure className="messages-photo">
    {state === 'loading' && <div aria-busy="true" aria-label={t.photoLoading}><RowSkeleton/></div>}
    {state === 'failed' && <><p role="status" className="bt-text">{t.photoFailed}</p><Button raised size="sm" onClick={() => { setState('loading'); setAttempt(value => value + 1); }}>{t.retry}</Button></>}
    <canvas ref={canvas} role="img" aria-label={t.photo} width={photo.width} height={photo.height} hidden={state !== 'ready'}/>
  </figure>;
}
