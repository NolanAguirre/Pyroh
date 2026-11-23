import { Button } from 'component-library'
import Council from '../components/Council'

const CouncilView = ({ workspace, onOpenSession, onBack }) => {
  return (
    <section className="council">
      <div className="council__row row"><h1>Council</h1><Button variant="ghost" onClick={onBack}>Close</Button></div>
      {workspace ? <Council key={workspace.id} workspace={workspace} onOpenSession={onOpenSession} /> : <p>Select a workspace to run a council.</p>}
    </section>
  )
}

export default CouncilView
