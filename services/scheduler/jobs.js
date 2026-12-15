const HISTORICAL_TRANSFER_PRICING_PROGRAM = process.env.HISTORICAL_TRANSFER_PRICING_PROGRAM

// Keep IDs stable. Programs run directly without a shell, and arguments are visible in the UI.
// Use args: ['--fail', '--silent', '--show-error', url] with program: 'curl' for HTTP.
// Other schedules:
//   { type: 'once', at: '2027-01-01T12:00:00Z' }
//   { type: 'interval', start: '2027-01-01T12:00:00Z', minutes: 120 }
//   { type: 'daily', time: '06:00', zone: 'America/Chicago' }
//   { type: 'weekly', weekday: 1, time: '06:00', zone: 'America/Chicago' }
export const jobs = [
  {
    id: 'historical-transfer-pricing',
    name: 'Historical transfer pricing',
    description: 'Start the historical transfer pricing rehearsal on the 29th of each month that has one.',
    schedule: { type: 'monthly', day: 29, time: '09:00', zone: 'America/Chicago' },
    program: './scripts/historical-transfer-pricing',
    enabled: Boolean(HISTORICAL_TRANSFER_PRICING_PROGRAM),
    disabledReason: 'Set HISTORICAL_TRANSFER_PRICING_PROGRAM to the executable that starts the rehearsal.'
  }
]
