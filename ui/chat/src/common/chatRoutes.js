import { at, splitId } from '../../../harness/src/common/serviceRoutes'
import { embedded } from './embeddedChat.js'

// Chat's account workspace IDs are separate from the Harness selection in a link.
export const chatMachine = embedded ? null : splitId(new URLSearchParams(window.location.search).get('workspace')).machine
export const chatBase = machine => machine ? at(machine, '/chat/api') : '/chat/api'
export const voiceBase = machine => machine ? at(machine, '/api/voice') : '/api/voice'
