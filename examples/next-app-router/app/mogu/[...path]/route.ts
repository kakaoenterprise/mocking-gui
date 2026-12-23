import { mountMockServer } from '@kakaocloud/mocking-gui/experimental';

import { mockServer } from '@/mocks/server';

// Control API of the mock server, served by the app itself:
//   POST /mogu/__mogu/sessions            create a session
//   PUT  /mogu/__mogu/sessions/:id/scenario, POST .../picks   change it while the app runs
const route = mountMockServer(mockServer, { basePath: '/mogu' });

export {
  route as DELETE,
  route as GET,
  route as HEAD,
  route as OPTIONS,
  route as PATCH,
  route as POST,
  route as PUT,
};
