// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionIdentity } from './session';
import { createMemoryStorage } from '../../test/memoryStorage';
import { createId } from '../common/id';

import type { OpenSessionChannel, SessionChannel, SessionIdentity } from './session';
import type { MemoryStorage } from '../../test/memoryStorage';

/**
 * Per-tab session ID tests (ADR-0015)
 * Validates: an ID is issued once per tab and survives reloads, a copied ID is
 * re-issued only by the document that booted later, and missing channels or
 * storage never throw (spec F4, AC12–AC15, AC17, AC18)
 */

const KEY = 'MOCKING_GUI_SESSION_ID';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type SentMessage = Parameters<SessionChannel['post']>[0];
type Member = { deliver: (data: unknown) => void };

/**
 * In-memory stand-in for one origin's `BroadcastChannel`. Delivery waits for
 * `flush()` and reaches every channel open at that moment except the sender's,
 * which is how two documents booting at the same time see each other's probe.
 */
const createBus = () => {
  const members = new Set<Member>();
  const queue: { sender: Member | null; data: unknown }[] = [];
  const sent: SentMessage[] = [];

  const openChannel: OpenSessionChannel = onMessage => {
    const member: Member = { deliver: onMessage };
    members.add(member);
    return {
      post: message => {
        sent.push(message);
        queue.push({ sender: member, data: structuredClone(message) });
      },
      close: () => {
        members.delete(member);
      },
    };
  };

  const flush = () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { sender, data } = next;
      Array.from(members)
        .filter(member => member !== sender)
        .forEach(member => member.deliver(data));
    }
  };

  return {
    openChannel,
    flush,
    sent,
    openChannels: () => members.size,
    /** Delivers a raw payload, as another script on the channel could. */
    inject: (data: unknown) => {
      queue.push({ sender: null, data });
      flush();
    },
  };
};

type Bus = ReturnType<typeof createBus>;

/** Boots one document whose sessionStorage is `storage`. */
const boot = (bus: Bus, storage: MemoryStorage): SessionIdentity => {
  const identity = createSessionIdentity({
    storage: () => storage.storage,
    openChannel: bus.openChannel,
    createId,
  });
  identity.start();
  return identity;
};

const probes = (bus: Bus) => bus.sent.filter(message => message.kind === 'probe');

