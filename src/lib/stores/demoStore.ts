import { writable } from 'svelte/store';
import { seedDemoData, clearDemoData } from '$lib/db/seed';

const STORAGE_KEY = 'evolvtrack-demo-mode';

function demoIsStored(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(STORAGE_KEY) === 'true';
}

const _isDemoMode = writable<boolean>(demoIsStored());

// Serialize seeding and cleanup across tabs sharing the same database.
let pendingChange = Promise.resolve();
async function changeDemoMode(change: () => Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    await navigator.locks.request(STORAGE_KEY, change);
    return;
  }
  const result = pendingChange.then(change);
  pendingChange = result.catch(() => {});
  return result;
}

export const isDemoMode = {
  subscribe: _isDemoMode.subscribe,
  enable() {
    return changeDemoMode(async () => {
      localStorage.setItem(STORAGE_KEY, 'true');
      _isDemoMode.set(true);
      await seedDemoData();
    });
  },
  disable() {
    return changeDemoMode(async () => {
      // Another tab may have exited the demo since this store initialized.
      if (demoIsStored()) {
        await clearDemoData();
        localStorage.removeItem(STORAGE_KEY);
      }
      _isDemoMode.set(false);
    });
  },
};
