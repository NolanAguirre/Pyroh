import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import CopyButton from '../common/CopyButton'
import SessionListProgress from '../common/SessionListProgress'
import api from '../api'
import { splitId } from '../common/serviceRoutes'
import NewSessionForm from './NewSessionForm'
import { getRunReference } from './RunReference'
import { sidebarHierarchy } from './Sidebar/sidebarHierarchy'
import { cycleLabel } from './Sidebar/visionLabels'
import useSidebarEpics from './Sidebar/useSidebarEpics'
import SessionRow from './Sidebar/SessionRow'
import SidebarHeader from './Sidebar/SidebarHeader'
import WorkspaceSection from './Sidebar/WorkspaceSection'
import useSidebarSessions, { LATEST_KEPT } from './Sidebar/useSidebarSessions'
import { ICONS, Icon, TrashIcon } from './Sidebar/icons'

const COLLAPSED_KEY = 'harness.sidebar.collapsed'
const EXPANDED_SESSIONS_KEY = 'harness.sidebar.expandedSessions'
const SUBAGENT_PAGE_SIZE = 50

const readIds = (key) => {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return new Set(Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : [])
  } catch {
    return new Set()
  }
}

const useStoredIds = (key) => {
  const [ids, setIds] = useState(() => readIds(key))
  const toggle = useCallback((id) => {
    setIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify([...ids]))
    } catch {
      // ignore
    }
  }, [key, ids])

  return [ids, toggle, setIds]
}

const groupLabels = { vision: 'Vision', council: 'Council', briefs: 'Council briefs', epic: 'Implementing Epic' }

const groupTitle = (node, epics) => {
  if (node.kind === 'briefs') return cycleLabel(node)
  const title = node.title || (node.kind === 'epic' && epics.get(node.id)?.title) || node.id.slice(0, 8)
  if (node.kind === 'council' && node.cycle) return `${title} · ${cycleLabel(node)}`
  return title
}

const findSelection = (nodes, id) => {
  for (const node of nodes) {
    if (node.session?.id === id) return []
    const path = findSelection(node.children, id)
    if (path) return [node, ...path]
  }
  return null
}

const withoutIds = (current, ids) => {
  if (!ids.some(id => current.has(id))) return current
  const next = new Set(current)
  for (const id of ids) next.delete(id)
  return next
}

const GroupHeading = ({ fold, kind, id, reference, title, count, activeCouncilId, onOpenCouncil }) => {
  const description = kind === 'briefs'
    ? 'Council briefs cover remaining work from the vision after excluding work recorded in the changelog'
    : `${groupLabels[kind]} ${title} (${reference})`
  const heading = (
    <span className="sidebar__group-heading" title={description}>
      <span>{groupLabels[kind]}</span>
      <span className="sidebar__group-title">{title}</span>
      <Badge size="small" variant="neutral">{count}</Badge>
    </span>
  )
  if (kind !== 'council') return <FoldTrigger fold={fold}>{heading}</FoldTrigger>

  return (
    <>
      <button
        type="button"
        className="sidebar__council-link"
        aria-current={activeCouncilId === id ? 'page' : undefined}
        aria-label={`View cycles and votes for Council ${title}`}
        onClick={() => onOpenCouncil(id)}
      >
        {heading}
      </button>
      <FoldTrigger fold={fold}>
        <span className="sidebar__fold-label">{`Sessions for Council ${title}`}</span>
      </FoldTrigger>
    </>
  )
}

