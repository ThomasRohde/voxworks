// This never registers a system hotkey. Studio must have keyboard focus.
export function pairKey(e: KeyboardEvent) {
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.key !== 'F8' ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.altKey ||
    !document.hasFocus() ||
    document.querySelector('dialog[open]')
  )
    return false
  return !e
    .composedPath()
    .some(
      (node) =>
        node instanceof HTMLElement &&
        (node.isContentEditable ||
          node.matches('input,textarea,select,[role="textbox"],[role="combobox"],[role="searchbox"]')),
    )
}
