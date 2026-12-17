// Icon set: 24 px grid, drawn for a 1.75 stroke with round caps and joins,
// no fills. Every coordinate stays inside 1.5..22.5 so the stroke never clips.

export type IconName =
  | 'dashboard' | 'reports' | 'logs' | 'settings' | 'logout'
  | 'plug' | 'plug-in' | 'bolt' | 'clock' | 'pause'
  | 'alert' | 'unlink' | 'check' | 'x' | 'info'
  | 'edit' | 'trash' | 'pin-off' | 'plus' | 'minus'
  | 'refresh' | 'calendar-bolt' | 'external' | 'maximize'
  | 'chevron-left' | 'chevron-right' | 'chevron-down'
  | 'arrow-up' | 'arrow-down' | 'arrow-left' | 'arrow-right'
  | 'terminal' | 'undo' | 'key' | 'sliders';

const CIRCLE_9 = 'M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0z';

export const ICONS: Record<IconName, string[]> = {
  dashboard: [
    'M4 4h6v7H4z',
    'M14 4h6v4h-6z',
    'M14 12h6v8h-6z',
    'M4 15h6v5H4z',
  ],
  reports: [
    'M4 4v16h16',
    'M8.5 16v-4',
    'M12.5 16V8',
    'M16.5 16v-6',
  ],
  logs: [
    'M9 6h11M9 12h11M9 18h11',
    'M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  ],
  settings: [
    'M10.19 5.24L10.43 2.63L13.57 2.63L13.81 5.24L15.5 5.94L17.52 4.27L19.73 6.48L18.06 8.5L18.76 10.19L21.37 10.43L21.37 13.57L18.76 13.81L18.06 15.5L19.73 17.52L17.52 19.73L15.5 18.06L13.81 18.76L13.57 21.37L10.43 21.37L10.19 18.76L8.5 18.06L6.48 19.73L4.27 17.52L5.94 15.5L5.24 13.81L2.63 13.57L2.63 10.43L5.24 10.19L5.94 8.5L4.27 6.48L6.48 4.27L8.5 5.94Z',
    'M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0z',
  ],
  logout: [
    'M10 4H5v16h5',
    'M15 8l4 4-4 4',
    'M19 12H9',
  ],
  plug: [
    'M9 3v4M15 3v4',
    'M6 7h12v3a6 6 0 0 1-12 0z',
    'M12 16v5',
  ],
  'plug-in': [
    'M4 3.5h16',
    'M9 3.5V7M15 3.5V7',
    'M6 7h12v3a6 6 0 0 1-12 0z',
    'M12 16v5',
  ],
  bolt: [
    'M13 2.5L5 13.5h6l-1 8 8-11h-6z',
  ],
  clock: [
    CIRCLE_9,
    'M12 7v5l3.5 2',
  ],
  pause: [
    'M9 5.5v13',
    'M15 5.5v13',
  ],
  alert: [
    'M12 3.5L2.5 20h19z',
    'M12 9.5V14',
    'M12 17h.01',
  ],
  unlink: [
    'M10 7H7a5 5 0 0 0 0 10h3',
    'M14 7h3a5 5 0 0 1 0 10h-3',
    'M12 3v2.5M12 18.5V21',
  ],
  check: [
    'M5 12.5l4.5 4.5L19 7',
  ],
  x: [
    'M6 6l12 12',
    'M18 6L6 18',
  ],
  info: [
    CIRCLE_9,
    'M12 11v5.5',
    'M12 7.5h.01',
  ],
  edit: [
    'M4 20l1-4.5L15.5 5a2.12 2.12 0 0 1 3 3L8 18.5z',
    'M13.5 7l3 3',
  ],
  trash: [
    'M4 6.5h16',
    'M9.5 6.5V4h5v2.5',
    'M6.5 6.5l1 13.5h9l1-13.5',
  ],
  // The pin is broken where the slash crosses it so the two never merge at 16 px.
  'pin-off': [
    'M8.5 3.5h7',
    'M14.5 3.5V9l2.5 3.5H14',
    'M9.5 3.5V7M8.25 10.75L7 12.5h3',
    'M12 15v5.5',
    'M3.5 3.5l17 17',
  ],
  plus: [
    'M12 5v14',
    'M5 12h14',
  ],
  minus: [
    'M5 12h14',
  ],
  refresh: [
    'M20 12a8 8 0 1 1-2.34-5.66',
    'M18 2.5v4h-4',
  ],
  'calendar-bolt': [
    'M5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5z',
    'M8 3v4M16 3v4',
    'M4 10h16',
    'M13 12.5l-3 3.5h4l-3 2.5',
  ],
  external: [
    'M19 13.5V18.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5h5',
    'M14 4h6v6',
    'M20 4l-9 9',
  ],
  maximize: [
    'M4 9V4h5',
    'M15 4h5v5',
    'M20 15v5h-5',
    'M9 20H4v-5',
  ],
  'chevron-left': ['M15 5l-7 7 7 7'],
  'chevron-right': ['M9 5l7 7-7 7'],
  'chevron-down': ['M5 9l7 7 7-7'],
  'arrow-up': ['M12 20V4', 'M5 11l7-7 7 7'],
  'arrow-down': ['M12 4v16', 'M5 13l7 7 7-7'],
  'arrow-left': ['M20 12H4', 'M11 5l-7 7 7 7'],
  'arrow-right': ['M4 12h16', 'M13 5l7 7-7 7'],
  terminal: [
    'M5 4.5h14A1.5 1.5 0 0 1 20.5 6v12a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V6A1.5 1.5 0 0 1 5 4.5z',
    'M7.5 9.5l3 2.5-3 2.5',
    'M13 15h4',
  ],
  undo: [
    'M9 4.5L4.5 9 9 13.5',
    'M4.5 9H15a5 5 0 0 1 0 10h-4',
  ],
  key: [
    'M12.5 15.5a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0z',
    'M11.2 12.3L20 3.5',
    'M17 6.5l2.5 2.5M14.5 9l2 2',
  ],
  sliders: [
    'M4 6h16M4 12h16M4 18h16',
    'M9 4v4M15 10v4M7.5 16v4',
  ],
};