const GroupActions = ({ group, workspaceId, reference, title, archiveBusy, onArchiveSessions }) => {
  const { kind, id, archiveIds, resume } = group
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  // FoldDisplay clones each direct child, so hide brief actions inside this component.
  if (kind === 'briefs') return null

  const canResume = kind === 'vision' && resume && resume.workspaceId === splitId(workspaceId).id
  const resumeLabel = resume?.step === 'changelog'
    ? `Resume Vision ${title} at the changelog summary`
    : resume?.step === 'status'
      ? `Resume Vision ${title} at the current-status refresh`
      : `Resume Vision ${title} with the original providers and models for failed seats`
  const resumeRun = async () => {
    if (!canResume || pending || archiveBusy) return
    setPending(true)
    setError('')
    try {
      const { run } = await api.resumeVisionModeRun(id, workspaceId, resume.token)
      if (run?.workspaceId !== workspaceId || splitId(run.id).id !== id) throw new Error('Unexpected Vision run returned.')
      window.dispatchEvent(new CustomEvent('pyroh:vision-resumed', { detail: run }))
    } catch (cause) {
      setError(cause.message)
      setPending(false)
    }
  }
  const count = archiveIds.length
  const label = count
    ? `Archive all sessions in ${groupLabels[kind]} ${title} (${count}), including linked sessions in other workspaces`
    : `All sessions in ${groupLabels[kind]} ${title} are archived`

  return (
    <>
      <div className="sidebar__group-actions">
        {canResume && (
          <button
            type="button"
            className="sidebar__group-action sidebar__group-action--resume"
            title={resumeLabel}
            aria-label={resumeLabel}
            disabled={archiveBusy || pending}
            onClick={resumeRun}
          >
            {pending ? 'Resuming…' : 'Resume'}
          </button>
        )}
        <CopyButton text={reference} label={`Copy ${kind} id`} className="sidebar__group-action" />
        <button
          type="button"
          className="sidebar__group-action sidebar__group-action--delete"
          title={label}
          aria-label={label}
          disabled={pending || archiveBusy || !count || !onArchiveSessions}
          onClick={() => onArchiveSessions(archiveIds)}
        >
          <TrashIcon />
        </button>
      </div>
      {error && <p className="sidebar__resume-error hint hint--error" role="alert">{error}</p>}
    </>
  )
}

