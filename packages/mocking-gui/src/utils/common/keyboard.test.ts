import { describe, expect, it } from 'vitest';

import { type FindKeyEvent, getFindKeyAction } from './keyboard';

const key = (overrides: Partial<FindKeyEvent>): FindKeyEvent => ({
  key: '',
  code: '',
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  isComposing: false,
  ...overrides,
});

const cmdF = key({ key: 'f', code: 'KeyF', metaKey: true });
const ctrlF = key({ key: 'f', code: 'KeyF', ctrlKey: true });

describe('getFindKeyAction', () => {
  describe('open', () => {
    it('opens on Cmd+F on macOS', () => {
      expect(getFindKeyAction(cmdF, true)).toBe('open');
    });

    it('opens on Ctrl+F on Windows and Linux', () => {
      expect(getFindKeyAction(ctrlF, false)).toBe('open');
    });

    it('ignores Ctrl+F on macOS, where it moves the caret forward', () => {
      expect(getFindKeyAction(ctrlF, true)).toBeNull();
    });

    it('ignores Meta+F on Windows and Linux', () => {
      expect(getFindKeyAction(cmdF, false)).toBeNull();
    });

    it('opens when the Korean IME reports the key as ㄹ', () => {
      expect(getFindKeyAction({ ...cmdF, key: 'ㄹ' }, true)).toBe('open');
    });

    it('opens on layouts where F is not on the KeyF position', () => {
      expect(getFindKeyAction({ ...ctrlF, code: 'KeyU' }, false)).toBe('open');
    });

    it('opens when Caps Lock makes the key uppercase', () => {
      expect(getFindKeyAction({ ...cmdF, key: 'F' }, true)).toBe('open');
    });

    it('ignores the shortcut with Shift or Alt held', () => {
      expect(getFindKeyAction({ ...cmdF, shiftKey: true }, true)).toBeNull();
      expect(getFindKeyAction({ ...ctrlF, altKey: true }, false)).toBeNull();
    });

    it('ignores the shortcut while an IME composition is in progress', () => {
      expect(getFindKeyAction({ ...cmdF, isComposing: true }, true)).toBeNull();
    });

    it('ignores F without a modifier', () => {
      expect(getFindKeyAction(key({ key: 'f', code: 'KeyF' }), true)).toBeNull();
    });
  });

  describe('next and previous', () => {
    it('maps Cmd+G and Shift+Cmd+G on macOS', () => {
      const cmdG = key({ key: 'g', code: 'KeyG', metaKey: true });
      expect(getFindKeyAction(cmdG, true)).toBe('next');
      expect(getFindKeyAction({ ...cmdG, key: 'G', shiftKey: true }, true)).toBe('previous');
    });

    it('maps Ctrl+G and Shift+Ctrl+G on Windows and Linux', () => {
      const ctrlG = key({ key: 'g', code: 'KeyG', ctrlKey: true });
      expect(getFindKeyAction(ctrlG, false)).toBe('next');
      expect(getFindKeyAction({ ...ctrlG, key: 'G', shiftKey: true }, false)).toBe('previous');
    });

    it('maps F3 and Shift+F3 on every platform', () => {
      const f3 = key({ key: 'F3', code: 'F3' });
      expect(getFindKeyAction(f3, false)).toBe('next');
      expect(getFindKeyAction({ ...f3, shiftKey: true }, true)).toBe('previous');
    });

    it('ignores Alt+G', () => {
      expect(
        getFindKeyAction(key({ key: 'g', code: 'KeyG', ctrlKey: true, altKey: true }), false),
      ).toBeNull();
    });
  });

  it('returns null for unrelated keys', () => {
    expect(getFindKeyAction(key({ key: 'a', code: 'KeyA', metaKey: true }), true)).toBeNull();
    expect(getFindKeyAction(key({ key: 'Enter', code: 'Enter' }), true)).toBeNull();
  });
});
