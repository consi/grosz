// Hash routes. Pure so they can be unit tested.
export type LogKind = 'system' | 'ocpp';
export type Route =
  | { page: 'dashboard' }
  | { page: 'reporting' }
  | { page: 'logs'; log: LogKind }
  | { page: 'settings'; pane: string | null };

export type Page = Route['page'];

export function parseRoute(hash: string): Route {
  const [head, sub] = hash.replace(/^#\/?/, '').split('/');
  switch (head) {
    case 'reporting': return { page: 'reporting' };
    case 'logs': return { page: 'logs', log: sub === 'ocpp' ? 'ocpp' : 'system' };
    // Links from before the two logs shared a page.
    case 'log': return { page: 'logs', log: 'ocpp' };
    case 'syslog': return { page: 'logs', log: 'system' };
    case 'settings': return { page: 'settings', pane: sub || null };
    default: return { page: 'dashboard' };
  }
}

export function formatRoute(route: Route): string {
  switch (route.page) {
    case 'logs': return `#logs/${route.log}`;
    case 'settings': return route.pane ? `#settings/${route.pane}` : '#settings';
    default: return `#${route.page}`;
  }
}

export function sameRoute(a: Route, b: Route): boolean {
  return formatRoute(a) === formatRoute(b);
}
