import {
  contextFromHeaders,
  createMockServer,
  installMockingServer,
} from '@kakaocloud/mocking-gui/experimental';
import { headers } from 'next/headers';

import { mockingConfig } from './config';

import type { MockServer } from '@kakaocloud/mocking-gui/experimental';

const getGlobal = () => globalThis as unknown as { __EXAMPLE_MOCK_SERVER__?: MockServer };

/**
 * Keeps the mock state of every session. Stored on `globalThis` because Next.js
 * bundles route handlers and server components separately: a module-level
 * instance would exist once per bundle, each with its own sessions.
 */
export const mockServer: MockServer = (getGlobal().__EXAMPLE_MOCK_SERVER__ ??= createMockServer({
  mocks: mockingConfig.mocks ?? [],
}));
// `next dev` evaluates this module again after a handler file changed, while the
// store above lives on: it keeps its sessions and takes the edited handlers.
mockServer.update({ mocks: mockingConfig.mocks ?? [] });

/**
 * Installs server-side mocking once. Each backend request made during a render
 * is answered from the browser request being rendered: its mock session when it
 * carries one (`x-mogu-session` header or `mogu_session` cookie), the server's
 * copy of its tab's panel state when it names a tab (`x-mogu-tab` header or
 * `mogu_tab` cookie), otherwise the panel state in the `mocking_gui_sync`
 * cookie. Called again, it takes the handlers of the module that calls it.
 */
export const installMocking = () =>
  installMockingServer({
    ...mockingConfig,
    sessions: mockServer,
    context: async () => contextFromHeaders(await headers()),
  });
