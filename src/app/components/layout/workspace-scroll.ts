function scrollableShell() {
  const shell = document.querySelector<HTMLElement>('.app-shell');
  return shell &&
    shell.scrollHeight > shell.clientHeight &&
    ['auto', 'scroll', 'hidden'].includes(getComputedStyle(shell).overflowY)
    ? shell
    : null;
}

export function workspaceScrollTop() {
  return scrollableShell()?.scrollTop ?? scrollY;
}

export function scrollWorkspace(top: number) {
  const shell = scrollableShell();
  if (shell) shell.scrollTop = top;
  else if (scrollY !== top) {
    const root = document.scrollingElement;
    if (root && root.scrollHeight > root.clientHeight) root.scrollTop = top;
    else scrollTo(0, top);
  }
}

export function restoreWorkspaceOffset(target: HTMLElement, savedTop?: number) {
  const row = target.getBoundingClientRect();
  const headerBottom = document.querySelector('.app-header')?.getBoundingClientRect().bottom ?? 0;
  if (savedTop !== undefined && row.height > 0) {
    const top = Math.max(headerBottom, Math.min(savedTop, innerHeight - row.height));
    if (Math.abs(row.top - top) > 1) scrollWorkspace(workspaceScrollTop() + row.top - top);
  } else if (row.top < headerBottom || row.bottom > innerHeight) {
    target.scrollIntoView?.({ block: 'nearest' });
  }
}