describe('createSessionIdentity', () => {
  it('issues and stores a UUID v4 on first boot without probing (AC12)', () => {
    const bus = createBus();
    const storage = createMemoryStorage();

    const tab = boot(bus, storage);

    expect(tab.getId()).toMatch(UUID_V4);
    expect(storage.storage.getItem(KEY)).toBe(tab.getId());
    expect(bus.sent).toEqual([]);
  });

  it('keeps the ID across a reload when no other document holds it (AC12)', () => {
    const bus = createBus();
    const storage = createMemoryStorage();
    const before = boot(bus, storage);
    const id = before.getId();
    before.suspend(); // pagehide of the unloading document

    const after = boot(bus, storage);
    bus.flush();

    expect(after.getId()).toBe(id);
    expect(storage.storage.getItem(KEY)).toBe(id);
    expect(probes(bus)).toHaveLength(1);
  });

  // Other tabs are normally open while one reloads: they hold other IDs and
  // must neither answer its probe nor change their own ID.
  it('keeps the ID across a reload while tabs holding other IDs are open (AC12)', () => {
    const bus = createBus();
    const other = boot(bus, createMemoryStorage());
    const otherId = other.getId();
    const storage = createMemoryStorage();
    const before = boot(bus, storage);
    const id = before.getId();
    before.suspend(); // pagehide of the unloading document

    const after = boot(bus, storage);
    bus.flush();

    expect(after.getId()).toBe(id);
    expect(other.getId()).toBe(otherId);
    expect(bus.sent.filter(message => message.kind === 'taken')).toEqual([]);
  });

  it('re-issues only in the duplicated tab, never in the original (AC13)', () => {
    const bus = createBus();
    const originalStorage = createMemoryStorage();
    const original = boot(bus, originalStorage);
    const id = original.getId();

    const duplicateStorage = originalStorage.copy(); // tab duplication copies sessionStorage
    const duplicate = boot(bus, duplicateStorage);
    expect(duplicate.getId()).toBe(id); // eventual uniqueness: until the answer arrives

    bus.flush();

    expect(duplicate.getId()).toMatch(UUID_V4);
    expect(duplicate.getId()).not.toBe(id);
    expect(duplicateStorage.storage.getItem(KEY)).toBe(duplicate.getId());
    expect(original.getId()).toBe(id);
    expect(originalStorage.storage.getItem(KEY)).toBe(id);
  });

  it('gives three distinct IDs when two copies of one ID boot together (AC14)', () => {
    const bus = createBus();
    const originalStorage = createMemoryStorage();
    const original = boot(bus, originalStorage);
    const id = original.getId();

    const first = boot(bus, originalStorage.copy());
    const second = boot(bus, originalStorage.copy());
    bus.flush();

    const ids = new Set([original.getId(), first.getId(), second.getId()]);
    expect(ids.size).toBe(3);
    expect(original.getId()).toBe(id);
  });

  it('re-issues in both copies when they boot together after the original is gone (AC14)', () => {
    const bus = createBus();
    const storage = createMemoryStorage();
    const original = boot(bus, storage);
    const id = original.getId();
    original.suspend();

    const first = boot(bus, storage.copy());
    const second = boot(bus, storage.copy());
    bus.flush();

    expect(first.getId()).not.toBe(id);
    expect(second.getId()).not.toBe(id);
    expect(first.getId()).not.toBe(second.getId());
  });

  it('issues an ID without detection and without throwing when there is no channel (AC15)', () => {
    const tab = createSessionIdentity({
      storage: () => createMemoryStorage().storage,
      openChannel: () => null,
      createId,
    });

    expect(() => tab.start()).not.toThrow();
    expect(tab.getId()).toMatch(UUID_V4);
  });

  it('keeps the ID in memory when sessionStorage is unavailable', () => {
    const tab = createSessionIdentity({
      storage: () => null,
      openChannel: createBus().openChannel,
      createId,
    });

    expect(() => tab.start()).not.toThrow();
    expect(tab.getId()).toMatch(UUID_V4);
  });

  it('replaces a stored value that is not a UUID v4 instead of probing it', () => {
    const bus = createBus();
    const storage = createMemoryStorage({ [KEY]: 'not-a-session-id' });

    const tab = boot(bus, storage);

    expect(tab.getId()).toMatch(UUID_V4);
    expect(storage.storage.getItem(KEY)).toBe(tab.getId());
    expect(probes(bus)).toEqual([]);
  });

  it('ignores malformed messages and answers addressed to another document', () => {
    const bus = createBus();
    const tab = boot(bus, createMemoryStorage());
    const id = tab.getId();

    expect(() => {
      bus.inject(null);
      bus.inject('probe');
      bus.inject({ kind: 'probe', sid: 42, from: 'x' });
      bus.inject({ kind: 'taken', sid: id, from: 'x' });
      bus.inject({ kind: 'taken', sid: id, from: 'x', to: 'someone-else' });
      bus.inject({ kind: 'unknown', sid: id, from: 'x' });
    }).not.toThrow();

    expect(tab.getId()).toBe(id);
    expect(bus.sent).toEqual([]);
  });

  it('stops answering after pagehide and probes the stored ID again on pageshow (AC15)', () => {
    const bus = createBus();
    const storage = createMemoryStorage();
    const tab = boot(bus, storage);
    const id = tab.getId();

    tab.suspend();
    expect(bus.openChannels()).toBe(0);
    const sameTabNextPage = boot(bus, storage);
    bus.flush();
    expect(sameTabNextPage.getId()).toBe(id); // a document in the bfcache does not answer
    sameTabNextPage.suspend();

    tab.resume();
    expect(bus.openChannels()).toBe(1);
    expect(probes(bus).at(-1)).toMatchObject({ kind: 'probe', sid: id });
  });

  it('adopts the ID stored while it was in the bfcache', () => {
    const bus = createBus();
    const storage = createMemoryStorage();
    const tab = boot(bus, storage);
    tab.suspend();

    const replacement = createId();
    storage.storage.setItem(KEY, replacement);
    tab.resume();

    expect(tab.getId()).toBe(replacement);
  });
});

