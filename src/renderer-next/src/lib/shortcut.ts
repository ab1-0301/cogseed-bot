export function shortcut(key: string) {
  return /Mac/i.test(navigator.platform) ? `⌘${key}` : `Ctrl+${key}`;
}
