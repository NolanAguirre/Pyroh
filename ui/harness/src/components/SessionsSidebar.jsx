import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Popup,
  Button,
  DevScope,
  FoldDisplay,
  FoldTrigger,
  FoldContent,
  FormSearch,
  FormToggle,
  Tooltip,
} from 'component-library'
import NewSessionForm from './NewSessionForm'
import useSidebarEpics from './Sidebar/useSidebarEpics'
import SessionRow from './Sidebar/SessionRow'
import SidebarHeader from './Sidebar/SidebarHeader'
import WorkspaceSection from './Sidebar/WorkspaceSection'
import useSidebarSessions, { LATEST_KEPT } from './Sidebar/useSidebarSessions'
import { ICONS, Icon } from './Sidebar/icons'

const COLLAPSED_KEY = 'harness.sidebar.collapsed'

const readCollapsed = () => {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]')
    return new Set(Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : [])
  } catch {
    return new Set()
  }
}

const writeCollapsed = (ids) => {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids]))
  } catch {
    // ignore
  }
}

const groupSessions = (nodes, enclosingCouncilRunId) => {
  const groups = new Map()
  const rows = []
  for (const node of nodes) {
    const executionId = node.session.epicJob?.executionId
    const councilRunId = node.session.councilRunId
    if (!executionId && (!councilRunId || councilRunId === enclosingCouncilRunId)) {
      rows.push(node)
      continue
    }
    const collapseId = executionId ? `epic:${executionId}` : `council:${councilRunId}`
    if (!groups.has(collapseId)) {
      const group = { collapseId, executionId, councilRunId, members: [] }
      groups.set(collapseId, group)
      rows.push(group)
    }
    groups.get(collapseId).members.push(node)
  }
  return rows
}

