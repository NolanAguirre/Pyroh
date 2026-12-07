import { Button, DevScope } from 'component-library'
import Council from '../components/Council'
import '../components/Council.css'

const CouncilView = ({ workspace, onOpenSession, onBack }) => {
  return (
    <DevScope id="op13qpj" state={{ workspace: workspace?.id }}>
      <section className="council">
        <div className="council__row row"><h1>Council</h1><Button variant="ghost" onClick={onBack} devId="dhhmb0j">Close</Button></div>
        {workspace ? <Council key={workspace.id} devId="bbobbt9" workspace={workspace} onOpenSession={onOpenSession} /> : <DevScope id="p384i6w"><p>Select a workspace to run a council.</p></DevScope>}
      </section>
    </DevScope>
  )
}

export default CouncilView
