import { get } from 'svelte/store';
import { authState, awaitSettledAuth } from '$lib/stores/authStore';
import { isDemoMode } from '$lib/stores/demoStore';
import { hasPlainHealthData } from '$lib/domain/health-data-storage';
import { shouldEnterApp } from './appEntry';
import { hasSavedSessionForLocalEntry } from './supabase';

/**
 * Resolve the async facts a public entry page (`/` or `/auth`) needs to decide
 * whether to skip itself and drop the visitor straight into `/app`.
 *
 * A saved session lets a returning user open the local tracker while the SDK
 * refreshes independently. Refresh can take multiple network retries offline.
 *
 * `honorDemo` (default true) controls whether an active demo alone triggers
 * entry — see `shouldEnterApp` for why `/` passes `false`. Regardless of
 * `honorDemo`, an active demo still skips the local-data probe: demo mode
 * reseeds the same IndexedDB tables, so without this a demo visitor's seeded
 * rows would be misread as "real returning-user data" and redirect anyway.
 */
export async function resolveAppEntry(honorDemo: boolean = true): Promise<boolean> {
  const isDemo = get(isDemoMode);
  const hasSavedSession = await hasSavedSessionForLocalEntry();
  let canResumeLocally = hasSavedSession;
  if (!hasSavedSession && !isDemo) {
    try {
      canResumeLocally = await hasPlainHealthData();
    } catch (error) {
      console.error('Could not check for local tracking data', error);
    }
  }
  const auth = canResumeLocally || (honorDemo && isDemo) ? get(authState) : await awaitSettledAuth();
  return shouldEnterApp(auth.kind, isDemo, canResumeLocally, honorDemo);
}
