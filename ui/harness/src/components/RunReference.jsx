import { runReference } from 'prompt-triggers'
import CopyButton from '../common/CopyButton'
import { splitId } from '../common/serviceRoutes'
import './RunReference.css'

export const getRunReference = (kind, id) => {
  if ((kind !== 'vision' && kind !== 'council') || typeof id !== 'string') return null
  let rawId
  try {
    rawId = splitId(id).id
  } catch {
    return null
  }
  return runReference(kind, rawId)
}

const RunReference = ({ kind, id }) => {
  const reference = getRunReference(kind, id)
  if (!reference) return id

  return (
    <span className="run-reference">
      {reference}
      <CopyButton text={reference} label={`Copy ${kind} run ID`} className="run-reference__copy" />
    </span>
  )
}

export default RunReference
