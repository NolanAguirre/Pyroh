import { failure } from './errors.js'

export const createPairing = () => {
  const unavailable = () => {
    throw failure(410, 'Saved accounts are shared by this server. Reload to use them without pairing.', 'shared_accounts')
  }
  const disconnect = () => {
    throw failure(410, 'Device-only disconnect is no longer supported. Use account logout or removal for all devices.', 'shared_accounts')
  }
  return { create: unavailable, redeem: unavailable, disconnect }
}
