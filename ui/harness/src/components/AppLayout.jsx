import { useEffect, useState } from 'react'
import {
  Badge,
  DevScope,
  SplitPane,
  Tab,
  TabList,
  TabsDisplay,
  useMediaQuery,
} from 'component-library'

export const MOBILE_SESSIONS = 0
export const MOBILE_CHAT = 1
export const MOBILE_JOBS = 2

const SIDEBAR_MIN = 260
const JOBS_MIN = 200
const JOBS_COLLAPSED = 38
const MAIN_MIN = 480
const HANDLE_WIDTH = 5

const mobilePaneClass = visible => `app__mobile-pane${visible ? '' : ' app__mobile-pane--hidden'}`

export const MobileLayout = ({ pane, onPane, sidebar, main, jobs, runningCount, jobsLabel = 'Jobs' }) => {
  const split = useMediaQuery('(min-width: 52rem)')
  const current = split && pane === MOBILE_SESSIONS ? MOBILE_CHAT : pane
  return (
  <DevScope id="m4q8z2t" state={{ pane }}>
    <div className={`app app--mobile${split ? ' app--tablet' : ''}`}>
      <div className={`${mobilePaneClass(split || current === MOBILE_SESSIONS)} app__mobile-pane--sessions`}>
        {sidebar}
      </div>
      <div className={mobilePaneClass(current === MOBILE_CHAT)}>
        {main}
      </div>
      <div className={mobilePaneClass(current === MOBILE_JOBS)}>
        {jobs}
      </div>
      <nav className="app__mobile-nav" aria-label="Workspace views">
        <TabsDisplay index={current} select={onPane}>
          <TabList>
            {!split && <Tab tabIndex={MOBILE_SESSIONS}>Sessions</Tab>}
            <Tab tabIndex={MOBILE_CHAT}>Chat</Tab>
            <Tab tabIndex={MOBILE_JOBS}>
              {jobsLabel}
              {runningCount > 0 && <Badge size="small" variant="info" count={runningCount} />}
            </Tab>
          </TabList>
        </TabsDisplay>
      </nav>
    </div>
  </DevScope>
  )
}

const useViewportWidth = () => {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return width
}

export const DesktopLayout = ({ sidebar, main, jobs, jobsCollapsed }) => {
  const width = useViewportWidth()
  // Leave room for the center pane even when both panels have large saved widths.
  const panelSpace = Math.max(SIDEBAR_MIN + JOBS_MIN, width - MAIN_MIN - 2 * HANDLE_WIDTH)
  const spare = panelSpace - SIDEBAR_MIN - JOBS_MIN
  const sidebarMaxSize = Math.min(500, SIDEBAR_MIN + Math.floor(spare / 2))
  const jobsMaxSize = Math.min(Math.round(width * 0.5), panelSpace - sidebarMaxSize)
  const collapsedMaxSize = Math.min(500, Math.max(SIDEBAR_MIN, width - MAIN_MIN - JOBS_COLLAPSED - HANDLE_WIDTH))
  return (
  <div className="app">
    <SplitPane
      direction="horizontal"
      defaultSize={320}
      minSize={SIDEBAR_MIN}
      maxSize={jobsCollapsed ? collapsedMaxSize : sidebarMaxSize}
      storageKey="harness.sidebar.width"
      devId="w1n6c4y"
    >
      {sidebar}
      <div className="app__content">
        <SplitPane
          className="app__jobs-split"
          direction="horizontal"
          primary="second"
          defaultSize={280}
          minSize={JOBS_MIN}
          maxSize={jobsMaxSize}
          fixedSize={jobsCollapsed ? JOBS_COLLAPSED : null}
          storageKey="harness.jobs.width"
          devId="hr8j5p1"
        >
          {main}
          {jobs}
        </SplitPane>
      </div>
    </SplitPane>
  </div>
  )
}
