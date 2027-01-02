import { COMPACT_QUERY } from '../../useAppViewport'
import { cloneElement, useState } from 'react'
import { useWorkspaceId } from '../../common/workspaceApi'
import { splitId } from '../../common/serviceRoutes'
import { uiSettingsLabels } from '../../common/uiSettingsLabels'
import { Popup, Button, DevScope, FormSearch, TabsDisplay, TabList, Tab, TabPanel } from 'component-library'
import NewSessionForm from '../NewSessionForm'
import NewWorkspaceForm from '../NewWorkspaceForm'
import SetupSettings from '../SetupSettings'
import SpellcheckDictionary from '../SpellcheckDictionary'
import UiSettingsForm from '../UiSettingsForm'
import HotkeySettings from '../HotkeySettings'
import RemoteSettings from '../RemoteSettings'
import ModelSettings from '../ModelSettings'
import ProviderVisibilitySettings from '../ProviderVisibilitySettings'
import SessionDefaultsSettings from '../SessionDefaultsSettings'
import SidebarLayoutSettings, { resolveLayout } from './SidebarLayoutSettings'
import { ICONS, Icon } from './icons'

const MENU_PANEL_IDS = ['council', 'vision', 'diagrams', 'deployments', 'code-stats', 'usage', 'scheduler', 'file-watcher', 'memories', 'registry']
const GENERAL_SETTINGS_LABELS = Object.values(uiSettingsLabels)

const shouldFocusSearch = () => !window.matchMedia(COMPACT_QUERY).matches

const MENU_PANEL_DESCRIPTIONS = {
  deployments: 'See which commit was last deployed for each service and remote',
  council: 'Configure and run a council',
  vision: 'Run council-agreed implementation cycles toward the workspace vision',
  'code-stats': 'Inspect file sizes, line counts, and split candidates',
  usage: 'Subscription limits and API spending for configured accounts',
  scheduler: 'View scheduled jobs, upcoming runs, and failures',
  'file-watcher': 'Watch files, search their contents and run programs on change',
  memories: 'Browse and manage stored agent memories',
  registry: 'Configure modes, panels, and prompt automations',
}

const SettingsPanel = ({ title, hint, children }) => {
  return (
    <div className="ui-settings">
      <div className="ui-settings__header">
        <h2>{title}</h2>
        {hint && <p className="hint">{hint}</p>}
      </div>
      <div className="ui-settings__body">{children}</div>
    </div>
  )
}

const SidebarAction = ({ devId, action, menu, openDictionary, layoutSettings }) => {
  const { id, label, description, icon, title = label } = action
  const dictionaryTab = id === 'dictionary' && menu
  const content = id === 'sidebar-layout' ? <SidebarLayoutSettings {...layoutSettings} /> : action.content
  const closeAfterCreate = menu && (id === 'new-session' || id === 'new-workspace')
  const run = event => {
    if (dictionaryTab) return openDictionary()
    menu?.close()
    action.run?.(event)
  }
  const copy = (
    <>
      {icon && <Icon d={icon} />}
      {menu ? (
        <span className="sidebar__more-menu-copy">
          <span className="sidebar__more-menu-label">{label}</span>
          {description && <span className="sidebar__more-menu-desc" aria-hidden="true">{description}</span>}
        </span>
      ) : !icon && label}
    </>
  )
  if (action.href) {
    return (
      <DevScope id={devId}>
        <a className="button button--secondary button--sm" href={action.href} target="_blank"
          rel="noopener noreferrer" title={title} aria-label={label} onClick={run}>
          <span className="button__label">{copy}</span>
        </a>
      </DevScope>
    )
  }

  const opensPopup = content && !dictionaryTab
  const button = (
    <Button
      variant={action.primary || action.pressed ? 'primary' : 'secondary'}
      size="sm"
      devId={devId}
      addClassName={!menu && !icon ? 'sidebar__text-action' : undefined}
      title={title}
      aria-label={label}
      aria-pressed={action.pressed}
      aria-haspopup={opensPopup || action.dialog ? 'dialog' : undefined}
      disabled={action.disabled}
      onClick={opensPopup ? undefined : run}
    >
      {copy}
    </Button>
  )
  if (!opensPopup) return button
  return (
    <Popup devId={action.popupId} contentDevId={action.contentDevId} panelClassName={`${action.panelClass || 'ui-settings-panel'} sidebar__toolbar-popup`}
      showBack={Boolean(menu)} backDevId={action.backDevId} onCloseButton={menu?.close}>
      {closeAfterCreate ? cloneElement(content, {
        onCreated: result => {
          menu.close()
          content.props.onCreated?.(result)
        },
      }) : content}
      {button}
    </Popup>
  )
}

