export const getCardReference = (card) => Number.isInteger(card?.referenceNumber) && card.referenceNumber > 0
  ? `Harness ${card.referenceNumber}`
  : ''

export const getCardLabel = (card) => [getCardReference(card), card.title].filter(Boolean).join(' · ')
