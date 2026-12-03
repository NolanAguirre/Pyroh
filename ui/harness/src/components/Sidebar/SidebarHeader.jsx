import { Popup, Button, DevScope } from 'component-library'
import NewSessionForm from '../NewSessionForm'
import NewWorkspaceForm from '../NewWorkspaceForm'
import SetupSettings from '../SetupSettings'
import UiSettingsForm from '../UiSettingsForm'
import { ICONS, Icon } from './icons'

// Header buttons come from registry panels; these are their DevScope ids.
const PANEL_DEV_IDS = {
  editor: 'f2a6rat',
  terminal: 'gh4tt4y',
  git: '7vr4nuz',
  'code-stats': 'c7q2x9a',
  analytics: 'vqx75km',
  usage: 'usage-nav',
  registry: 'r3g8x2k',
  memories: 'm7e4q2z',
}

// Workspace create, settings, setup, file breakdown, memories, and registry live in the more menu.
const MENU_PANEL_IDS = ['code-stats', 'memories', 'registry']

const MENU_PANEL_DESCRIPTIONS = {
  'code-stats': 'Inspect file sizes, line counts, and split candidates',
  memories: 'Browse and manage stored agent memories',
  registry: 'Configure modes, panels, and prompt automations',
}

const panelButton = (panel, view, onOpenPanel, workspace, after, { labeled } = {}) => {
  const toggle = panel.placement === 'main'
  const open = view === panel.id
  return (
    <Button
      key={panel.id}
      variant={toggle && open ? 'primary' : 'secondary'}
      size="sm"
      devId={PANEL_DEV_IDS[panel.id]}
      title={panel.title || panel.label}
      aria-label={panel.label}
      aria-pressed={toggle ? open : undefined}
      onClick={() => {
        after?.()
        onOpenPanel?.(panel.id)
      }}
      disabled={panel.needsWorkspace && !workspace}
    >
      {ICONS[panel.icon] ? <Icon d={ICONS[panel.icon]} /> : panel.label.slice(0, 2)}
      {labeled ? (
        <span className="sidebar__more-menu-copy">
          <span className="sidebar__more-menu-label">{panel.label}</span>
          {MENU_PANEL_DESCRIPTIONS[panel.id] ? <span className="sidebar__more-menu-desc" aria-hidden="true">{MENU_PANEL_DESCRIPTIONS[panel.id]}</span> : null}
        </span>
      ) : null}
    </Button>
  )
}

const MoreMenu = ({
  popup,
  panels,
  view,
  onOpenPanel,
  workspace,
  onWorkspaceCreated,
  transcriptFontSize,
  onTranscriptFontSize,
  maxSubagentDepth,
  onMaxSubagentDepth,
  ttsSpeed,
  onTtsSpeed,
  ttsMode,
  onTtsMode,
  ttsVoice,
  ttsSpeakerId,
  onTtsSelection,
  ttsSelectionSaving,
  audioAutoSubmit,
  onAudioAutoSubmit,
  audioAutoSubmitSaving,
  settingsError,
  hotkeySettings,
}) => {
  const menuPanels = MENU_PANEL_IDS
    .map((id) => panels.find((panel) => panel.id === id))
    .filter(Boolean)

  return (
    <div className="sidebar__more-menu">
      <div className="sidebar__more-menu-header">
        <h2 className="sidebar__more-menu-title">Workspace & Tools</h2>
        <p className="hint">Manage workspaces, global preferences, and auxiliary views.</p>
      </div>
      <div className="sidebar__more-menu-grid">
        <Popup devId="hr8v4j2" panelClassName="new-session-panel new-workspace-panel sidebar__toolbar-popup">
          <NewWorkspaceForm devId="hr0k6t2" onCreated={onWorkspaceCreated} />
          <Button variant="secondary" size="sm" devId="hr2p9x5" title="Create a new workspace" aria-label="New workspace">
            <Icon d={ICONS.workspace} />
            <span className="sidebar__more-menu-copy">
              <span className="sidebar__more-menu-label">New workspace</span>
              <span className="sidebar__more-menu-desc" aria-hidden="true">Point a workspace at a project root directory</span>
            </span>
          </Button>
        </Popup>
        <Popup devId="n7p3v6c" panelClassName="ui-settings-panel sidebar__toolbar-popup">
          <UiSettingsForm
            devId="b2x9t5h"
            workspaceId={workspace?.id}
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
            error={settingsError}
            hotkeySettings={hotkeySettings}
          />
          <Button variant="secondary" size="sm" devId="k4m8q2w" title="Settings" aria-label="Settings">
            <Icon d={ICONS.settings} />
            <span className="sidebar__more-menu-copy">
              <span className="sidebar__more-menu-label">Settings</span>
              <span className="sidebar__more-menu-desc" aria-hidden="true">Appearance, audio, hotkeys, remotes, and defaults</span>
            </span>
          </Button>
        </Popup>
        <Popup devId="s4t8p2e" panelClassName="ui-settings-panel sidebar__toolbar-popup">
          <div className="ui-settings">
            <div className="ui-settings__header">
              <h2>Setup</h2>
              <p className="hint">Environment profile files are saved on disk.</p>
            </div>
            <div className="ui-settings__body">
              <SetupSettings />
            </div>
          </div>
          <Button variant="secondary" size="sm" devId="setupsettings" title="Setup" aria-label="Setup">
            <Icon d={ICONS.setup} />
            <span className="sidebar__more-menu-copy">
              <span className="sidebar__more-menu-label">Setup</span>
              <span className="sidebar__more-menu-desc" aria-hidden="true">Environment files, defaults, and credentials</span>
            </span>
          </Button>
        </Popup>
        {menuPanels.map((panel) => panelButton(panel, view, onOpenPanel, workspace, () => popup?.close(), { labeled: true }))}
      </div>
    </div>
  )
}

