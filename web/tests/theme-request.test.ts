import { describe, expect, it, vi } from 'vitest';
import { createThemeRequest } from '../lib/theme-request';
import { beginThemeIntent } from '../lib/theme-intent';
describe('the theme crossfade starts on the very first change after a load', () => {
  it('the first animated change hands straight to the crossfade, with no loading step in between', () => {
    const changeTheme = vi.fn(), request = createThemeRequest({changeTheme}), apply = vi.fn();
    request.change('dark', apply, true);
    expect(changeTheme).toHaveBeenCalledExactlyOnceWith('dark', apply, true);
    expect(apply).not.toHaveBeenCalled();
    request.change('light', apply, true);
    expect(changeTheme.mock.calls.map(call => call[0])).toEqual(['dark', 'light']);
  });
  it('a change that does not animate commits at once without the crossfade', () => {
    const changeTheme = vi.fn(), request = createThemeRequest({changeTheme}), apply = vi.fn();
    request.change('dark', apply, false);
    expect(changeTheme).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledExactlyOnceWith('dark');
  });
  it('a change that does not animate supersedes a running crossfade before applying its target', () => {
    const cancel = vi.fn(), old = beginThemeIntent(cancel), apply = vi.fn(), request = createThemeRequest({changeTheme:vi.fn()});
    request.change('dark', apply, false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(old.isCurrent()).toBe(false);
    expect(apply).toHaveBeenCalledExactlyOnceWith('dark');
  });
});
