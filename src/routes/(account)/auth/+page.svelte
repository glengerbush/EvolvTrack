<script lang="ts">
  import { onDestroy } from 'svelte';
  import { afterNavigate, goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import AuthTabs from '$lib/components/AuthTabs.svelte';
  import { resolveAppEntry } from '$lib/auth/resolveAppEntry';

  // This page is the PWA `start_url`, so it loads on every cold launch. A fresh
  // visitor stays here to log in / sign up / continue without an account, but a
  // returning user (restored session, in-progress demo, or local data on this
  // device) is sent straight into the app instead of being shown a login form.
  // A saved session opens the local tracker while Supabase refreshes in the background.
  //
  // Only do this on a genuine cold start (`navigation.type === 'enter'`) — not
  // on back/forward navigation within an already-running session, or landing
  // here via history navigation would immediately bounce back into the app.
  let checkingEntry = $state(true);
  let active = true;
  onDestroy(() => {
    active = false;
  });
  async function openTrackerIfReturning() {
    try {
      if (await resolveAppEntry() && active) {
        await goto(resolve('/app'), { replaceState: true });
      }
    } catch (error) {
      console.error('Could not restore local app entry', error);
    } finally {
      if (active) checkingEntry = false;
    }
  }

  afterNavigate((navigation) => {
    if (navigation.type === 'enter') void openTrackerIfReturning();
    else checkingEntry = false;
  });
</script>

<svelte:head>
  <title>Log in · EvolvTrack</title>
</svelte:head>

{#if checkingEntry}
  <p class="opening" role="status">Opening EvolvTrack…</p>
{:else}
  <AuthTabs initialTab="login" />
{/if}

<style>
  .opening {
    margin: 0;
    padding: 2rem;
    text-align: center;
  }
</style>
