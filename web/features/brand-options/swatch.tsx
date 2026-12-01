/**
 * The reviewed colour swatch boundary: the one place Personalize paints a
 * brand's own colour. Only a value that passes the strict six-digit hex test
 * below reaches the style; anything else draws no swatch at all.
 */
export function Swatch({value}:{value:string}) {
  return /^#[0-9a-f]{6}$/i.test(value)?<span className="bo-swatch" style={{backgroundColor:value}} aria-hidden="true"/>:null;
}