const SidebarHeader = ({
  workspace,
  providers,
  panels,
  view,
  onOpenPanel,
  onWorkspaceCreated,
  onCreated,
  transcriptFontSize,
  onTranscriptFontSize,
  maxSubagentDepth,
  onMaxSubagentDepth,
  ttsSpeed,
  onTtsSpeed,
  ttsMode,
  onTtsMode,
  ttsVoice,
  ttsSpeakerId,
  onTtsSelection,
  ttsSelectionSaving,
  audioAutoSubmit,
  onAudioAutoSubmit,
  audioAutoSubmitSaving,
  settingsError,
  hotkeySettings,
  onOpenNotes,
  onOpenBriefing,
}) => {
  return (
  <DevScope id="t8w3n6p">
    <div className="sidebar__header">
      <div className="sidebar__header-actions">
        <Button variant="secondary" size="sm" devId="x6dy20f" title="Notepad" aria-label="Notepad" onClick={onOpenNotes}>
          <Icon d={ICONS.notepad} />
        </Button>
        <Button variant="secondary" size="sm" devId="b4r7f2g" title="Briefing" aria-label="Briefing" aria-haspopup="dialog" onClick={onOpenBriefing}>
          <Icon d="M2 2h12v12H2zM4.5 4.5h7M4.5 7h7M4.5 9.5h3M4.5 12h5" />
        </Button>
        <Button variant="secondary" size="sm" devId="c9h2p4m" title="ChatGPT" aria-label="ChatGPT" onClick={() => { window.open('/chatgpt/chat', '_blank', 'noopener,noreferrer') }}>
          <Icon d={ICONS.chat} />
        </Button>
        <Button variant="secondary" size="sm" devId="speech-command-nav" title="Speech commands" aria-label="Speech commands" onClick={() => { window.open('/chatgpt/chat?speech=commands', '_blank', 'noopener,noreferrer') }}>
          <Icon d={ICONS.microphone} />
        </Button>
        {panels.map((panel) => {
          if (MENU_PANEL_IDS.includes(panel.id)) return null
          // `main` panels toggle inside the layout; `page` panels replace it.
          if (panel.id === 'kanban') return (
            <Button key={panel.id} devId="8j9wmbj" variant={view === panel.id ? 'primary' : 'secondary'} size="sm"
              title={panel.title || panel.label} aria-label={panel.label} aria-pressed={view === panel.id}
              onClick={() => onOpenPanel?.(panel.id)}>
              <Icon d={ICONS.kanban} />
            </Button>
          )
          return panelButton(panel, view, onOpenPanel, workspace)
        })}
        <Popup
          devId="m3k8p2w"
          backdropDevId="b7n4q1c"
          closeDevId="c5r9t2h"
          contentDevId="n6v1d8s"
          triggerDevId="t4y7f3a"
          panelClassName="sidebar__more-panel sidebar__toolbar-popup"
        >
          <MoreMenu
            panels={panels}
            view={view}
            onOpenPanel={onOpenPanel}
            workspace={workspace}
            onWorkspaceCreated={onWorkspaceCreated}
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
            settingsError={settingsError}
            hotkeySettings={hotkeySettings}
          />
          <Button variant="secondary" size="sm" devId="w8e2j5k" title="More" aria-label="More">
            <Icon d={ICONS.more} />
          </Button>
        </Popup>
        <Popup devId="hr6d3q8" panelClassName="new-session-panel sidebar__toolbar-popup">
          <NewSessionForm
            devId="hr4q8c0"
            providers={providers}
            workspace={workspace}
            onCreated={onCreated}
          />
          <Button variant="primary" size="sm" disabled={!workspace} devId="hr4b7s1" title="Start a new session" aria-label="New session">
            <Icon d={ICONS.session} />
          </Button>
        </Popup>
      </div>
    </div>
  </DevScope>
  )
}

export default SidebarHeader
