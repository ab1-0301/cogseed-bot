import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { useShellStore } from '@/stores/shell-store';

describe('App shell', () => {
  it('renders BOT roster, thread header, composer, and switches views cleanly', async () => {
    render(<App />);

    expect(await screen.findAllByText('行业研报助手')).not.toHaveLength(0);
    expect(screen.getByText('本机运维助手')).toBeInTheDocument();

    // Collapse & expand BOT roster sidebar on thread view
    fireEvent.click(screen.getByRole('button', { name: '收起侧栏' }));
    expect(screen.queryByRole('button', { name: '收起侧栏' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }));
    expect(screen.getByRole('button', { name: '收起侧栏' })).toBeVisible();

    for (const name of ['知识与资料', '自动化例程', '能力与连接', '设置']) {
      fireEvent.click(screen.getByRole('button', { name }));
      const heading = await screen.findByRole('heading', { name, level: 1 });
      expect(heading).toBeVisible();
    }

    fireEvent.click(screen.getAllByRole('button', { name: '外观与主题' })[0]!);
    expect(await screen.findByRole('button', { name: 'English' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(await screen.findByText('Live Typography Preview')).toBeVisible();

    fireEvent.click(screen.getAllByRole('button', { name: 'General & Background' })[0]!);
    expect(await screen.findByText('Background tray scheduling')).toBeVisible();
    expect(screen.getByText('renderer-next (React 19 + Vite + TS)')).toBeVisible();

    // Open Cmd+K command palette
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(await screen.findByPlaceholderText(/Switch BOT/)).toBeInTheDocument();
    expect(screen.getByText('Preferences')).toBeVisible();
    const result = within(screen.getByRole('dialog', { name: 'Command Palette' })).getAllByRole('button')[0]!;
    result.focus();
    fireEvent.keyDown(result, { key: 'n', metaKey: true, shiftKey: true });
    expect(useShellStore.getState().createBotModalOpen).toBe(false);
    fireEvent.keyDown(result, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens an assistant response in the Floating Artifact Canvas and saves insights to Knowledge with toast feedback', async () => {
    localStorage.setItem('cogseed_lang', 'zh');
    useShellStore.setState({ activeView: 'thread', sidebarCollapsed: false, inspectorOpen: false, previewArtifact: null, commandPaletteOpen: false });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(240);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);

    render(<App />);

    expect(await screen.findByText(/单线程融合时间线/)).toBeVisible();

    // Open assistant message in Floating Artifact Canvas
    fireEvent.click(screen.getAllByRole('button', { name: '画布预览' })[0]!);
    expect(await screen.findByText('产物画布')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '源码' }));
    expect(screen.getByRole('button', { name: '渲染视图' })).toBeVisible();

    // Layered Escape: 1st Escape exits Artifact Canvas, 2nd Escape closes Inspector
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useShellStore.getState().previewArtifact).toBeNull();
    expect(useShellStore.getState().inspectorOpen).toBe(true);
    // Nested Select inside CreateBotModal: Escape closes Select only, keeping Modal open
    fireEvent.keyDown(window, { key: 'n', metaKey: true, shiftKey: true });
    const dialog = await screen.findByRole('dialog');
    const runtimeSelect = within(dialog).getByRole('combobox', { name: '执行引擎' });
    fireEvent.click(runtimeSelect);
    expect(screen.getByRole('listbox')).toBeVisible();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('dialog')).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useShellStore.getState().inspectorOpen).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useShellStore.getState().inspectorOpen).toBe(false);

    // Save assistant message directly into Cognitive Knowledge and confirm toast
    fireEvent.click(screen.getByRole('button', { name: '存入知识' }));
    expect(await screen.findByText('已沉淀到认知知识库')).toBeVisible();

    // Switch to Knowledge and verify outer IconRail stays persistent while BOT roster hides
    fireEvent.click(screen.getByRole('button', { name: '知识与资料' }));
    expect(await screen.findByRole('heading', { name: '知识与资料', level: 1 })).toBeVisible();
    expect(screen.queryByPlaceholderText('筛选 BOT…')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'CogSeed' })).toBeVisible();

    // Zen Focus Mode (Cmd+Shift+F) hides IconRail & sidebar and exits cleanly on Escape
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true });
    expect(useShellStore.getState().zenMode).toBe(true);
    expect(screen.getByRole('button', { name: '退出专注' })).toBeVisible();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(useShellStore.getState().zenMode).toBe(false);

    vi.restoreAllMocks();
  });
});