const actionViews = {
  notepad: { header: <SidebarAction devId="y8umja7" />, more: <SidebarAction devId="qun57dw" /> },
  briefing: { header: <SidebarAction devId="q909xhn" />, more: <SidebarAction devId="8u9jf70" /> },
  chat: { header: <SidebarAction devId="qdmu9nu" />, more: <SidebarAction devId="cygfbzt" /> },
  dictate: { header: <SidebarAction devId="12w6wr4" />, more: <SidebarAction devId="3v77twh" /> },
  'new-session': { header: <SidebarAction devId="2rtlkp1" />, more: <SidebarAction devId="d2jpse4" /> },
  dictionary: { header: <SidebarAction devId="u8wwfsj" />, more: <SidebarAction devId="5pduivf" /> },
  'new-workspace': { header: <SidebarAction devId="j21gqk3" />, more: <SidebarAction devId="7fg3ky2" /> },
  settings: { header: <SidebarAction devId="bluqdwk" />, more: <SidebarAction devId="devaehh" /> },
  'sidebar-layout': { header: <SidebarAction devId="au248c7" />, more: <SidebarAction devId="l4j9zaq" /> },
  hotkeys: { header: <SidebarAction devId="ky94lnp" />, more: <SidebarAction devId="1n2w4hk" /> },
  keypad: { header: <SidebarAction devId="mt78kre" />, more: <SidebarAction devId="13eseqk" /> },
  remotes: { header: <SidebarAction devId="5bjrpw5" />, more: <SidebarAction devId="57j82rb" /> },
  models: { header: <SidebarAction devId="4mscqxg" />, more: <SidebarAction devId="o8urdiq" /> },
  providers: { header: <SidebarAction devId="my0zv0j" />, more: <SidebarAction devId="w9g9jc9" /> },
  defaults: { header: <SidebarAction devId="3azel1z" />, more: <SidebarAction devId="4zhva1m" /> },
  setup: { header: <SidebarAction devId="32u7z96" />, more: <SidebarAction devId="4dj2m55" /> },
  'panel-council': { header: <SidebarAction devId="d658hlt" />, more: <SidebarAction devId="qagv3wi" /> },
  'panel-vision': { header: <SidebarAction devId="haa1v9j" />, more: <SidebarAction devId="2dwqhu1" /> },
  'panel-kanban': { header: <SidebarAction devId="5vn5ipq" />, more: <SidebarAction devId="mrtpf1s" /> },
  'panel-diagrams': { header: <SidebarAction devId="8me1qa1" />, more: <SidebarAction devId="lmy1u3j" /> },
  'panel-editor': { header: <SidebarAction devId="op8i8ac" />, more: <SidebarAction devId="4pmhlgv" /> },
  'panel-terminal': { header: <SidebarAction devId="8e8que3" />, more: <SidebarAction devId="umu0h9s" /> },
  'panel-git': { header: <SidebarAction devId="qxtdgv3" />, more: <SidebarAction devId="ayaiiw8" /> },
  'panel-deployments': { header: <SidebarAction devId="i7g62f8" />, more: <SidebarAction devId="e4zkcby" /> },
  'panel-code-stats': { header: <SidebarAction devId="y2yz122" />, more: <SidebarAction devId="rbvkwh3" /> },
  'panel-analytics': { header: <SidebarAction devId="s6p6ntu" />, more: <SidebarAction devId="xnae8fg" /> },
  'panel-usage': { header: <SidebarAction devId="mz37wks" />, more: <SidebarAction devId="5rfzp3n" /> },
  'panel-scheduler': { header: <SidebarAction devId="mm9rb2v" />, more: <SidebarAction devId="io4cqax" /> },
  'panel-file-watcher': { header: <SidebarAction devId="fwhead1" />, more: <SidebarAction devId="fwmore1" /> },
  'panel-memories': { header: <SidebarAction devId="9611inj" />, more: <SidebarAction devId="gsl2bee" /> },
  'panel-registry': { header: <SidebarAction devId="0a1vlog" />, more: <SidebarAction devId="k0e3rbr" /> },
}

