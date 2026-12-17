import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { formatRoute, parseRoute, type Route } from '../utils/route';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  window.addEventListener('hashchange', onChange);
  window.addEventListener('popstate', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener('popstate', onChange);
  };
}

// Canonical hash of the current location ('#log' reads as '#logs/ocpp').
const currentHash = () => formatRoute(parseRoute(window.location.hash));

export interface NavigateOptions { replace?: boolean }

// useRoute keeps the app's route in the URL hash. Changing destination pushes
// a history entry; switching a sub-view (log kind, settings pane) should pass
// `replace` so Back leaves the page instead of walking through the tabs.
export function useRoute(): { route: Route; navigate: (route: Route, options?: NavigateOptions) => void } {
  const hash = useSyncExternalStore(subscribe, currentHash, () => '#dashboard');
  const route = useMemo(() => parseRoute(hash), [hash]);
  const navigate = useCallback((next: Route, options?: NavigateOptions) => {
    const target = formatRoute(next);
    if (target === window.location.hash) return;
    if (options?.replace) window.history.replaceState(window.history.state, '', target);
    else window.history.pushState(null, '', target);
    notify();
  }, []);
  return { route, navigate };
}
