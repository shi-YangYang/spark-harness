/** Extension styles are inserted by the client plugin; the application shell owns the theme. */
declare module '*.css' {
  const css: string
  export default css
}