// Plugin panels share a pair of IDs. The row scope identifies the panel.
const pluginViews = {
  header: <SidebarAction devId="dq0nhk1" />,
  more: <SidebarAction devId="0cxqk58" />,
}

const ActionView = props => {
  const { action, menu } = props
  const views = actionViews[action.id] ?? pluginViews
  return (
    <DevScope id="97sczi1" state={{ id: action.id, inMenu: Boolean(menu) }}>
      {cloneElement(menu ? views.more : views.header, props)}
    </DevScope>
  )
}

const MoreMenu = ({ popup, items, layoutSettings, workspace }) => {
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState(0)
  const needle = query.trim().toLowerCase()
  const visible = items
    .flatMap(action => {
      const { label, description, settingLabels } = action
      if (`${label} ${description || ''}`.toLowerCase().includes(needle)) return [action]
      const match = settingLabels?.find(name => name.toLowerCase().includes(needle))
      return match ? [{ ...action, description: match }] : []
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
  const hasDictionary = items.some(item => item.id === 'dictionary')

  return (
    <div className="sidebar__more-menu">
      <div className="sidebar__more-menu-header">
        <h2 className="sidebar__more-menu-title">Workspace &amp; Tools</h2>
        <p className="hint">Manage workspaces, global preferences, and auxiliary views.</p>
      </div>
      <TabsDisplay index={hasDictionary ? tab : 0} select={setTab}>
        <TabList>
          <Tab key="query" devId="q7x4k8p">Query</Tab>
          {hasDictionary && <Tab key="dictionary" devId="d6p8v2n">Dictionary</Tab>}
        </TabList>
        <TabPanel panelIndex={0}>
          <DevScope id="ae4qe37" state={{ filtering: Boolean(needle), empty: !visible.length }}>
            <div className="sidebar__more-menu-search">
              <DevScope id="c5i6yjq" state={{ filtering: Boolean(needle) }}>
                <FormSearch autoFocus={shouldFocusSearch()} aria-label="Filter tools" placeholder="Filter tools…"
                  field={{ value: query, onChange: event => setQuery(event.target.value) }} />
              </DevScope>
            </div>
            {visible.length ? (
              <div className="sidebar__more-menu-grid">
                {visible.map(action => (
                  <ActionView key={action.id} action={action} menu={popup} openDictionary={() => setTab(1)} layoutSettings={layoutSettings} />
                ))}
              </div>
            ) : (
              <DevScope id="3si2l2f">
                <p className="hint">{items.length ? 'No matches.' : 'All actions are in the header.'}</p>
              </DevScope>
            )}
          </DevScope>
        </TabPanel>
        <TabPanel panelIndex={1}>
          <SpellcheckDictionary key={workspace?.id} devId="33hfytz" autoFocus={shouldFocusSearch()} />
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
  hotkeySettings,
  onOpenKeypad,
  onOpenNotes,
  onOpenBriefing,
  onOpenRecording,
  settingsError,
  toolSettings,
  ...settings
}) => {
  const workspaceId = useWorkspaceId()
  const chatUrl = splitId(workspaceId).machine ? `/chat/chat?${new URLSearchParams({ workspace: workspaceId })}` : '/chat/chat'
  const panelActions = panels.map(panel => ({
    id: `panel-${panel.id}`,
    label: panel.label,
    title: panel.id === 'deployments' ? panel.label : panel.title || panel.label,
    description: MENU_PANEL_DESCRIPTIONS[panel.id] || panel.title,
    icon: ICONS[panel.icon],
    pressed: panel.placement === 'main' || panel.id === 'kanban' ? view === panel.id : undefined,
    disabled: panel.needsWorkspace && !workspace,
    run: () => onOpenPanel?.(panel.id),
  }))
  const menuPanels = MENU_PANEL_IDS.map(id => `panel-${id}`)
  const header = [
    {
      id: 'notepad', label: 'Notepad', description: 'Open your shared notes',
      icon: ICONS.notepad, run: onOpenNotes,
    },
    {
      id: 'briefing', label: 'Briefing', description: 'Review recent session activity',
      icon: 'M2 2h12v12H2zM4.5 4.5h7M4.5 7h7M4.5 9.5h3M4.5 12h5',
      dialog: true, run: onOpenBriefing,
    },
    {
      id: 'chat', label: 'Chat', description: 'Open chat in a new tab',
      icon: ICONS.chat, href: chatUrl,
    },
    {
      id: 'dictate', label: 'Dictate', description: 'Record and transcribe audio',
      icon: ICONS.microphone, dialog: true, run: onOpenRecording,
    },
    ...panelActions.filter(action => !menuPanels.includes(action.id)),
    { id: 'more', label: 'More' },
    {
      id: 'new-session', label: 'New session', title: 'Start a new session', description: 'Start a session in this workspace',
      icon: ICONS.session, primary: true, disabled: !workspace,
      popupId: 'hr6d3q8', contentDevId: 'pmnymgw', panelClass: 'new-session-panel new-session-panel--sidebar',
      content: <NewSessionForm devId="hr4q8c0" providers={providers} workspace={workspace} onCreated={onCreated} />,
    },
  ]
  const more = [
    {
      id: 'dictionary', label: 'Dictionary', description: 'Add or remove spellcheck words and phrases',
      icon: 'M8 4C6 2 3 2 1 3v10c2-1 5-1 7 1 2-2 5-2 7-1V3c-2-1-5-1-7 1v10',
      popupId: 'p5m2d9w', contentDevId: '37ujekl',
      content: (
        <SettingsPanel title="Dictionary">
          <SpellcheckDictionary key={workspace?.id} devId="33hfytz" autoFocus={shouldFocusSearch()} />
        </SettingsPanel>
      ),
    },
    {
      id: 'new-workspace', label: 'New workspace', title: 'Create a new workspace',
      description: 'Point a workspace at a project root directory', icon: ICONS.workspace,
      popupId: 'hr8v4j2', contentDevId: 'a7tqbgm', backDevId: 'p2w6n8c', panelClass: 'new-session-panel new-workspace-panel',
      content: <NewWorkspaceForm devId="hr0k6t2" onCreated={onWorkspaceCreated} />,
    },
    {
      id: 'settings', label: 'General settings', description: 'Appearance, audio, and defaults', icon: ICONS.settings,
      settingLabels: GENERAL_SETTINGS_LABELS,
      popupId: 'n7p3v6c', contentDevId: 'wmswth9', backDevId: 'q9m4t2h',
      content: <UiSettingsForm devId="b2x9t5h" {...settings} toolSettings={toolSettings} error={settingsError} />,
    },
    {
      id: 'sidebar-layout', label: 'Sidebar layout', description: 'Arrange actions in the header and More menu',
      popupId: 'f9q6b2s', contentDevId: 'h58ymyb', backDevId: 'w7c2n8m',
    },
    {
      id: 'hotkeys', label: 'Hotkeys', description: 'Key bindings for chat, panels, and navigation', icon: ICONS.hotkeys,
      popupId: 'hk3p8m2', contentDevId: '27inl17', backDevId: 'v6c1r8d',
      content: (
        <SettingsPanel title="Hotkeys" hint="Shortcuts are saved on disk.">
          <HotkeySettings devId="wbt9ktk" {...hotkeySettings} />
        </SettingsPanel>
      ),
    },
    {
      id: 'keypad', label: 'Keypad', description: 'Bind Keychron Q0 Max keys and dial to Harness actions',
      icon: 'M2 1.5h12v13H2zM5 4.5h.5M8 4.5h.5M11 4.5h.5M5 8h.5M8 8h.5M11 8v3.5M5 11.5h3.5',
      dialog: true, run: onOpenKeypad,
    },
    {
      id: 'remotes', label: 'Remotes', description: 'Other Pyroh instances this one can reach', icon: ICONS.remotes,
      popupId: 'rm6t4v9', contentDevId: 'rgww7p5', backDevId: 'n3k7w5s',
      content: (
        <SettingsPanel title="Remotes" hint="Only manual routes are saved on disk.">
          <DevScope id="snw3mkk"><RemoteSettings /></DevScope>
        </SettingsPanel>
      ),
    },
    {
      id: 'models', label: 'Modes and nodes', description: 'Model targets for modes and nodes', icon: ICONS.models,
      popupId: 'md5n9q2', contentDevId: '65zkp4o', backDevId: 'h8f2p6j',
      panelClass: 'ui-settings-panel ui-settings-panel--models',
      content: (
        <SettingsPanel title="Modes and nodes" hint="Saved for this workspace.">
          <DevScope id="qguhscm"><ModelSettings key={workspace?.id || 'global'} workspaceId={workspace?.id} /></DevScope>
        </SettingsPanel>
      ),
    },
    {
      id: 'providers', label: 'Providers', description: 'Choose which providers appear first when selecting a model',
      icon: 'M2 3h12M2 8h12M2 13h12M5 1.5v3M11 6.5v3M7 11.5v3',
      popupId: 'pv6h4t8', contentDevId: 'ti9exlf', backDevId: 'pv5r9w2',
      content: (
        <SettingsPanel title="Providers" hint="Turn a provider off to move it to More in this browser. You can still select it and its models. The current selection stays visible.">
          <ProviderVisibilitySettings />
        </SettingsPanel>
      ),
    },
    {
      id: 'defaults', label: 'New session defaults', description: 'Starting provider and model for new sessions', icon: ICONS.defaults,
      popupId: 'sd8w1c4', contentDevId: 'sjuzfab', backDevId: 't4y9b1m',
      content: (
        <SettingsPanel title="New session defaults" hint="Saved on disk.">
          <DevScope id="5nemsj0"><SessionDefaultsSettings /></DevScope>
        </SettingsPanel>
      ),
    },
    {
      id: 'setup', label: 'Setup', description: 'Environment files, defaults, and credentials', icon: ICONS.setup,
      popupId: 's4t8p2e', contentDevId: 'tvkw2k5', backDevId: 'c7d3x5a',
      content: (
        <SettingsPanel title="Setup" hint="Environment profile files are saved on disk.">
          <DevScope id="8mo190c"><SetupSettings /></DevScope>
        </SettingsPanel>
      ),
    },
    ...menuPanels.map(id => panelActions.find(action => action.id === id)).filter(Boolean),
  ]
  const actions = new Map([...header, ...more].map(action => [action.id, action]))
  const defaults = { header: header.map(action => action.id), more: more.map(action => action.id) }
  const layout = resolveLayout(defaults, toolSettings.sidebarLayout)
  const layoutSettings = { actions, defaults, toolSettings, settingsError }
  const available = ids => ids.map(id => actions.get(id)).filter(Boolean)

  return (
    <DevScope id="t8w3n6p">
      <div className="sidebar__header">
        <div className="sidebar__header-actions">
          {available(layout.header).map(action => action.id === 'more' ? (
            <Popup key="more" devId="m3k8p2w" backdropDevId="b7n4q1c" closeDevId="c5r9t2h"
              contentDevId="n6v1d8s" triggerDevId="t4y7f3a" panelClassName="sidebar__more-panel sidebar__toolbar-popup">
              <MoreMenu items={available(layout.more)} layoutSettings={layoutSettings} workspace={workspace} />
              <Button variant="secondary" size="sm" devId="2ruvim8" title="More" aria-label="More" addClassName="sidebar__text-action">More</Button>
            </Popup>
          ) : (
            <ActionView key={action.id} action={action} layoutSettings={layoutSettings} />
          ))}
        </div>
      </div>
    </DevScope>
  )
}

export default SidebarHeader
