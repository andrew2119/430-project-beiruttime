import { beginThemeIntent } from './theme-intent';
import { changeTheme } from './theme-transition';
import type { Theme } from './theme';
type Runtime = Pick<typeof import('./theme-transition'), 'changeTheme'>;
/** The crossfade code is part of the page, so the first change after a load
 * starts its snapshot inside the click, exactly as every later one does. A
 * change that does not animate commits at once and supersedes any crossfade. */
export function createThemeRequest(runtime:Runtime) {
  const change = (next:Theme,apply:(value:Theme)=>void,animate:boolean)=>{
    if (animate) {runtime.changeTheme(next,apply,true);return;}
    const intent = beginThemeIntent();apply(next);intent.release();
  };
  return {change};
}
export const requestTheme = createThemeRequest({changeTheme}).change;
