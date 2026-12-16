import { kanbanId } from 'prompt-triggers'
import CopyButton from '../../common/CopyButton'
import { getCardReference } from './cardLabels'
import './CardReference.css'

const CardReference = ({ card }) => {
  const reference = getCardReference(card)
  if (!reference) return null
  return <div className="card-reference row"><span>{reference}</span><CopyButton text={kanbanId(card.id) ?? reference} label={`Copy ${reference}`} className="card-reference__copy" /></div>
}

export default CardReference
