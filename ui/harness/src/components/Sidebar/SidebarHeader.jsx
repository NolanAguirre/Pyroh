import { useState } from 'react'
import { useWorkspaceId } from '../../common/workspaceApi'
import { splitId } from '../../common/serviceRoutes'
import { Popup, Button, DevScope, FormSearch, TabsDisplay, TabList, Tab, TabPanel } from 'component-library'
import NewSessionForm from '../NewSessionForm'
import NewWorkspaceForm from '../NewWorkspaceForm'
import SetupSettings from '../SetupSettings'
import SpellcheckDictionary from '../SpellcheckDictionary'
import UiSettingsForm from '../UiSettingsForm'
import HotkeySettings from '../HotkeySettings'
import RemoteSettings from '../RemoteSettings'
import ModelSettings from '../ModelSettings'
import SessionDefaultsSettings from '../SessionDefaultsSettings'
import { ICONS, Icon } from './icons'

// Header buttons come from registry panels; these are their DevScope ids.
const PANEL_DEV_IDS = {
  editor: 'f2a6rat',
  terminal: 'gh4tt4y',
  git: '7vr4nuz',
  'code-stats': 'c7q2x9a',
  analytics: 'vqx75km',
  usage: 'f5dhw0q',
  scheduler: 'scheduler-menu',
  registry: 'r3g8x2k',
  memories: 'm7e4q2z',
  council: 'qu2zgmg',
  vision: 'e2r8vbc',
}

const MENU_PANEL_IDS = ['council', 'vision', 'code-stats', 'usage', 'scheduler', 'memories', 'registry']

