import { useEffect } from "react";
import { hasCommand, useCapabilitiesStore } from "./capabilities-store";
import { STARTUP_CHECK_DELAY_MS, useUpdateStore } from "./update-store";

/**
 * Fire one background update check shortly after startup (A3). Delayed so it never competes with
 * first paint or the engine bootstrap, and skipped when the user turned auto-check off. Failures
 * stay inside the store; the sidebar simply shows nothing.
 */
export function useAutoUpdateCheck(enabled = true): void {
  useEffect(() => {
    if (!enabled || !useUpdateStore.getState().autoCheck) return;
    const timer = window.setTimeout(() => {
      const state = useUpdateStore.getState();
      // Only hosts that serve update_check can answer; a browser preview stays silent.
      if (state.autoCheck && hasCommand(useCapabilitiesStore.getState(), "update_check")) void state.check();
    }, STARTUP_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [enabled]);
}
