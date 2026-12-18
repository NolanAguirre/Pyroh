import { createContext, useContext } from 'react'

export const ConversationContext = createContext(false)
export const useConversationActive = () => useContext(ConversationContext)
