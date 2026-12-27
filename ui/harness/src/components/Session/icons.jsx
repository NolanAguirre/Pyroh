export const ICONS = {
  arrowDown: 'M8 2.5v11M3 8.5l5 5 5-5',
  pause: 'M5.5 3.5v9M10.5 3.5v9',
  resume: 'M5 3.5v9l7-4.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  panel: 'M2.5 3h11v10h-11zM9.5 3v10',
  send: 'M2 2.5l12 5.5-12 5.5L4 8zM4 8h10',
  queue: 'M2.5 3.5h11M2.5 7.5h6M2.5 11.5h6M12 8v6M9 11h6',
  remove: 'M3 4.5h10M6 4.5v-2h4v2M4 4.5l.5 9h7l.5-9M6.5 7v4M9.5 7v4',
  read: 'M2 6h3l3-3v10l-3-3H2zM10.5 5.5a4 4 0 0 1 0 5M12.5 3.5a7 7 0 0 1 0 9',
  readFull: 'M2 2.5h8v11H2zM4 5h4M4 8h3M12 5.5a4 4 0 0 1 0 5M14 3.5a7 7 0 0 1 0 9',
  retry: 'M13 6a5 5 0 1 0 0 4M13 2.5V6H9.5',
  mic: 'M6 2.5h4v6.5h-4zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M5.5 14h5',
  chevronDown: 'M3.5 6L8 10.5 12.5 6',
  image: 'M2.5 3.5h11v9h-11zM5.1 6.2a.7.7 0 1 0 1.4 0a.7.7 0 1 0-1.4 0M2.5 10.2l2.7-2.3 2 1.7 1.6-1.5 4.2 3.1',
}

export const Icon = ({ d }) => {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}
