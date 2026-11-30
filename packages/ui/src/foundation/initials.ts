let segmenter: Intl.Segmenter | undefined;

/** Whole graphemes, first and last letter-starting words, independent of locale. */
export function initialsOf(name:string): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const lettered = words.filter(word => /^\p{L}/u.test(word));
  const chosen = lettered.length ? [lettered[0], ...(lettered.length > 1 ? [lettered[lettered.length - 1]] : [])] : words.slice(0, 1);
  const current = segmenter ??= new Intl.Segmenter();
  return chosen.map(word => [...current.segment(word.toUpperCase())][0]?.segment ?? '').filter(Boolean);
}

/** A raster picture the page read into its own memory, never a page address or a drawing. */
const MEMORY_PICTURE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

/** Site paths and secure addresses only; a picture held in page memory only when the caller says it read the bytes itself. */
export function usableImageSource(src:string | null | undefined, {inMemory = false}:{inMemory?:boolean} = {}): string | undefined {
  if (!src) return undefined;
  if (src.startsWith('data:')) return inMemory && MEMORY_PICTURE.test(src) ? src : undefined;
  if (src.startsWith('/') && !src.startsWith('//')) return src;
  try {const url = new URL(src); return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ? url.href : undefined;} catch {return undefined;}
}
