/**
 * Map-backed `Storage` double.
 *
 * One instance stands for one document's sessionStorage (or the origin's
 * localStorage), so a test can give two "tabs" separate storages without a
 * browser. `copy()` mimics what tab duplication does to sessionStorage.
 */
export const createMemoryStorage = (seed: Record<string, string> = {}) => {
  const items = new Map<string, string>(Object.entries(seed));

  const storage: Storage = {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key: string): string | null => items.get(key) ?? null,
    key: (index: number): string | null => Array.from(items.keys())[index] ?? null,
    removeItem: (key: string) => {
      items.delete(key);
    },
    setItem: (key: string, value: string) => {
      items.set(key, String(value));
    },
  };

  return {
    storage,
    snapshot: (): Record<string, string> => Object.fromEntries(items),
    copy: () => createMemoryStorage(Object.fromEntries(items)),
  };
};

export type MemoryStorage = ReturnType<typeof createMemoryStorage>;
