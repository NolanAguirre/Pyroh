import { DateTime } from 'luxon'

const parseInstant = value => {
  const date = DateTime.fromISO(value, { setZone: true })
  if (!date.isValid || !/(Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new Error('Use an ISO timestamp with an explicit UTC offset')
  }
  return date.toMillis()
}

const calendar = schedule => {
  const { type, time, zone, day, weekday } = schedule
  if (!zone || !DateTime.now().setZone(zone).isValid || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('Calendar jobs need a valid zone and HH:mm time')
  }
  const [hour, minute] = time.split(':').map(Number)
  const when = `${time} ${zone}`
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const monthly = type === 'monthly'
  const weekly = type === 'weekly'
  if (monthly && (!Number.isInteger(day) || day < 1 || day > 31)) {
    throw new Error('Monthly day must be 1 to 31')
  }
  if (weekly && (!Number.isInteger(weekday) || weekday < 1 || weekday > 7)) {
    throw new Error('Weekly weekday must be 1 (Monday) to 7 (Sunday)')
  }
  const unit = monthly ? 'month' : weekly ? 'week' : 'day'
  const label = monthly ? `Monthly on day ${day}` : weekly ? `Every ${weekdays[weekday - 1]}` : 'Daily'

  const find = (now, direction) => {
    let base = DateTime.fromMillis(now, { zone }).startOf(unit)
    // Skip missing days, including February 29 in a non-leap year.
    while (base.isValid) {
      if (!monthly || day <= base.daysInMonth) {
        const date = monthly ? base.set({ day }) : weekly ? base.plus({ days: weekday - 1 }) : base
        const local = date.set({ hour, minute })
        // Skip nonexistent spring times and choose the first instant of a repeated hour.
        if (local.hour === hour && local.minute === minute) {
          const instant = Math.min(...local.getPossibleOffsets().map(offset => offset.toMillis()))
          if (direction > 0 ? instant > now : instant <= now) return instant
        }
      }
      base = base.plus({ [unit]: direction })
    }
    throw new Error('Calendar date is out of range')
  }

  return { label: `${label} at ${when}`, latest: now => find(now, -1), next: now => find(now, 1) }
}

export const createSchedule = schedule => {
  if (schedule.type === 'once') {
    const at = parseInstant(schedule.at)
    return {
      label: `Once at ${schedule.at}`,
      latest: now => now >= at ? at : null,
      next: now => now < at ? at : null
    }
  }
  if (schedule.type === 'interval') {
    const anchor = parseInstant(schedule.start)
    const period = schedule.minutes * 60_000
    if (!Number.isSafeInteger(schedule.minutes) || schedule.minutes < 1 || !Number.isSafeInteger(period)) {
      throw new Error('Interval must be a positive number of whole minutes')
    }
    const latest = now => now < anchor ? null : anchor + Math.floor((now - anchor) / period) * period
    return {
      label: `Every ${schedule.minutes} min from ${schedule.start}`,
      latest,
      next: now => now < anchor ? anchor : latest(now) + period
    }
  }
  if (['daily', 'weekly', 'monthly'].includes(schedule.type)) return calendar(schedule)
  throw new Error('Unknown schedule type')
}
