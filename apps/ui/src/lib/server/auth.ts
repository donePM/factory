import { loadUiAuth, type UiAuth } from '@factory/app/api';

// Read at import: hooks.server.ts imports this at startup, so a half setup stops the server.
const auth = loadUiAuth();

/** The UI login config, or undefined while GITHUB_APP_CLIENT_ID is unset (UI stays local only). */
export const uiAuth = (): UiAuth | undefined => auth;

export const secureCookie = (url: URL) => url.protocol === 'https:';
