import CopyButton from '../../common/CopyButton'
import { getCardReference } from './cardReference'
import './CardReference.css'

const CardReference = ({ card }) => {
  const reference = getCardReference(card)
  if (!reference) return null
  return <div className="card-reference row"><span>{reference}</span><CopyButton text={reference} label={`Copy ${reference}`} className="card-reference__copy" /></div>
}

export default CardReference
