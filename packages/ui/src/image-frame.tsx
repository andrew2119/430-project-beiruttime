'use client';
import type { ReactNode } from 'react';
import { ImageFrame as FoundationImageFrame } from './foundation/image-frame';

/** A catalog photo frame: with `width` and `height` it reserves the picture's
 * own geometry; without them it fills the box its parent already reserved.
 * Either way only decoded pixels replace the placeholder. */
export function ImageFrame({ src, alt, width, height, placeholder, fallback, className, priority = false, localPreview }: { src?: string | null; alt: string; width?: number; height?: number; placeholder: ReactNode; fallback?: ReactNode; className?: string; priority?: boolean; localPreview?: boolean }) {
  return width !== undefined && height !== undefined
    ? <FoundationImageFrame src={src} alt={alt} width={width} height={height} placeholder={placeholder} fallback={fallback} className={className} priority={priority} localPreview={localPreview} />
    : <FoundationImageFrame src={src} alt={alt} fill placeholder={placeholder} fallback={fallback} className={className} priority={priority} localPreview={localPreview} />;
}
