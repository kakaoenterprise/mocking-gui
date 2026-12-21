export type FindKeyAction = 'open' | 'next' | 'previous';

export type FindKeyEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing'
>;

/** True on macOS and iOS, where the find shortcuts use Cmd instead of Ctrl. */
export const isMacPlatform = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const { userAgentData } = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad/i.test(platform);
};

/**
 * Matches a letter by physical key (`code`) or by produced character (`key`).
 * `code` covers IMEs such as Korean, where Cmd+F reports `key` as `ㄹ`.
 * `key` covers layouts where the letter sits on another physical key.
 */
const isLetter = (event: FindKeyEvent, letter: string): boolean =>
  event.code === `Key${letter.toUpperCase()}` || event.key.toLowerCase() === letter;

/**
 * Maps a keydown to a browser-style find action.
 * macOS: Cmd+F, Cmd+G, Shift+Cmd+G. Windows and Linux: Ctrl+F, Ctrl+G, Shift+Ctrl+G.
 * F3 and Shift+F3 work everywhere. Ctrl+F is left alone on macOS, where text inputs
 * use it to move the caret forward.
 */
export const getFindKeyAction = (event: FindKeyEvent, isMac: boolean): FindKeyAction | null => {
  if (event.isComposing || event.altKey) return null;

  if (event.key === 'F3' && !event.metaKey && !event.ctrlKey) {
    return event.shiftKey ? 'previous' : 'next';
  }

  const hasPrimaryModifier = isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
  if (!hasPrimaryModifier) return null;

  if (isLetter(event, 'f')) return event.shiftKey ? null : 'open';
  if (isLetter(event, 'g')) return event.shiftKey ? 'previous' : 'next';
  return null;
};
