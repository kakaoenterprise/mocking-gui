/**
 * Handler store state as 1.0.9 left it in `localStorage['MOCKING_GUI_HANDLERS']`,
 * including `type: 'Swagger'` entries.
 *
 * Shared fixture: the session-storage run boots it through the legacy
 * migration (spec AC9), and the openapi-codegen run's "a 1.x state boots
 * without error" check (its AC8) boots it once Swagger handlers are gone.
 * Plain JSON on purpose — it is what a browser hands back, not a typed value.
 */
export const LEGACY_1_0_9_HANDLER_STATE = {
  state: {
    handlerConfigs: {
      'get./api/users': { active: true, type: 'Manual', variant: 'Error', delay: 0 },
      'get./api/pets/:petId': { active: true, type: 'Swagger', variant: '200', delay: 300 },
      'post./api/orders': { active: false, type: 'Swagger', variant: '201', delay: 0 },
    },
    scenarios: [
      {
        id: 'legacy-swagger-scenario',
        name: 'Pets from Swagger',
        configs: {
          'get./api/pets/:petId': { active: true, type: 'Swagger', variant: '200' },
        },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    activeScenarioId: 'legacy-swagger-scenario',
  },
  version: 0,
};

/** The string a 1.0.9 browser stored. */
export const LEGACY_1_0_9_HANDLER_STATE_JSON = JSON.stringify(LEGACY_1_0_9_HANDLER_STATE);