const MENU_PANEL_DESCRIPTIONS = {
  council: 'Configure and run a council',
  vision: 'Run council-agreed implementation cycles toward the workspace vision',
  'code-stats': 'Inspect file sizes, line counts, and split candidates',
  usage: 'Subscription limits and API spending for configured accounts',
  scheduler: 'View scheduled jobs, upcoming runs, and failures',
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

const SettingsPanel = ({ title, hint, children }) => (
  <div className="ui-settings">
    <div className="ui-settings__header">
      <h2>{title}</h2>
      {hint ? <p className="hint">{hint}</p> : null}
    </div>
    <div className="ui-settings__body">{children}</div>
  </div>
)

const MenuPopup = ({ popupId, buttonId, backDevId, label, description, icon, onCloseButton, children }) => (
  <Popup devId={popupId} panelClassName="ui-settings-panel sidebar__toolbar-popup" showBack backDevId={backDevId} onCloseButton={onCloseButton}>
    {children}
    <Button variant="secondary" size="sm" devId={buttonId} title={label} aria-label={label}>
      <Icon d={icon} />
      <span className="sidebar__more-menu-copy">
        <span className="sidebar__more-menu-label">{label}</span>
        <span className="sidebar__more-menu-desc" aria-hidden="true">{description}</span>
      </span>
    </Button>
  </Popup>
)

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
  toolSettings,
  settingsError,
  hotkeySettings,
}) => {
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState(0)
  const needle = query.trim().toLowerCase()
  const shown = (label, description = '') => !needle || `${label} ${description}`.toLowerCase().includes(needle)
  const visible = new Set([
    ['New workspace', 'Point a workspace at a project root directory'],
    ['General settings', 'Appearance, audio, and defaults'],
    ['Dictionary', 'Add or remove spellcheck words and phrases'],
    ['Hotkeys', 'Key bindings for chat, panels, and navigation'],
    ['Remotes', 'Other Pyroh instances this one can reach'],
    ['Modes and nodes', 'Model targets for modes and nodes'],
    ['New session defaults', 'Starting provider and model for new sessions'],
    ['Setup', 'Environment files, defaults, and credentials'],
  ].filter(([label, description]) => shown(label, description)).map(([label]) => label))
  const menuPanels = MENU_PANEL_IDS
    .map((id) => panels.find((panel) => panel.id === id))
    .filter(Boolean)
    .filter((panel) => shown(panel.label, MENU_PANEL_DESCRIPTIONS[panel.id] || panel.title || ''))

  return (
    <div className="sidebar__more-menu">
      <div className="sidebar__more-menu-header">
        <h2 className="sidebar__more-menu-title">Workspace & Tools</h2>
        <p className="hint">Manage workspaces, global preferences, and auxiliary views.</p>
      </div>
      <TabsDisplay index={tab} select={setTab}>
        <TabList>
          <Tab devId="q7x4k8p">Query</Tab>
          <Tab devId="d6p8v2n">Dictionary</Tab>
        </TabList>
        <TabPanel panelIndex={0}>
          <DevScope id="ae4qe37" state={{ filtering: Boolean(needle), empty: !visible.size && !menuPanels.length }}>
          <div className="sidebar__more-menu-search">
            <DevScope id="c5i6yjq" state={{ filtering: Boolean(needle) }}>
              <FormSearch
                autoFocus
                aria-label="Filter tools"
                placeholder="Filter tools…"
                field={{ value: query, onChange: (event) => setQuery(event.target.value) }}
              />
            </DevScope>
          </div>
          {visible.size || menuPanels.length ? <div className="sidebar__more-menu-grid">
            {visible.has('Dictionary') ? (
              <Button variant="secondary" size="sm" devId="d7w5k9m" onClick={() => setTab(1)}>
                <Icon d="M8 4C6 2 3 2 1 3v10c2-1 5-1 7 1 2-2 5-2 7-1V3c-2-1-5-1-7 1v10" />
                <span className="sidebar__more-menu-copy">
                  <span className="sidebar__more-menu-label">Dictionary</span>
                  <span className="sidebar__more-menu-desc">Add or remove spellcheck words and phrases</span>
                </span>
              </Button>
            ) : null}
            {visible.has('New workspace') ? <Popup devId="hr8v4j2" panelClassName="new-session-panel new-workspace-panel sidebar__toolbar-popup" showBack backDevId="p2w6n8c" onCloseButton={popup?.close}>
              <NewWorkspaceForm devId="hr0k6t2" onCreated={onWorkspaceCreated} />
              <Button variant="secondary" size="sm" devId="hr2p9x5" title="Create a new workspace" aria-label="New workspace">
                <Icon d={ICONS.workspace} />
                <span className="sidebar__more-menu-copy">
                  <span className="sidebar__more-menu-label">New workspace</span>
                  <span className="sidebar__more-menu-desc" aria-hidden="true">Point a workspace at a project root directory</span>
                </span>
              </Button>
            </Popup> : null}
            {visible.has('General settings') ? <MenuPopup popupId="n7p3v6c" buttonId="k4m8q2w" backDevId="q9m4t2h" label="General settings" description="Appearance, audio, and defaults" icon={ICONS.settings} onCloseButton={popup?.close}>
              <UiSettingsForm
                devId="b2x9t5h"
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
                error={settingsError}
              />
            </MenuPopup> : null}
            {visible.has('Hotkeys') ? <MenuPopup popupId="hk3p8m2" buttonId="ajzjh8e" backDevId="v6c1r8d" label="Hotkeys" description="Key bindings for chat, panels, and navigation" icon={ICONS.hotkeys} onCloseButton={popup?.close}>
              <SettingsPanel title="Hotkeys" hint="Shortcuts are saved on disk.">
                <HotkeySettings devId="wbt9ktk" {...hotkeySettings} />
              </SettingsPanel>
            </MenuPopup> : null}
            {visible.has('Remotes') ? <MenuPopup popupId="rm6t4v9" buttonId="itk95lc" backDevId="n3k7w5s" label="Remotes" description="Other Pyroh instances this one can reach" icon={ICONS.remotes} onCloseButton={popup?.close}>
              <SettingsPanel title="Remotes" hint="Only manual routes are saved on disk.">
                <DevScope id="snw3mkk">
                  <RemoteSettings />
                </DevScope>
              </SettingsPanel>
            </MenuPopup> : null}
            {visible.has('Modes and nodes') ? <MenuPopup popupId="md5n9q2" buttonId="bbhg3a7" backDevId="h8f2p6j" label="Modes and nodes" description="Model targets for modes and nodes" icon={ICONS.models} onCloseButton={popup?.close}>
              <SettingsPanel title="Modes and nodes" hint="Saved for this workspace.">
                <DevScope id="qguhscm">
                  <ModelSettings key={workspace?.id || 'global'} workspaceId={workspace?.id} />
                </DevScope>
              </SettingsPanel>
            </MenuPopup> : null}
            {visible.has('New session defaults') ? <MenuPopup popupId="sd8w1c4" buttonId="xi7631b" backDevId="t4y9b1m" label="New session defaults" description="Starting provider and model for new sessions" icon={ICONS.defaults} onCloseButton={popup?.close}>
              <SettingsPanel title="New session defaults" hint="Saved on disk.">
                <DevScope id="5nemsj0">
                  <SessionDefaultsSettings />
                </DevScope>
              </SettingsPanel>
            </MenuPopup> : null}
            {visible.has('Setup') ? <Popup devId="s4t8p2e" panelClassName="ui-settings-panel sidebar__toolbar-popup" showBack backDevId="c7d3x5a" onCloseButton={popup?.close}>
              <div className="ui-settings">
                <div className="ui-settings__header">
                  <h2>Setup</h2>
                  <p className="hint">Environment profile files are saved on disk.</p>
                </div>
                <div className="ui-settings__body">
                  <DevScope id="8mo190c">
                    <SetupSettings />
                  </DevScope>
                </div>
              </div>
              <Button variant="secondary" size="sm" devId="3iwnq4x" title="Setup" aria-label="Setup">
                <Icon d={ICONS.setup} />
                <span className="sidebar__more-menu-copy">
                  <span className="sidebar__more-menu-label">Setup</span>
                  <span className="sidebar__more-menu-desc" aria-hidden="true">Environment files, defaults, and credentials</span>
                </span>
              </Button>
            </Popup> : null}
            {menuPanels.map((panel) => panelButton(panel, view, onOpenPanel, workspace, () => popup?.close(), { labeled: true }))}
          </div> : <DevScope id="3si2l2f"><p className="hint">No matches.</p></DevScope>}
          </DevScope>
        </TabPanel>
        <TabPanel panelIndex={1}>
          <SpellcheckDictionary key={workspace?.id} devId="33hfytz" />
        </TabPanel>
      </TabsDisplay>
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
  toolSettings,
  settingsError,
  hotkeySettings,
  onOpenNotes,
  onOpenBriefing,
  onOpenRecording,
}) => {
  const workspaceId = useWorkspaceId()
  const chatUrl = splitId(workspaceId).machine ? `/chat/chat?${new URLSearchParams({ workspace: workspaceId })}` : '/chat/chat'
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
        <DevScope id="c9h2p4m">
          <a className="button button--secondary button--sm" href={chatUrl} target="_blank" rel="noopener noreferrer" title="Chat" aria-label="Chat">
            <span className="button__label"><Icon d={ICONS.chat} /></span>
          </a>
        </DevScope>
        <Button variant="secondary" size="sm" devId="569gfn7" title="Dictate" aria-label="Dictate" aria-haspopup="dialog" onClick={onOpenRecording}>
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
            toolSettings={toolSettings}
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
