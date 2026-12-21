export const time = (date: number) => new Date(date).toLocaleString('sv-SE', { hour12: false })
export const size = (n: number) => n < 1024 ? n + ' B' : n < 1024 * 1024
  ? (n / 1024).toFixed(1) + ' KB' : (n / 1024 / 1024).toFixed(2) + ' MB'