const SessionsSidebar = ({
  devId,
  workspaces = [],
  workspace,
  providers,
  sessions = [],
  searchQuery = '',
  onSearchQueryChange,
  activeId,
  onSelectWorkspace,
  onSelect,
  onRename,
  onWorkspaceCreated,
  onWorkspaceUpdated,
  onDeleteWorkspace,
  onCreated,
  panels = [],
  view,
  onOpenPanel,
  showArchived,
  onShowArchived,
  onArchive,
  onArchiveOlder,
  archiveBusy,
  archiveError,
  onPin,
  pinBusy,
  pinError,
  transcriptFontSize = 13,
  onTranscriptFontSize,
  maxSubagentDepth = 2,
  onMaxSubagentDepth,
  ttsSpeed,
  onTtsSpeed,
  ttsMode,
  onTtsMode,
  ttsVoice,
  ttsSpeakerId,
  onTtsSelection,
  ttsSelectionSaving,
  audioAutoSubmit = false,
  onAudioAutoSubmit,
  audioAutoSubmitSaving,
  toolSettings,
  settingsError = '',
  hotkeySettings,
  workspaceShortcutRequest,
  onWorkspaceShortcutOpened,
  onOpenNotes,
  onOpenBriefing,
  onOpenRecording,
}) => {
  const { filteredSessions, shownSessions, hiddenArchived, sessionsToArchive, showMoreArchived } = useSidebarSessions({
    sessions,
    searchQuery,
    showArchived,
    workspaceId: workspace?.id,
  })
  const topLevelCount = useMemo(() => sessions.filter(session => (
    (!session.parentSessionId || session.childKind === 'fork') &&
    !(session.mode === 'token-waste' && session.sourceSessionId)
  )).length, [sessions])

  // Rows are memoized, so they get stable handlers that call the latest props.
  const handlers = useRef(null)
  handlers.current = { onSelect, onRename, onArchive, onPin }
  const rowHandlers = useMemo(() => ({
    onSelect: (...args) => handlers.current.onSelect(...args),
    onRename: (...args) => handlers.current.onRename(...args),
    onArchive: (...args) => handlers.current.onArchive(...args),
    onPin: (...args) => handlers.current.onPin(...args),
  }), [])

  const [collapsedIds, setCollapsedIds] = useState(readCollapsed)
  const toggleCollapsed = useCallback((id) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  useEffect(() => {
    writeCollapsed(collapsedIds)
  }, [collapsedIds])

  const epics = useSidebarEpics(workspace?.id, shownSessions)
  const groupedSessions = useMemo(() => {
    const ids = new Set(shownSessions.map(session => session.id))
    const wasteParentId = (session) => (
      session.mode === 'token-waste' && session.sourceSessionId && session.sourceSessionId !== session.id
        ? session.sourceSessionId
        : null
    )
    const parentId = (session) => {
      const executionId = session.epicJob?.executionId
      if (executionId) {
        const source = epics.get(executionId)?.sourceSessionId
        return source !== session.id && ids.has(source) ? source : null
      }
      const wasteParent = wasteParentId(session)
      if (wasteParent && ids.has(wasteParent)) return wasteParent
      if (session.childKind === 'fork' || !session.parentSessionId || !ids.has(session.parentSessionId)) return null
      return session.parentSessionId
    }
    const children = new Map()
    for (const session of shownSessions) {
      const id = parentId(session)
      if (!id) continue
      if (!children.has(id)) children.set(id, [])
      children.get(id).push(session)
    }
    const visited = new Set()
    const branch = (session) => {
      if (visited.has(session.id)) return null
      visited.add(session.id)
      return { session, children: (children.get(session.id) || []).map(branch).filter(Boolean) }
    }
    const roots = shownSessions.filter(session => !parentId(session))
      .map(branch)
    // Keep rows visible even if a malformed parent chain contains a cycle.
    return [...roots, ...shownSessions.filter(session => !visited.has(session.id)).map(branch).filter(Boolean)]
  }, [shownSessions, epics])

  const renderSessions = (nodes, nested = false, enclosingCouncilRunId = null) => {
    return groupSessions(nodes, enclosingCouncilRunId).map(node => {
      if (!node.members) return renderSession(node, nested, enclosingCouncilRunId)
      const { collapseId, executionId, councilRunId, members } = node
      const title = executionId ? epics.get(executionId)?.title || executionId.slice(0, 8) : null
      const collapsed = collapsedIds.has(collapseId)
      return (
        <div key={collapseId} className={`sidebar__session-group${executionId ? ' sidebar__session-group--epic' : ''}`}>
          <FoldDisplay isOpen={!collapsed} toggle={() => toggleCollapsed(collapseId)}>
            <FoldTrigger>
              <span className="sidebar__group-heading" title={title || `Council ${councilRunId}`}>
                {executionId ? (
                  <>
                    <span>Implementing Epic</span>
                    <span className="sidebar__epic-title">{title}</span>
                  </>
                ) : <span>Council {councilRunId.slice(0, 8)}</span>}
                <Badge size="small" variant="neutral">{members.length}</Badge>
              </span>
            </FoldTrigger>
            <FoldContent>
              {!collapsed && (
                <div className="sidebar__group-members">
                  {members.map(member => renderSession(member, nested && !executionId, councilRunId || enclosingCouncilRunId))}
                </div>
              )}
            </FoldContent>
          </FoldDisplay>
        </div>
      )
    })
  }

  const renderSession = ({ session, children }, nested = false, enclosingCouncilRunId = null) => {
    const waste = session.mode === 'token-waste' && session.sourceSessionId
    const collapsible = !nested && children.length > 0
    const collapsed = collapsible && collapsedIds.has(session.id)
    return (
      <div
        key={session.id}
        className={nested
          ? `sidebar__child-session${waste ? ' sidebar__child-session--token-waste' : ''}`
          : undefined}
      >
        <SessionRow
          session={session}
          active={session.id === activeId}
          onSelect={rowHandlers.onSelect}
          onRename={rowHandlers.onRename}
          onArchive={rowHandlers.onArchive}
          archiveBusy={archiveBusy}
          onPin={rowHandlers.onPin}
          pinBusy={pinBusy}
          hasChildren={collapsible}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
        />
        {!collapsed && renderSessions(children, true, session.councilRunId || enclosingCouncilRunId)}
      </div>
    )
  }

  const archiveOlder = () => {
    if (archiveBusy || !sessionsToArchive.length || !onArchiveOlder) return
    onArchiveOlder(sessionsToArchive.map(session => session.id))
  }

  const archiveOlderTitle = sessionsToArchive.length
    ? `Archive ${sessionsToArchive.length} session${sessionsToArchive.length === 1 ? '' : 's'} from older runs. Keep the ${LATEST_KEPT} latest unpinned top-level sessions and their children. Pinned sessions stay and do not count toward the limit.`
    : `No older runs to archive. Keep the ${LATEST_KEPT} latest unpinned top-level sessions and their children. Pinned sessions stay and do not count toward the limit.`

  return (
    <DevScope id={devId} state={{ workspace: workspace?.id, session: activeId, search: Boolean(searchQuery) }}>
      <aside className="sidebar">
        <SidebarHeader
          workspace={workspace}
          providers={providers}
          panels={panels}
          view={view}
          onOpenPanel={onOpenPanel}
          onWorkspaceCreated={onWorkspaceCreated}
          onCreated={onCreated}
          transcriptFontSize={transcriptFontSize}
          onTranscriptFontSize={onTranscriptFontSize}
          maxSubagentDepth={maxSubagentDepth}
          onMaxSubagentDepth={onMaxSubagentDepth}
          ttsSpeed={ttsSpeed}
          onTtsSpeed={onTtsSpeed}
          ttsMode={ttsMode}
          onTtsMode={onTtsMode}
          ttsVoice={ttsVoice}
          ttsSpeakerId={ttsSpeakerId}
          onTtsSelection={onTtsSelection}
          ttsSelectionSaving={ttsSelectionSaving}
          audioAutoSubmit={audioAutoSubmit}
          onAudioAutoSubmit={onAudioAutoSubmit}
          audioAutoSubmitSaving={audioAutoSubmitSaving}
            toolSettings={toolSettings}
          settingsError={settingsError}
          hotkeySettings={hotkeySettings}
          onOpenNotes={onOpenNotes}
          onOpenBriefing={onOpenBriefing}
          onOpenRecording={onOpenRecording}
        />

        <WorkspaceSection
          workspaces={workspaces}
          workspaceShortcutRequest={workspaceShortcutRequest}
          onWorkspaceShortcutOpened={onWorkspaceShortcutOpened}
          workspace={workspace}
          onSelectWorkspace={onSelectWorkspace}
          onWorkspaceUpdated={onWorkspaceUpdated}
          onDeleteWorkspace={onDeleteWorkspace}
        />

        <div className="sidebar__controls">
          <DevScope id="a9f4k8s" state={{ search: Boolean(searchQuery) }}>
            <div className="sidebar__search-row">
              <FormSearch
                field={{ value: searchQuery, onChange: (e) => onSearchQueryChange(e.target.value) }}
                placeholder="Search sessions…"
              />
            </div>
          </DevScope>
          <DevScope id="u1n7z2x" state={{ archived: Boolean(showArchived), count: sessions.length, older: sessionsToArchive.length }}>
            <div className="sidebar__filter-bar">
              <label className="sidebar__toggle-label">
                <FormToggle
                  field={{ value: showArchived, onChange: (e) => onShowArchived(e.target.checked) }}
                />
                <span className="sidebar__toggle-text">Show archived</span>
              </label>
              <div className="sidebar__filter-actions">
                <DevScope id="q8n4k2w" state={{ older: sessionsToArchive.length, busy: Boolean(archiveBusy) }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    title={archiveOlderTitle}
                    aria-label="Archive older sessions"
                    disabled={archiveBusy || sessionsToArchive.length === 0}
                    onClick={archiveOlder}
                  >
                    <Icon d={ICONS.archive} />
                  </Button>
                </DevScope>
                <Tooltip placement="top-right">
                  <span tabIndex={0} aria-label={`${topLevelCount} top-level sessions / ${sessions.length} total sessions`}>
                    <Badge size="small" variant="neutral">{topLevelCount} / {sessions.length}</Badge>
                  </span>
                  <span>{topLevelCount} top-level sessions<br />{sessions.length} total sessions</span>
                </Tooltip>
              </div>
            </div>
          </DevScope>
        </div>

        {archiveError && (
          <DevScope id="c3p6w5m">
            <p className="hint hint--error sidebar__error" role="alert">{archiveError}</p>
          </DevScope>
        )}

        {pinError && (
          <DevScope id="d8k4t2y">
            <p className="hint hint--error sidebar__error" role="alert">{pinError}</p>
          </DevScope>
        )}

        <DevScope id="h8l2q9r" state={{ count: filteredSessions.length }}>
          <div className="sidebar__list">
            {!workspace && workspaces.length > 0 && (
              <DevScope id="e4b7d1t">
                <p className="hint sidebar__empty-hint">Select a workspace above to view sessions.</p>
              </DevScope>
            )}
            {workspace && sessions.length === 0 && (
              <DevScope id="g0x5m8v">
                <div className="sidebar__empty-state">
                  <p className="hint">No sessions in this workspace yet.</p>
                  <Popup devId="r7k1b9w" panelClassName="new-session-panel">
                    <NewSessionForm
                      devId="t4m8v2p"
                      providers={providers}
                      workspace={workspace}
                      onCreated={onCreated}
                    />
                    <Button variant="secondary" size="sm" devId="k9x3e7b">
                      + Create Session
                    </Button>
                  </Popup>
                </div>
              </DevScope>
            )}
            {workspace && sessions.length > 0 && filteredSessions.length === 0 && (
              <DevScope id="y7k3c6n" state={{ search: Boolean(searchQuery) }}>
                <p className="hint sidebar__empty-hint">No sessions match &ldquo;{searchQuery}&rdquo;</p>
              </DevScope>
            )}
            {renderSessions(groupedSessions)}
            {hiddenArchived > 0 && (
              <DevScope id="m4r8s2v" state={{ hidden: hiddenArchived }}>
                <div className="sidebar__show-more">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={showMoreArchived}
                  >
                    Show more ({hiddenArchived} archived)
                  </Button>
                </div>
              </DevScope>
            )}
          </div>
        </DevScope>
      </aside>
    </DevScope>
  )
}

export default SessionsSidebar
