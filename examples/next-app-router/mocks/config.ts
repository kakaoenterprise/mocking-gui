import { BASE_ENDPOINT } from '@/constants/api';

import { handlers } from './handlers';

import type { MockingConfig } from '@kakaocloud/mocking-gui';

export const mockingConfig: MockingConfig = {
  mocks: handlers,
  swagger: [
    {
      name: 'Petstore',
      docsUrl: 'https://petstore3.swagger.io',
      configUrl: `${BASE_ENDPOINT}/openapi.json`,
      serverUrl: BASE_ENDPOINT,
    },
  ],
  // A page that carries a mock session (set by a test runner or an agent) is
  // answered by that session on the app's mock server, mounted at /mogu. Any
  // other page keeps a copy of its panel state there (a tab session), which the
  // server render reads instead of the `mocking_gui_sync` cookie.
  experimental: { session: { endpoint: '/mogu' } },
};
