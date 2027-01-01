import { lazy, Suspense } from 'react'
import EditorView from './Editor/EditorView'
import TerminalView from './Terminal/TerminalView'
import GitView from './Git/GitView'
import AnalyticsView from './Analytics/AnalyticsView'
import CodeStatsView from './CodeStats/CodeStatsView'
import RegistryView from './Registry/RegistryView'
import MemoriesView from './Memories/MemoriesView'
import api from '../api'
import KanbanView from '../pages/KanbanView'
import CouncilView from '../pages/CouncilView'
import VisionModeView from '../pages/VisionModeView'
import UsageView from '../pages/UsageView'
import FileWatcherView from '../pages/FileWatcherView'
import SchedulerView from '../pages/SchedulerView'
import DeploymentsView from '../pages/DeploymentsView'

const DiagramsView = lazy(() => import('../pages/DiagramsView'))

// Panels come from the registry; `?view=` holds the open panel id.
export const EDITOR_PANEL = 'editor'
// Extra URL changes when a panel opens or closes.
export const PANEL_OPEN_PARAMS = { git: { file: null } }
export const PANEL_CLOSE_PARAMS = { terminal: { term: null }, git: { file: null } }

// Registry panel id -> component. Panels without an entry here are ignored.
export const createPanelComponents = ({
  workspaces,
  workspace,
  modes,
  workspaceId,
  visionId,
  onSelectVision,
  providers,
  file,
  term,
  onFileChange,
  onTermChange,
  onTerminalWorkspace,
  onSelectWorkspace,
  onOpenSession,
  onOpenFile,
  onCreated,
  closePanel,
  embedded,
  expandPanel,
  editorNavigationGuard,
}) => ({
  diagrams: () => {
    return (
      <Suspense fallback={<p className="hint">Loading diagrams…</p>}>
        <DiagramsView key={workspaceId} workspace={workspace} modes={modes} navigationGuard={editorNavigationGuard} onBack={() => closePanel('diagrams')} />
      </Suspense>
    )
  },
  council: () => {
    return <CouncilView workspace={workspace} onOpenSession={onOpenSession} onBack={() => closePanel('council')} />
  },
  vision: () => {
    return <VisionModeView workspace={workspace} visionId={visionId} onSelectVision={onSelectVision} onOpenSession={onOpenSession} onBack={() => closePanel('vision')} />
  },
  usage: () => {
    return <UsageView onBack={() => closePanel('usage')} />
  },
  scheduler: () => {
    return <SchedulerView onBack={() => closePanel('scheduler')} />
  },
  'file-watcher': () => {
    return <FileWatcherView onBack={() => closePanel('file-watcher')} />
  },
  deployments: () => {
    return <DeploymentsView key={workspaceId} workspace={workspace} onBack={() => closePanel('deployments')} />
  },
  kanban: () => {
    return <KanbanView devId="c2yy0pk" workspace={workspace} workspaces={workspaces} providers={providers} onCreated={onCreated} onOpenSession={onOpenSession} onBack={() => closePanel('kanban')} />
  },
  analytics: () => (
    <AnalyticsView
      devId="moxixrf"
      workspaces={workspaces}
      providers={providers}
      onBack={() => closePanel('analytics')}
      onOpenSession={(run) => onOpenSession(run.workspaceId || workspaceId, run.sessionId)}
    />
  ),
  editor: () => {
    return (
    <EditorView
      devId="7ix0b98"
      embedded={embedded}
      onFullPage={expandPanel}
      navigationGuard={editorNavigationGuard}
      workspaces={workspaces}
      workspace={workspace}
      workspaceId={workspaceId}
      file={file}
      onFileChange={onFileChange}
      onSelectWorkspace={onSelectWorkspace}
      onBack={() => closePanel('editor')}
    />
    )
  },
  terminal: () => {
    return (
    <TerminalView
      devId="5vznodc"
      embedded={embedded}
      onFullPage={expandPanel}
      workspaces={workspaces}
      workspace={workspace}
      workspaceId={workspaceId}
      term={term}
      onTermChange={onTermChange}
      onSelectWorkspace={onTerminalWorkspace}
      onBack={() => closePanel('terminal')}
    />
    )
  },
  git: () => {
    return (
    <GitView
      devId="6v4w7zs"
      embedded={embedded}
      onFullPage={expandPanel}
      workspaces={workspaces}
      workspace={workspace}
      workspaceId={workspaceId}
      file={file}
      onFileChange={onFileChange}
      onSelectWorkspace={onSelectWorkspace}
      onOpenFile={onOpenFile}
      onBack={() => closePanel('git')}
    />
    )
  },
  'code-stats': () => (
    <CodeStatsView
      devId="k3w8n5v"
      workspace={workspace}
      providers={providers}
      onCreated={onCreated}
      onClose={() => closePanel('code-stats')}
      onOpenFile={onOpenFile}
    />
  ),
  memories: () => (
    <MemoriesView
      devId="m5n8r3t"
      onBack={() => closePanel('memories')}
      onOpenSession={(sessionId) => api.getSession(sessionId).then(({ session }) => {
        onOpenSession(session.workspaceId, session.id)
      })}
    />
  ),
  registry: () => (
    <RegistryView
      devId="r6g3x9v"
      workspaces={workspaces}
      providers={providers}
      workspaceId={workspaceId}
      onBack={() => closePanel('registry')}
    />
  ),
})
