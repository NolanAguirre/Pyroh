export const SESSION_SURFACE = 'session'
export const KANBAN_EPIC_SURFACE = 'kanban-epic'

// A mode that lists no surfaces belongs to the composer.
export const onSurface = (mode, surface) => (mode?.surfaces || [SESSION_SURFACE]).includes(surface)

// Composer choices: session modes, plus the mode a session was started in
// from another surface, so its replies can stay in that mode.
export const composerModes = (modes = [], session = null) =>
  modes.filter((mode) => onSurface(mode, SESSION_SURFACE) || (Boolean(session?.mode) && mode.id === session.mode))
