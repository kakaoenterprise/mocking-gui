import { isUuidV4 } from '../../utils/common/id';

import type { TabRef } from './types';

/** The largest revision a ref carries: 15 digits, exact as a number. */
export const MAX_TAB_REVISION = 999_999_999_999_999;

/** `<tab id>.<revision>`, the value of the `mogu_tab` cookie and the `x-mogu-tab` header. */
export const formatTabRef = ({ id, revision }: TabRef): string => `${id}.${revision}`;

/** Reads `<tab id>.<revision>`; anything else, a malformed id included, is `null`. */
export const parseTabRef = (value: string | null | undefined): TabRef | null => {
  if (!value) return null;
  const separator = value.lastIndexOf('.');
  if (separator === -1) return null;

  const id = value.slice(0, separator);
  const raw = value.slice(separator + 1);
  if (!isUuidV4(id) || !/^\d{1,15}$/.test(raw)) return null;
  return { id, revision: Number(raw) };
};
