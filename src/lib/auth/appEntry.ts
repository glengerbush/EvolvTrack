import type { AuthState } from '$lib/stores/authStore';

/** A saved session or locally stored records allow the tracker to open during token refresh. */
export function shouldEnterApp(
  auth: AuthState['kind'],
  isDemo: boolean,
  canResumeLocally: boolean,
  honorDemo: boolean = true,
): boolean {
  if (auth === 'signed-out-expired') return false;
  return auth === 'signed-in' || canResumeLocally || (honorDemo && isDemo);
}
