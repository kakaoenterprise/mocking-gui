import { createContext } from 'react';

/**
 * Whether the controls below are locked because the page runs inside a mock
 * session. A disabled `fieldset` locks native controls, but not one that acts
 * on `pointerdown` and draws outside the fieldset (the select's list).
 */
export const SessionLockContext = createContext(false);
