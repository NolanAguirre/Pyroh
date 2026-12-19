const FILTER = { vendorId: 0x3434, productId: 0x0800, usagePage: 0xff60, usage: 0x61 }
const REPORT_SIZE = 32
const TIMEOUT_MS = 2000
const GET_VERSION = 0x01
const SET_VALUE = 0x07
const GET_VALUE = 0x08
const SAVE = 0x09
const RGB_MATRIX = 3
const EFFECT = 2
const FIELDS = [
  [1, ['brightness']],
  [EFFECT, ['effect']],
  [3, ['speed']],
  [4, ['hue', 'saturation']]
]
const KEYS = FIELDS.flatMap(([, keys]) => keys)

const createKeypadLighting = async device => {
  let closing
  let cancelPending
  let initialEffect

  const close = () => {
    if (!closing) {
      cancelPending?.(new Error('Keypad connection closed'))
      closing = device.close()
    }
    return closing
  }

  const exchange = async (action, ...bytes) => {
    if (closing) throw new Error('Keypad connection closed')
    if (cancelPending) throw new Error('Keypad request already in progress')

    const report = new Uint8Array(REPORT_SIZE)
    report.set(bytes)
    let onInput
    let timer

    try {
      return await new Promise((resolve, reject) => {
        cancelPending = reject
        onInput = ({ reportId, data }) => {
          if (reportId !== 0 || data.byteLength !== REPORT_SIZE) return
          if (data.getUint8(0) === 0xff) {
            reject(new Error('Device did not handle the VIA command'))
            return
          }
          if (bytes.every((byte, index) => data.getUint8(index) === byte)) resolve(data)
        }

        device.addEventListener('inputreport', onInput)
        timer = setTimeout(() => reject(new Error('Timed out waiting for keypad reply')), TIMEOUT_MS)
        device.sendReport(0, report).catch(reject)
      })
    } catch (error) {
      throw new Error(`${action} failed (${error.message})`, { cause: error })
    } finally {
      clearTimeout(timer)
      device.removeEventListener('inputreport', onInput)
      cancelPending = undefined
    }
  }

  const read = async () => {
    const settings = {}
    for (const [field, keys] of FIELDS) {
      const reply = await exchange(`Read ${keys.join('/')}`, GET_VALUE, RGB_MATRIX, field)
      keys.forEach((key, index) => {
        settings[key] = reply.getUint8(3 + index)
      })
    }
    return settings
  }

  const save = async settings => {
    const desired = {}
    for (const key of KEYS) {
      const value = settings?.[key]
      if (!Number.isInteger(value) || value < 0 || value > 255) {
        throw new RangeError(`${key} must be an integer from 0 to 255`)
      }
      desired[key] = value
    }

    const current = await read()
    if (desired.effect !== current.effect) {
      const restoring = desired.effect === initialEffect && [23, 24].includes(initialEffect)
      if (current.effect > 24 || (desired.effect > 22 && !restoring)) {
        throw new RangeError(`Cannot switch keypad effect from ${current.effect} to ${desired.effect}`)
      }
    }

    for (const [field, keys] of FIELDS) {
      if (keys.every(key => desired[key] === current[key])) continue
      const name = keys.join('/')
      await exchange(`Set ${name}`, SET_VALUE, RGB_MATRIX, field, ...keys.map(key => desired[key]))
      // Keychron tracks only the last changed field until it is saved.
      await exchange(`Save ${name}`, SAVE, RGB_MATRIX)
    }

    const actual = await read()
    for (const key of KEYS) {
      if (actual[key] !== desired[key]) {
        throw new Error(`Keypad returned ${key} ${actual[key]} after saving ${desired[key]}`)
      }
    }
    return actual
  }

  if (!device.opened) {
    try {
      await device.open()
    } catch (cause) {
      const platform = navigator.userAgentData?.platform || navigator.platform || ''
      const help = /linux/i.test(platform)
        ? 'Check Linux hidraw permissions for the Q0 Max (3434:0800). A sandboxed browser package can also block USB access.'
        : 'Close other keypad configuration apps, reconnect the USB cable and try again.'
      throw new Error(`The browser found the Q0 Max but could not open its lighting interface. Key bindings use a separate connection. ${help}`, { cause })
    }
  }
  try {
    const version = await exchange('Read VIA version', GET_VERSION)
    const protocol = version.getUint16(1)
    if (protocol !== 12) throw new Error(`Keypad requires VIA v12, received v${protocol}`)
    const effect = await exchange('Read initial effect', GET_VALUE, RGB_MATRIX, EFFECT)
    initialEffect = effect.getUint8(3)
    return { device, read, save, close }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}

export const requestKeypadLighting = async () => {
  if (!navigator.hid) throw new Error('WebHID is unavailable in this browser')
  let devices
  try {
    devices = await navigator.hid.requestDevice({ filters: [FILTER] })
  } catch (error) {
    if (error.name === 'NotFoundError' || error.name === 'AbortError') return null
    throw error
  }
  if (!devices.length) return null
  // A single selection can return several interfaces. Only VIA carries lighting reports.
  const device = devices.find(candidate =>
    candidate.vendorId === FILTER.vendorId && candidate.productId === FILTER.productId &&
    candidate.collections.some(collection =>
      collection.usagePage === FILTER.usagePage && collection.usage === FILTER.usage
    )
  )
  if (!device) throw new Error('The browser did not expose the Q0 Max VIA interface. Connect the keypad in cable mode and try again.')
  return createKeypadLighting(device)
}