describe('ensureSessionIdentity', () => {
  const spyOnAddEventListener = () => vi.spyOn(window, 'addEventListener');

  type FakeChannel = {
    name: string;
    posted: unknown[];
    closed: boolean;
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
  };

  let channels: FakeChannel[];
  let session: MemoryStorage;
  let addEventListener: ReturnType<typeof spyOnAddEventListener>;
  const originalSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage');

  /** A BroadcastChannel stand-in recording what the module does with it. */
  const stubBroadcastChannel = () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class implements FakeChannel {
        posted: unknown[] = [];
        closed = false;
        onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
        constructor(public name: string) {
          channels.push(this);
        }
        postMessage(data: unknown) {
          this.posted.push(data);
        }
        close() {
          this.closed = true;
        }
      },
    );
  };

  const loadSessionModule = async () => {
    vi.resetModules();
    return import('./session');
  };

  beforeEach(() => {
    channels = [];
    session = createMemoryStorage();
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => session.storage,
    });
    addEventListener = spyOnAddEventListener();
  });

  afterEach(() => {
    // Each test loads a fresh module; drop the listeners earlier copies left.
    addEventListener.mock.calls.forEach(([type, listener]) => {
      window.removeEventListener(type, listener);
    });
    if (originalSession) Object.defineProperty(window, 'sessionStorage', originalSession);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens nothing at import and reports no ID before it is started (AC18)', async () => {
    stubBroadcastChannel();

    const { getSessionId } = await loadSessionModule();

    expect(channels).toHaveLength(0);
    expect(getSessionId()).toBeNull();
  });

  it('starts once however often it is called (AC18)', async () => {
    stubBroadcastChannel();
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();

    ensureSessionIdentity();
    const id = getSessionId();
    ensureSessionIdentity();

    expect(channels).toHaveLength(1);
    expect(channels[0].name).toBe('mocking-gui:session');
    expect(id).toMatch(UUID_V4);
    expect(getSessionId()).toBe(id);
    expect(session.storage.getItem(KEY)).toBe(id);
  });

  it('issues an ID when BroadcastChannel is missing (AC15)', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();

    expect(() => ensureSessionIdentity()).not.toThrow();
    expect(getSessionId()).toMatch(UUID_V4);
  });

  it('issues an ID when the BroadcastChannel constructor throws (AC15)', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('Blocked', 'SecurityError');
        }
      },
    );
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();

    expect(() => ensureSessionIdentity()).not.toThrow();
    expect(getSessionId()).toMatch(UUID_V4);
  });

  it('unrefs a Node-style channel so it cannot keep a test process alive', async () => {
    const unref = vi.fn();
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
        postMessage() {}
        close() {}
        unref = unref;
      },
    );
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();

    ensureSessionIdentity();

    expect(unref).toHaveBeenCalledTimes(1);
    expect(getSessionId()).toMatch(UUID_V4);
  });

  it('closes the channel on pagehide and probes again on a bfcache pageshow (AC15)', async () => {
    session.storage.setItem(KEY, createId()); // inherited: the boot probe is expected
    stubBroadcastChannel();
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();
    ensureSessionIdentity();
    expect(channels[0].posted).toEqual([expect.objectContaining({ kind: 'probe' })]);

    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    expect(channels[0].closed).toBe(true);

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(channels).toHaveLength(1);

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(channels).toHaveLength(2);
    expect(channels[1].posted).toEqual([
      expect.objectContaining({ kind: 'probe', sid: getSessionId() }),
    ]);
  });

  it('answers a probe for its own ID through the real channel adapter (AC13)', async () => {
    stubBroadcastChannel();
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();
    ensureSessionIdentity();
    const [channel] = channels;

    channel.onmessage?.(
      new MessageEvent('message', { data: { kind: 'probe', sid: getSessionId(), from: 'copy' } }),
    );

    expect(channel.posted).toEqual([
      expect.objectContaining({ kind: 'taken', sid: getSessionId(), to: 'copy' }),
    ]);
  });

  it('never writes the ID into a cookie (AC17)', async () => {
    stubBroadcastChannel();
    const cookieBefore = document.cookie;
    const { ensureSessionIdentity, getSessionId } = await loadSessionModule();

    ensureSessionIdentity();

    expect(document.cookie).toBe(cookieBefore);
    expect(document.cookie).not.toContain(getSessionId() ?? 'unset');
  });
});
