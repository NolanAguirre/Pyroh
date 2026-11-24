import { Button } from 'component-library'

const Tabs = ({ tabs, active, onSelect }) => {
  return (
    <nav className="row chatgpt__tabs" role="tablist">
      {tabs.map(tab => (
        <Button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          variant={tab.id === active ? 'secondary' : 'ghost'}
          size="sm"
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </Button>
      ))}
    </nav>
  )
}

export default Tabs
