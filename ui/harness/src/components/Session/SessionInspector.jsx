import { Button, Tabs, TabList, Tab, TabPanel } from 'component-library'
import MetricsPanel from '../MetricsPanel'
import LogFold from '../LogFold'
import { Icon } from './icons'

const SessionInspector = ({ sessionId, session, runs, childSessions, isBusy, hasFailure, refreshKey, sideOpen, setSideOpen }) => {
  return (
    <aside
      id={`session-inspector-${session.id}`}
      aria-label="Session inspector"
      className={`session-view__side${sideOpen ? '' : ' session-view__side--collapsed'}`}
    >
      {sideOpen ? (
        <Tabs defaultIndex={0}>
          <TabList>
            <Tab>Metrics</Tab>
            <Tab>Daemon Log</Tab>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              addClassName="session-view__side-close"
              onClick={() => setSideOpen(false)}
              devId="hr4c8w2"
              title="Collapse inspector"
              aria-label="Collapse inspector"
            >
              <Icon d="M3 3l10 10M13 3L3 13" />
            </Button>
          </TabList>
          <TabPanel panelIndex={0}>
            <MetricsPanel devId="hr0s6k9" session={session} runs={runs} childSessions={childSessions} />
          </TabPanel>
          <TabPanel panelIndex={1}>
            <LogFold
              devId="hr4j2p8"
              sessionId={sessionId}
              logPath={session.logPath}
              refreshKey={refreshKey}
              active={isBusy}
              hasFailure={hasFailure}
            />
          </TabPanel>
        </Tabs>
      ) : (
        <button
          type="button"
          className="session-view__side-collapsed-btn"
          onClick={() => setSideOpen(true)}
          title="Expand inspector"
          aria-label="Expand inspector"
        >
          <span className="session-view__side-collapsed-text">Metrics</span>
        </button>
      )}
    </aside>
  )
}

export default SessionInspector
