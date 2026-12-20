// Host half of dsh-session-minimap.
// The feature is client-only: the browser half renders and drives the mini map
// from the conversation DOM. This empty Cordis plugin lets the Loader discover
// the package's dsh.client bundle and serve it to the web client.

export const name = 'dsh-session-minimap'

export function apply() {
  // Intentionally empty: no prompt section, tool, route, or state.
}
