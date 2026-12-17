// 沿用 Herdr 的 mod.open 快捷键。布局中已有插件时，复用该实例和待发队列。
function find(node, test) {
  if (!node || test(node)) return node;
  for (const child of node.children ?? []) {
    const match = find(child, test);
    if (match) return match;
  }
}

export function toggleDock(root, run) {
  const dock = find(root, node => node.content?.mod === 'smart-notify');
  if (!dock?.id) return false;
  const panel = find(root, node => node.id === 'panel');
  const stack = find(panel, node => node.id === 'panel-body' && node.type === 'stack');
  if (!stack?.children?.includes(dock)) {
    run('layout.toggle', {id: dock.id});
  } else if (!panel.hidden && stack.active === dock.id) {
    run('layout.hide', {id: panel.id});
  } else {
    run('layout.select', {stack: stack.id, child: dock.id});
    run('layout.show', {id: panel.id});
  }
  return true;
}
