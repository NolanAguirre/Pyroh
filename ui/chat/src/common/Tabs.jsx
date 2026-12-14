import { Button, DevScope } from 'component-library'

const Tabs = ({ devId, tabs, active, onSelect }) => {
  return (
    <DevScope id={devId} state={{ active }}>
      <nav className="row chatgpt__tabs" role="tablist">
        {tabs.map(tab => (
          <DevScope id="xsetql8" key={tab.id} state={{ tabId: tab.id, active: tab.id === active }}>
            <Button
              type="button"
              role="tab"
              aria-selected={tab.id === active}
              variant={tab.id === active ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
            </Button>
          </DevScope>
        ))}
      </nav>
    </DevScope>
  )
}

export default Tabs
