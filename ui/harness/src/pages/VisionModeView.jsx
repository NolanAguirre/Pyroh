import { Button, DevScope } from 'component-library'
import VisionMode from '../components/VisionMode'
import '../components/VisionMode.css'

const VisionModeView = ({ workspace, visionId, onSelectVision, onOpenSession, onBack }) => {
  return (
    <DevScope id="qv7m2ke" state={{ workspace: workspace?.id }}>
      <section className="vision-mode">
        <div className="vision-mode__row row"><h1>Vision mode</h1><Button variant="ghost" onClick={onBack} devId="h3x9wla">Close</Button></div>
        {workspace ? <VisionMode key={workspace.id} devId="z8k1fjt" workspace={workspace} visionId={visionId} onSelectVision={onSelectVision} onOpenSession={onOpenSession} /> : <DevScope id="u4n6pyd"><p>Select a workspace to run Vision mode.</p></DevScope>}
      </section>
    </DevScope>
  )
}

export default VisionModeView
