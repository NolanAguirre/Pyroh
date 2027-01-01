export const ICONS = {
  diagrams: 'M5.5 1.5h5v4h-5zM8 5.5V8M3.5 10.5V8h9v2.5M1.5 10.5h4v4h-4zM10.5 10.5h4v4h-4z',
  kanban: 'M1.5 2.5h13v11h-13zM5.8 2.5v11M10.2 2.5v11M3 5h1.3M7.3 5h1.4M7.3 7.5h1.4M11.6 5H13',
  editor: 'M4 5.5 1.5 8 4 10.5M12 5.5 14.5 8 12 10.5M9.2 3.5 6.8 12.5',
  settings: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM8 1.6v1.5M8 12.9v1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M1.6 8h1.5M12.9 8h1.5M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1',
  hotkeys: 'M2.5 3.5h4.5v3.2H2.5zM9 3.5h4.5v3.2H9zM2.5 8.8h4.5v3.2H2.5zM9 8.8h4.5v3.2H9z',
  remotes: 'M2 5.2h4.2v4.2H2zM9.8 5.2H14v4.2H9.8zM6.2 7.3h3.6',
  models: 'M8 2.2 13.2 5 8 7.8 2.8 5zM2.8 7.6 8 10.4l5.2-2.8M2.8 10.2 8 13l5.2-2.8',
  defaults: 'M3 3.5h10M3 6.5h10M3 9.5h6M3 12.5h4',
  setup: 'M5.5 2.5h5v2h-5zM4 4.5h8v9H4zM6.5 8h3M6.5 10.5h3',
  terminal: 'M2.5 4.5 6 8l-3.5 3.5M8 12h5.5',
  git: 'M5 5v6M11 6c0 2.5-6 1.5-6 4.5M6.5 3.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM6.5 12.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM12.5 4.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z',
  codeStats: 'M2 3.5h12M2 6.5h8M2 9.5h10M2 12.5h5',
  analytics: 'M2 13.5V9M6 13.5V5M10 13.5V7.5M14 13.5V3M1.5 13.5h13',
  usage: 'M2 12a6 6 0 1 1 12 0M8 10l3-4M4 12h8',
  fileWatcher: 'M4 14.5H2V1.5h7L12 5v1M9 1.5V5h3M5 11s2-3 5-3 5 3 5 3-2 3-5 3-5-3-5-3ZM11 11a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  clock: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 1 1 0-13zM8 4v4l3 2',
  registry: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  memory: 'M4 1.5h6l2.5 2.5v10.5h-8.5zM10 1.5V4h2.5M6 7h4.5M6 9.5h4.5M6 12h3',
  notepad: 'M3 1.5h10v13H3zM5.5 4.5h5M5.5 7h5M5.5 9.5h5M5.5 12h3',
  chat: 'M2.5 2.5h11v8.5H7L4 14v-3H2.5z',
  microphone: 'M8 1.5a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0v-4a2 2 0 0 0-2-2zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5',
  workspace: 'M1.5 3.5a1 1 0 0 1 1-1h3.5l1.5 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1zM8 6.5v5M5.5 9h5',
  session: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v6M5 8h6',
  more: 'M8 3.4a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7zM8 7.15a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7zM8 10.9a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7z',
  archive: 'M1.5 2.5h13v2.5h-13zM2.5 5v8.5h11V5M6 8.5h4',
  collapse: 'M4 6.25 8 2.75 12 6.25M4 11.25 8 7.75 12 11.25',
}

export const STATUS_ICONS = {
  idle: ICONS.clock,
  running: 'M4 2.5 13 8 4 13.5Z',
  awaiting_input: ICONS.chat,
  paused: 'M5.5 3v10M10.5 3v10',
  disconnected: 'M1.5 5a10 10 0 0 1 8-2.3M13 3.8l1.5 1.2M4 7.5a6 6 0 0 1 2-1.2M10 6.3a6 6 0 0 1 2 1.2M8 9.5q1 0 2 .8M8 13h.01M2 14 14 2',
  stopped: 'M3 3h10v10H3Z',
  finished: 'M2 8l4 4 8-8',
  error: 'M8 1.5 15 14H1ZM8 6v3M8 11.5h.01',
  queued: 'M3 2h10M3 14h10M4 2v2q0 2 4 4t4 4v2M12 2v2q0 2-4 4t-4 4v2',
  subagent: ICONS.diagrams,
  unknown: 'M5 5a3 3 0 1 1 4.5 2.6Q8 8.5 8 10M8 13h.01',
}

export const Icon = ({ d }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

export const TrashIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
    <path d="M10 11v6M14 11v6" />
    <path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2" />
  </svg>
)

export const RestoreIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
  </svg>
)

export const ChevronIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9l6 6 6-6" />
  </svg>
)

export const PinIcon = ({ filled }) => (
  <svg viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </svg>
)

export const PencilIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </svg>
)
