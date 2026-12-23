import { matchRequestUrl } from 'msw';

import { getHandlerKey } from '../../utils/common/keys';
import { toMswPath } from '../../utils/handler/pathParams';
import { mergeHandlersWithSwagger } from '../../utils/swagger/merge';

import type { EngineHandler, StandaloneHandler } from './types';

/** Match results are kept per request target (method, origin and path). */
const MATCH_CACHE_LIMIT = 5000;
const NEAREST_LIMIT = 3;

export interface HandlerEntry {
  index: number;
  handler: EngineHandler;
  /** `getHandlerKey` of the handler: the key scenarios and session configs use. */
  key: string;
  /** Lower-case handler method. `all` matches every request method. */
  method: string;
  /** The handler url as MSW matches it (literal colons escaped). */
  pattern: string;
}

export interface HandlerMatch {
  entry: HandlerEntry;
  params: Record<string, string>;
}

export interface HandlerMatcher {
  entries: readonly HandlerEntry[];
  /**
   * First handler (in `mocks` order, duplicates removed) whose method and url match the request, by
   * the same rule MSW applies when the answer is built: the whole url, host
   * included. A path-only handler url is matched on the request's own origin.
   */
  match(method: string, url: string): HandlerMatch | null;
  /** Looks an entry up by its exact key. */
  byKey(key: string): HandlerEntry | null;
  /** Looks an entry up by key, then name, then description (exact match). */
  byRef(ref: string): HandlerEntry | null;
  /** Up to three handler names whose key, name or description is closest to the text. */
  nearestByText(text: string): string[];
}

const toParams = (params: Record<string, unknown> | undefined): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(params ?? {})) {
    if (typeof value === 'string') result[name] = value;
    else if (Array.isArray(value)) result[name] = value.join('/');
    else result[name] = '';
  }
  return result;
};

const bigramsOf = (text: string): Map<string, number> => {
  const normalized = text.toLowerCase();
  const bigrams = new Map<string, number>();
  for (let i = 0; i < normalized.length - 1; i++) {
    const bigram = normalized.slice(i, i + 2);
    bigrams.set(bigram, (bigrams.get(bigram) ?? 0) + 1);
  }
  return bigrams;
};

/** Dice coefficient over character bigrams: 0 (nothing shared) to 1 (same text). */
const similarity = (a: string, b: string): number => {
  if (a.toLowerCase() === b.toLowerCase()) return 1;
  const left = bigramsOf(a);
  const right = bigramsOf(b);

  let leftSize = 0;
  let shared = 0;
  left.forEach((count, bigram) => {
    leftSize += count;
    shared += Math.min(count, right.get(bigram) ?? 0);
  });
  let rightSize = 0;
  right.forEach(count => {
    rightSize += count;
  });

  return leftSize + rightSize === 0 ? 0 : (2 * shared) / (leftSize + rightSize);
};

const topNames = (scored: { entry: HandlerEntry; score: number }[], minimum: number): string[] =>
  scored
    .filter(item => item.score > minimum)
    .sort((a, b) => b.score - a.score || a.entry.index - b.entry.index)
    .slice(0, NEAREST_LIMIT)
    .map(item => item.entry.handler.name);

/**
 * Handlers answer http(s) requests only. A `data:`, `blob:` or `file:` url has
 * the origin `"null"`, which a path-only handler url cannot be resolved against.
 */
export const isHttpUrl = (url: URL): boolean =>
  url.protocol === 'http:' || url.protocol === 'https:';

/**
 * `mocks` the way the engine registers them (ADR-0011): of two handlers with
 * the same method and url, another name for a path parameter included, the
 * later one stands in the earlier one's place. The panel, the worker and the
 * server render all answer with that list, so a session has to pick from it too.
 */
export const uniqueHandlers = <T extends Pick<StandaloneHandler, 'method' | 'url'>>(
  mocks: readonly T[],
): T[] =>
  mergeHandlersWithSwagger(
    [...mocks] as unknown as Parameters<typeof mergeHandlersWithSwagger>[0],
    [],
  ) as unknown as T[];

export const createHandlerMatcher = (mocks: readonly StandaloneHandler[]): HandlerMatcher => {
  const entries: HandlerEntry[] = uniqueHandlers(mocks).map((config, index) => {
    // Handler configs are only read, so the readonly input is safe in the engine's shape.
    const handler = config as EngineHandler;
    return {
      index,
      handler,
      key: getHandlerKey(handler),
      method: handler.method.toLowerCase(),
      pattern: toMswPath(handler.url),
    };
  });

  const byKeyMap = new Map<string, HandlerEntry>();
  for (const entry of entries) {
    if (!byKeyMap.has(entry.key)) byKeyMap.set(entry.key, entry);
  }
  const cache = new Map<string, number>();

  const matchEntry = (entry: HandlerEntry, url: URL): HandlerMatch | null => {
    try {
      const result = matchRequestUrl(url, entry.pattern, url.origin);
      return result.matches ? { entry, params: toParams(result.params) } : null;
    } catch {
      // A path parameter with a malformed escape (`%E0%A4%A`) cannot be decoded.
      // No handler answers such a url; the request is the backend's to refuse.
      return null;
    }
  };

  return {
    entries,

    match(method, rawUrl) {
      const url = new URL(rawUrl);
      if (!isHttpUrl(url)) return null;
      const requestMethod = method.toLowerCase();
      const cacheKey = `${requestMethod} ${url.origin}${url.pathname}`;

      const cachedIndex = cache.get(cacheKey);
      if (cachedIndex !== undefined) {
        return cachedIndex === -1 ? null : matchEntry(entries[cachedIndex], url);
      }

      if (cache.size >= MATCH_CACHE_LIMIT) cache.clear();

      for (const entry of entries) {
        if (entry.method !== 'all' && entry.method !== requestMethod) continue;
        const match = matchEntry(entry, url);
        if (match) {
          cache.set(cacheKey, entry.index);
          return match;
        }
      }

      cache.set(cacheKey, -1);
      return null;
    },

    byKey(key) {
      return byKeyMap.get(key) ?? null;
    },

    byRef(ref) {
      return (
        byKeyMap.get(ref) ??
        entries.find(entry => entry.handler.name === ref) ??
        entries.find(entry => entry.handler.description === ref) ??
        null
      );
    },

    nearestByText(text) {
      return topNames(
        entries.map(entry => ({
          entry,
          score: Math.max(
            similarity(text, entry.key),
            similarity(text, entry.handler.name),
            similarity(text, entry.handler.description ?? ''),
          ),
        })),
        0.2,
      );
    },
  };
};