const SubagentList = ({ nodes, parentId, collapsedGroups, renderSessions, selection }) => {
  const [limit, setLimit] = useState(SUBAGENT_PAGE_SIZE)
  const [collapsedBranches, setCollapsedBranches] = useState(() => new Set())
  useEffect(() => {
    if (selection) setCollapsedBranches(previous => withoutIds(previous, selection))
  }, [selection])
  const toggleBranch = useCallback(id => {
    setCollapsedBranches(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  // Share one batch across the whole tree, in sidebar display order.
  let remaining = limit
  let loading = false
  const takeVisible = siblings => {
    const visible = []
    for (const node of siblings) {
      if (node.session && !remaining) {
        loading = true
        break
      }
      if (node.session) remaining -= 1
      const collapsed = node.session
        ? collapsedBranches.has(node.session.id)
        : collapsedGroups.has(node.collapseId)
      visible.push({
        ...node,
        hasChildren: node.children.length > 0,
        children: collapsed ? [] : takeVisible(node.children),
      })
      if (loading) break
    }
    return visible
  }
  const visible = takeVisible(nodes)

  useEffect(() => {
    if (!loading) return
    const frame = window.requestAnimationFrame(() => {
      setLimit(current => current + SUBAGENT_PAGE_SIZE)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [limit, loading])

  return (
    <>
      {renderSessions(visible, parentId, { collapsedBranches, toggleBranch })}
      {loading && (
        <div className="sidebar__show-more hint" role="status">
          Loading sub-agents…
        </div>
      )}
    </>
  )
}

const SessionsSidebar = ({
  devId,
  workspaces = [],
  workspace,
  providers,
  sessions = [],
  sessionsLoading = false,
  sessionsFailed = false,
  searchQuery = '',
  onSearchQueryChange,
  activeId,
  activeCouncilId,
  onOpenCouncil,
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
  onArchiveSessions,
  onAiArchiveSessions,
  aiArchiveBusy,
  archiveBusy,
  archiveNotice,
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
  onOpenKeypad,
  workspacePickerRef,
  workspaceShortcutRequest,
  onWorkspaceShortcutOpened,
  onOpenNotes,
  onOpenBriefing,
  onOpenRecording,
}) => {
  const epics = useSidebarEpics(workspace?.id, sessions)
  const hierarchy = useMemo(() => sidebarHierarchy(sessions, workspace?.id), [sessions, workspace?.id])
  const workspaceNames = useMemo(() => new Map(workspaces.map(item => [item.id, item.name])), [workspaces])
  const sessionsById = useMemo(() => new Map(sessions.map(item => [item.id, item])), [sessions])
  const { filteredSessions, shownSessions, hiddenArchived, sessionsToArchive, showMoreArchived } = useSidebarSessions({
    sessions,
    hierarchy,
    searchQuery,
    showArchived,
    workspaceId: workspace?.id,
    workspaceNames,
    activeId,
  })
  const topLevelCount = useMemo(() => sessions.filter(hierarchy.isRoot).length, [sessions, hierarchy])

  // Rows are memoized, so they get stable handlers that call the latest props.
  const handlers = useRef(null)
  handlers.current = { onSelect, onRename, onArchive, onPin }
  const rowHandlers = useMemo(() => ({
    onSelect: (...args) => handlers.current.onSelect(...args),
    onRename: (...args) => handlers.current.onRename(...args),
    onArchive: (...args) => handlers.current.onArchive(...args),
    onPin: (...args) => handlers.current.onPin(...args),
  }), [])

  const tree = useMemo(() => hierarchy.tree(shownSessions), [hierarchy, shownSessions])
  const topAgentIds = useMemo(() => {
    const ids = []
    const walk = (nodes) => {
      for (const node of nodes) {
        if (node.session) {
          if (node.children.length) ids.push(node.session.id)
          continue
        }
        walk(node.children)
      }
    }
    walk(tree)
    return ids
  }, [tree])

  const [collapsedGroups, toggleGroup, setCollapsedGroups] = useStoredIds(COLLAPSED_KEY)
  const [expandedSessions, toggleSession, setExpandedSessions] = useStoredIds(EXPANDED_SESSIONS_KEY)
  const [selection, setSelection] = useState(null)
  const revealed = useRef(null)

  // A selected brief moves under its member when the council opens. Reveal it
  // once per path so ordinary refreshes still respect manual collapses.
  useEffect(() => {
    if (!activeId) {
      revealed.current = null
      return
    }
    const path = findSelection(tree, activeId)
    if (!path) return
    const target = JSON.stringify([activeId, ...path.map(node => node.session?.id || node.collapseId)])
    if (revealed.current === target) return
    revealed.current = target
    const groups = path.filter(node => !node.session).map(node => node.collapseId)
    const ancestors = path.filter(node => node.session).map(node => node.session.id)
    setCollapsedGroups(current => withoutIds(current, groups))
    setSelection(ancestors)
    const [root] = ancestors
    if (root) setExpandedSessions(current => current.has(root) ? current : new Set([...current, root]))
  }, [activeId, tree, setCollapsedGroups, setExpandedSessions])

  const renderSessions = (nodes, parentId = null, branch = null) => {
    return nodes.map(node => {
      if (node.session) return renderSession(node, parentId, branch)
      const { collapseId, kind, id, children, count } = node
      const reference = getRunReference(kind, id) ?? id
      const title = groupTitle(node, epics)
      const collapsed = collapsedGroups.has(collapseId)
      const row = (
        <div className={`sidebar__session-group sidebar__session-group--${kind}${parentId ? ' sidebar__child-session' : ''}`}>
          <FoldDisplay isOpen={!collapsed} toggle={() => toggleGroup(collapseId)}>
            <GroupHeading
              kind={kind}
              id={id}
              reference={reference}
              title={title}
              count={count}
              activeCouncilId={activeCouncilId}
              onOpenCouncil={onOpenCouncil}
            />
            <GroupActions
              key={node.resume?.token}
              group={node}
              workspaceId={workspace?.id}
              reference={reference}
              title={title}
              archiveBusy={archiveBusy}
              onArchiveSessions={onArchiveSessions}
            />
            <FoldContent>
              {!collapsed && (
                <div className="sidebar__group-members">
                  {renderSessions(children, null, branch)}
                </div>
              )}
            </FoldContent>
          </FoldDisplay>
        </div>
      )
      if (kind === 'vision') return <DevScope key={collapseId} id="nbocrw8" state={{ group: id, collapsed, count }}>{row}</DevScope>
      if (kind === 'council') return <DevScope key={collapseId} id="78ulmpd" state={{ group: id, collapsed, count }}>{row}</DevScope>
      if (kind === 'epic') return <DevScope key={collapseId} id="s0li891" state={{ group: id, collapsed, count }}>{row}</DevScope>
      return <DevScope key={collapseId} id="8bh1xc3" state={{ group: id, kind, collapsed, count }}>{row}</DevScope>
    })
  }

  const renderSession = ({ session, children, subagentCount, hasChildren }, parentId, branch) => {
    const parent = sessionsById.get(session.parentSessionId || session.epicJob?.preparationSessionId)
    const parentWorkspaceId = parent?.workspaceId || session.parentWorkspaceId || session.epicJob?.executionWorkspaceId
    const waste = session.mode === 'token-waste' && session.sourceSessionId
    const childClasses = ['sidebar__child-session']
    if (session.sidebarSummarizerOf === parentId) childClasses.push('sidebar__child-session--summarizer')
    else if (waste) childClasses.push('sidebar__child-session--token-waste')
    const collapsible = hasChildren ?? children.length > 0
    const collapsed = collapsible && (branch
      ? branch.collapsedBranches.has(session.id)
      : !expandedSessions.has(session.id))
    return (
      <div
        key={session.id}
        className={parentId ? childClasses.join(' ') : undefined}
      >
        <SessionRow
          session={session}
          outsideWorkspace={session.workspaceId !== workspace?.id}
          workspaceName={workspaceNames.get(session.workspaceId)}
          parentName={parent?.name || session.parentSessionName || session.epicJob?.epicTitle}
          parentWorkspaceId={parentWorkspaceId}
          parentWorkspaceName={workspaceNames.get(parentWorkspaceId)}
          active={session.id === activeId}
          onSelect={rowHandlers.onSelect}
          onRename={rowHandlers.onRename}
          onArchive={rowHandlers.onArchive}
          archiveBusy={archiveBusy}
          onPin={rowHandlers.onPin}
          pinBusy={pinBusy}
          subagentCount={subagentCount}
          hasChildren={collapsible}
          collapsed={collapsed}
          onToggleCollapsed={branch?.toggleBranch ?? toggleSession}
        />
        {collapsible && !collapsed && (branch
          ? renderSessions(children, session.id, branch)
          : <SubagentList
              nodes={children}
              parentId={session.id}
              collapsedGroups={collapsedGroups}
              selection={selection?.[0] === session.id ? selection : null}
              renderSessions={renderSessions}
            />
        )}
      </div>
    )
  }

  const openTopCount = topAgentIds.filter((id) => expandedSessions.has(id)).length
  const allTopCollapsed = topAgentIds.length > 0 && openTopCount === 0

  const toggleTopAgents = () => {
    setExpandedSessions((prev) => {
      const next = new Set(prev)
      const anyOpen = topAgentIds.some((id) => prev.has(id))
      for (const id of topAgentIds) {
        if (anyOpen) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  const archiveOlder = () => {
    if (archiveBusy || !sessionsToArchive.length || !onArchiveSessions) return
    onArchiveSessions(sessionsToArchive.map(session => session.id))
  }

  const { id: workspaceId, machine } = splitId(workspace?.id)
  const loading = Boolean(workspace && sessionsLoading && !sessionsFailed)
  const showAiArchive = toolSettings.showAiArchiveButton && workspaceId && splitId(workspaceId).id !== 'w_system'
    && workspace.name !== '_system' && workspace.name !== `_system@${machine}`
  const archiveOlderTitle = sessionsToArchive.length
    ? `Archive ${sessionsToArchive.length} session${sessionsToArchive.length === 1 ? '' : 's'} from older runs, including linked sessions in other workspaces. Keep the ${LATEST_KEPT} latest unpinned top-level sessions and their children. Pinned sessions stay and do not count toward the limit.`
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
          onOpenKeypad={onOpenKeypad}
          onOpenNotes={onOpenNotes}
          onOpenBriefing={onOpenBriefing}
          onOpenRecording={onOpenRecording}
        />

        <WorkspaceSection
          workspaces={workspaces}
          workspacePickerRef={workspacePickerRef}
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
                <DevScope id="p3c8k1m" state={{ open: openTopCount, expand: allTopCollapsed }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    addClassName={`sidebar__collapse-all${allTopCollapsed ? ' sidebar__collapse-all--collapsed' : ''}`}
                    title={allTopCollapsed ? 'Expand all top agents' : 'Collapse all top agents'}
                    aria-label={allTopCollapsed ? 'Expand all top agents' : 'Collapse all top agents'}
                    aria-expanded={openTopCount > 0}
                    disabled={!topAgentIds.length}
                    onClick={toggleTopAgents}
                  >
                    <Icon d={ICONS.collapse} />
                  </Button>
                </DevScope>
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
                {showAiArchive && (
                  <Button
                    devId="j8t2m5a"
                    variant="secondary"
                    size="sm"
                    title="Archive completed requests, including recent ones. AI compares requests with answers and ignores optional suggestions. Pinned and active chats stay open. Only top-level chats in this workspace are reviewed."
                    aria-label="Archive sessions with AI"
                    loading={aiArchiveBusy}
                    disabled={archiveBusy || pinBusy}
                    onClick={onAiArchiveSessions}
                  >
                    <Icon d={ICONS.archive} /> AI
                  </Button>
                )}
                {sessions.length === 0 && (loading || sessionsFailed) ? (
                  <Badge size="small" variant="neutral">…</Badge>
                ) : (
                  <Tooltip placement="top-right">
                    <span tabIndex={0} aria-label={`${topLevelCount} top-level sessions / ${sessions.length} total sessions`}>
                      <Badge size="small" variant="neutral">{topLevelCount} / {sessions.length}</Badge>
                    </span>
                    <span>{topLevelCount} top-level sessions<br />{sessions.length} total sessions</span>
                  </Tooltip>
                )}
              </div>
            </div>
          </DevScope>
        </div>

        {archiveNotice && (
          <DevScope id="c3p6w5m">
            <p
              className={archiveNotice.success ? 'hint sidebar__notice' : 'hint hint--error sidebar__notice'}
              role={archiveNotice.success ? 'status' : 'alert'}
            >
              {archiveNotice.message}
            </p>
          </DevScope>
        )}

        {pinError && (
          <DevScope id="d8k4t2y">
            <p className="hint hint--error sidebar__error" role="alert">{pinError}</p>
          </DevScope>
        )}

        <DevScope id="h8l2q9r" state={{ count: filteredSessions.length }}>
          <div className="sidebar__list" aria-busy={loading}>
            {loading && <SessionListProgress label="Loading sessions" />}
            {!workspace && workspaces.length > 0 && (
              <DevScope id="e4b7d1t">
                <p className="hint sidebar__empty-hint">Select a workspace above to view sessions.</p>
              </DevScope>
            )}
            {workspace && sessionsFailed && (
              <p className="hint hint--error sidebar__error" role="status">
                {sessions.length ? 'Could not refresh sessions. This list may be out of date.' : 'Could not load sessions. Retrying…'}
              </p>
            )}
            {loading && !filteredSessions.length && (
              <p className="hint sidebar__empty-hint" role="status">Loading sessions…</p>
            )}
            {workspace && !sessionsLoading && !sessionsFailed && sessions.length === 0 && (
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
            {workspace && !sessionsLoading && !sessionsFailed && sessions.length > 0 && filteredSessions.length === 0 && (
              <DevScope id="y7k3c6n" state={{ search: Boolean(searchQuery) }}>
                <p className="hint sidebar__empty-hint">No sessions match &ldquo;{searchQuery}&rdquo;</p>
              </DevScope>
            )}
            {renderSessions(tree)}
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

export default memo(SessionsSidebar)
