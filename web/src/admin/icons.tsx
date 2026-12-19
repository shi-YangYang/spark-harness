const paths = {
  package: 'M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5',
  users: 'M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a4 4 0 0 1 0 7.5 M19 14a5 5 0 0 1 3 4.6V20',
  shield: 'M12 2c3 2 6 3 9 3.5v6c0 5-5 9-9 10.5-4-1.5-9-5.5-9-10.5v-6C6 5 9 4 12 2z M8.5 12l2.5 2.5 5-5',
  clock: 'M4 10a8.5 8.5 0 1 1 1 6 M4 5v5h5 M12 7.5V12l3 2',
  logout: 'M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5 M10 12h11m-4-4 4 4-4 4',
  key: 'M21 8a5 5 0 0 1-6.7 4.7L11 16H8v3H5v2H2v-4l9.3-9.3A5 5 0 0 1 21 8z M16.5 7h.5',
  person: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 20v-1a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v1',
  refresh: 'M20 9a8.5 8.5 0 0 0-15-2 M20 4v5h-5 M4 15a8.5 8.5 0 0 0 15 2 M4 20v-5h5',
  plus: 'M12 5v14 M5 12h14',
  right: 'm9 6 6 6-6 6',
  left: 'm15 6-6 6 6 6',
  down: 'm6 9 6 6 6-6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  external: 'M8 16 20 4M11 4h9v9M8 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z M15.5 15.5 21 21',
  check: 'm4 12 5 5L20 6',
  close: 'M6 6l12 12 M18 6 6 18',
  info: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0 M12 11v5 M12 7.5v.3',
  broadcast: 'M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M7.6 7.5a6.3 6.3 0 0 0 0 9 M16.4 7.5a6.3 6.3 0 0 1 0 9 M5 4.7a10 10 0 0 0 0 14.6 M19 4.7a10 10 0 0 1 0 14.6',
  upload: 'M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3 M12 15V3m-5 5 5-5 5 5',
  download: 'M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3 M12 3v12m-5-5 5 5 5-5',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1.2 13a2 2 0 0 0 2 2h7.6a2 2 0 0 0 2-2L19 6 M10 10v7 M14 10v7',
  edit: 'M14 5 19 10 M4 20l5-1L21 7a1.8 1.8 0 0 0 0-2.5L19.5 3A1.8 1.8 0 0 0 17 3L5 15z',
  copy: 'M11 9h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z M5 15a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2',
  building: 'M2 21h20 M5 21V4a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v17 M15 10h4a1 1 0 0 1 1 1v10 M9 21v-5h2v5 M9 7h2 M9 11h2',
}
export type SymbolName = keyof typeof paths

export function Icon({ name, size = 18 }: { name: SymbolName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}
