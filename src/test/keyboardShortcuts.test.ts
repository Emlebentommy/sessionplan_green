import { fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useKeyboardShortcuts, type LiveShortcutHandlers } from '@/hooks/useKeyboardShortcuts';
import {
  getAriaKeyShortcuts,
  getShortcutAltKeyLabels,
  getShortcutKeyLabels,
  isEditableTarget,
  isUntouchedTextField,
  SHORTCUTS,
  type ShortcutId,
} from '@/lib/keyboard-shortcuts';


const options = () => ({
  blockTypes: [],
  onAddBlock: vi.fn(), onAppendBlock: vi.fn(), onAddGroup: vi.fn(), onAddBreakout: vi.fn(),
  onAddBlockOfType: vi.fn(), onTogglePlayMode: vi.fn(), onOpenTool: vi.fn(),
  onFocusSessionTitle: vi.fn(), onFocusSessionDescription: vi.fn(),
  onOpenStartTime: vi.fn(), onOpenDate: vi.fn(), onOpenShare: vi.fn(), onOpenHistory: vi.fn(),
  dayIds: ['d1', 'd2'], onSelectDay: vi.fn(), onAddDay: vi.fn(),
  onUndo: vi.fn(), onRedo: vi.fn(), onShowHelp: vi.fn(),
});

type Options = ReturnType<typeof options>;
const blockType = { id: 'input', name: 'Input', color: '#000' };

const liveHandlers = (): { [K in keyof LiveShortcutHandlers]: ReturnType<typeof vi.fn> } => ({
  onNext: vi.fn(), onPrevious: vi.fn(), onExtend1: vi.fn(), onShorten1: vi.fn(), onExtend5: vi.fn(),
  onTogglePause: vi.fn(), onOpenJump: vi.fn(), onTogglePresenter: vi.fn(),
});
type LiveKey = `live.${keyof LiveShortcutHandlers}`;

/** How each registered shortcut is pressed and what it must call. The Record
 *  type makes a new registry entry fail to compile until it is covered here.
 *  Live Mode keys are pressed while Live Mode runs. */
const REGISTRY_CASES: Record<Exclude<ShortcutId, 'showHints'>, [KeyboardEventInit, keyof Options | LiveKey]> = {
  addBlock: [{ key: 'n', code: 'KeyN' }, 'onAddBlock'],
  appendBlock: [{ key: 'Enter', code: 'Enter' }, 'onAppendBlock'],
  addGroup: [{ key: 'g', code: 'KeyG' }, 'onAddGroup'],
  addBreakout: [{ key: 'b', code: 'KeyB' }, 'onAddBreakout'],
  addBlockOfType: [{ key: '1', code: 'Digit1' }, 'onAddBlockOfType'],
  focusTitle: [{ key: 't', code: 'KeyT' }, 'onFocusSessionTitle'],
  focusDescription: [{ key: 'd', code: 'KeyD' }, 'onFocusSessionDescription'],
  openDate: [{ key: 'D', code: 'KeyD', shiftKey: true }, 'onOpenDate'],
  openStartTime: [{ key: 'S', code: 'KeyS', shiftKey: true }, 'onOpenStartTime'],
  openShare: [{ key: 'C', code: 'KeyC', shiftKey: true }, 'onOpenShare'],
  openHistory: [{ key: 'V', code: 'KeyV', shiftKey: true }, 'onOpenHistory'],
  togglePlayMode: [{ key: ' ', code: 'Space' }, 'onTogglePlayMode'],
  openAddTool: [{ key: 'h', code: 'KeyH' }, 'onOpenTool'],
  openPeopleTool: [{ key: 'm', code: 'KeyM' }, 'onOpenTool'],
  openSetupTool: [{ key: 's', code: 'KeyS' }, 'onOpenTool'],
  selectDay: [{ key: '!', code: 'Digit1', shiftKey: true }, 'onSelectDay'],
  addDay: [{ key: 'T', code: 'KeyT', shiftKey: true }, 'onAddDay'],
  undo: [{ key: 'z', code: 'KeyZ', ctrlKey: true }, 'onUndo'],
  redo: [{ key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true }, 'onRedo'],
  showHelp: [{ key: '?', code: 'Minus', shiftKey: true }, 'onShowHelp'],
  liveNext: [{ key: 'ArrowRight', code: 'ArrowRight' }, 'live.onNext'],
  livePrevious: [{ key: 'ArrowLeft', code: 'ArrowLeft' }, 'live.onPrevious'],
  liveExtend1: [{ key: '+', code: 'BracketRight' }, 'live.onExtend1'],
  liveShorten1: [{ key: '-', code: 'Slash' }, 'live.onShorten1'],
  liveExtend5: [{ key: 'e', code: 'KeyE' }, 'live.onExtend5'],
  livePause: [{ key: 'p', code: 'KeyP' }, 'live.onTogglePause'],
  liveJump: [{ key: 'j', code: 'KeyJ' }, 'live.onOpenJump'],
  livePresenter: [{ key: 'f', code: 'KeyF' }, 'live.onTogglePresenter'],
};

describe('shortcut registry', () => {
  it.each(Object.entries(REGISTRY_CASES))('%s fires what the help dialog promises', (_id, [init, callback]) => {
    const live = liveHandlers();
    const callbacks = { ...options(), blockTypes: [blockType], live };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, init);
    const mock = callback.startsWith('live.')
      ? live[callback.slice(5) as keyof LiveShortcutHandlers]
      : callbacks[callback as keyof Options];
    expect(mock).toHaveBeenCalledOnce();
  });

  it('covers every entry except the Alt overlay, which has its own hook', () => {
    const covered = Object.keys(REGISTRY_CASES);
    expect(SHORTCUTS.map((shortcut) => shortcut.id).filter((id) => !covered.includes(id))).toEqual(['showHints']);
  });
});

describe('tooltips do not take the keyboard', () => {
  const addPopper = (html: string) => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-radix-popper-content-wrapper', '');
    wrapper.innerHTML = html;
    document.body.append(wrapper);
    return wrapper;
  };

  it('keeps shortcuts working while a tooltip is open', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const tooltip = addPopper('<div><span role="tooltip">Hint</span></div>');
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });
    expect(callbacks.onAddBlock).toHaveBeenCalledOnce();
    tooltip.remove();
  });

  it('still yields to a menu', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const menu = addPopper('<div role="menu"></div>');
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });
    expect(callbacks.onAddBlock).not.toHaveBeenCalled();
    menu.remove();
  });
});

describe('Alt chords', () => {
  const alt = (init: KeyboardEventInit) => ({ ...init, altKey: true });

  it('are ignored while the overlay is hidden', () => {
    const callbacks = { ...options(), isAltChordActive: () => false };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, alt({ key: 'n', code: 'KeyN' }));
    expect(callbacks.onAddBlock).not.toHaveBeenCalled();
  });

  it('fire the shown key while the overlay is up', () => {
    const callbacks = { ...options(), blockTypes: [blockType], isAltChordActive: () => true };
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(fireEvent.keyDown(window, alt({ key: 'n', code: 'KeyN' }))).toBe(false);
    fireEvent.keyDown(window, alt({ key: '1', code: 'Digit1' }));
    expect(callbacks.onAddBlock).toHaveBeenCalledOnce();
    expect(callbacks.onAddBlockOfType).toHaveBeenCalledWith('input');
  });

  it('read the physical key when Option turns the letter into a symbol', () => {
    const callbacks = { ...options(), isAltChordActive: () => true };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, alt({ key: 'Dead', code: 'KeyN' }));
    fireEvent.keyDown(window, alt({ key: '©', code: 'KeyG' }));
    expect(callbacks.onAddBlock).toHaveBeenCalledOnce();
    expect(callbacks.onAddGroup).toHaveBeenCalledOnce();
  });

  it.each([
    ['Space', { key: ' ', code: 'Space' }, 'onTogglePlayMode'],
    ['Option+Space', { key: ' ', code: 'Space' }, 'onTogglePlayMode'],
    ['Esc', { key: 'Escape', code: 'Escape' }, 'onOpenTool'],
    ['Shift', { key: 'S', code: 'KeyS', shiftKey: true }, 'onOpenStartTime'],
  ] as const)('leave %s to the operating system', (_name, init, callback) => {
    const callbacks = { ...options(), isAltChordActive: () => true };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, alt(init));
    expect(callbacks[callback]).not.toHaveBeenCalled();
  });
});

describe('with character keys switched off', () => {
  it('ignores single keys and Shift combinations', () => {
    const callbacks = { ...options(), characterKeysEnabled: false };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, { key: 'n', code: 'KeyN' });
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' });
    fireEvent.keyDown(window, { key: '?', code: 'Minus', shiftKey: true });
    fireEvent.keyDown(window, { key: 'C', code: 'KeyC', shiftKey: true });
    expect(callbacks.onAddBlock).not.toHaveBeenCalled();
    expect(callbacks.onTogglePlayMode).not.toHaveBeenCalled();
    expect(callbacks.onShowHelp).not.toHaveBeenCalled();
    expect(callbacks.onOpenShare).not.toHaveBeenCalled();
  });

  it('keeps undo, redo and leaving a text field', () => {
    const callbacks = { ...options(), characterKeysEnabled: false };
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', metaKey: true });
    fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true });
    expect(callbacks.onUndo).toHaveBeenCalledOnce();
    expect(callbacks.onRedo).toHaveBeenCalledOnce();

    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape' });
    expect(document.activeElement).not.toBe(input);
    input.remove();
  });
});

describe('Space belongs to the focused control', () => {
  it.each(['button', 'a', 'radio', 'button-role'])('does not start Live Mode from %s', (kind) => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const control = document.createElement(kind === 'a' ? 'a' : kind === 'button' ? 'button' : 'div');
    if (kind === 'a') control.setAttribute('href', '/');
    if (kind === 'radio' || kind === 'button-role') control.setAttribute('role', kind === 'radio' ? 'radio' : 'button');
    document.body.append(control);
    expect(fireEvent.keyDown(control, { key: ' ', code: 'Space' })).toBe(true);
    expect(callbacks.onTogglePlayMode).not.toHaveBeenCalled();
    control.remove();
  });

  it('keeps the global Space shortcut on the planner background', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(fireEvent.keyDown(window, { key: ' ', code: 'Space' })).toBe(false);
    expect(callbacks.onTogglePlayMode).toHaveBeenCalledOnce();
  });

  it('lets Space scroll when the toggle declines (a shared run is only stopped from the bar)', () => {
    const callbacks = { ...options(), onTogglePlayMode: vi.fn(() => false) };
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(fireEvent.keyDown(window, { key: ' ', code: 'Space' })).toBe(true);
    expect(callbacks.onTogglePlayMode).toHaveBeenCalledOnce();
  });

  it('respects keys already handled by another control or drag sensor', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
    expect(callbacks.onTogglePlayMode).not.toHaveBeenCalled();
  });
});

describe('text fields on cards (CardTextField)', () => {
  /** A card cell with a focusable preview (a link inside) and an empty editor, like CardTextField renders. */
  const mountCell = () => {
    const cell = document.createElement('div');
    cell.innerHTML = '<p data-inline-text="" role="textbox" tabindex="0">Notizen <a href="https://example.org">Link</a></p>'
      + '<textarea data-inline-text=""></textarea><button type="button">Aktionen</button>';
    document.body.append(cell);
    return {
      preview: cell.querySelector('p')!,
      link: cell.querySelector('a')!,
      editor: cell.querySelector('textarea')!,
      button: cell.querySelector('button')!,
      remove: () => cell.remove(),
    };
  };

  it('counts a focused preview and everything in it as a text field', () => {
    const { preview, link, editor, button, remove } = mountCell();
    expect(isEditableTarget(preview)).toBe(true);
    expect(isEditableTarget(link)).toBe(true);
    expect(isEditableTarget(editor)).toBe(true);
    expect(isEditableTarget(button)).toBe(false);
    remove();
  });

  it('Escape on a focused preview leaves the field and never closes the session; Space, Enter and letters do nothing', () => {
    const callbacks = options();
    const live = liveHandlers();
    renderHook(() => useKeyboardShortcuts({ ...callbacks, live }));
    const { preview, remove } = mountCell();
    preview.focus();
    expect(preview).toHaveFocus();
    fireEvent.keyDown(preview, { key: 'Escape', code: 'Escape' });
    expect(preview).not.toHaveFocus();

    preview.focus();
    fireEvent.keyDown(preview, { key: ' ', code: 'Space' });
    fireEvent.keyDown(preview, { key: 'Enter', code: 'Enter' });
    fireEvent.keyDown(preview, { key: 'n', code: 'KeyN' });
    fireEvent.keyDown(preview, { key: 'ArrowRight', code: 'ArrowRight' });
    expect(callbacks.onTogglePlayMode).not.toHaveBeenCalled();
    expect(callbacks.onAppendBlock).not.toHaveBeenCalled();
    expect(callbacks.onAddBlock).not.toHaveBeenCalled();
    expect(live.onNext).not.toHaveBeenCalled();
    remove();
  });

  it('Escape in an empty editor only blurs it; a second Escape outside does nothing (it never closes the session)', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const { editor, remove } = mountCell();
    editor.focus();
    fireEvent.keyDown(editor, { key: 'Escape', code: 'Escape' });
    expect(editor).not.toHaveFocus();
    expect(fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' })).toBe(true);
    for (const callback of Object.values(callbacks)) {
      if (typeof callback === 'function' && 'mock' in callback) expect(callback).not.toHaveBeenCalled();
    }
    remove();
  });

  it('runs the planner undo and redo from a focused field nothing was typed into, else leaves them to the field', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const { editor, remove } = mountCell();
    editor.setAttribute('data-untouched', '');
    expect(isUntouchedTextField(editor)).toBe(true);
    expect(fireEvent.keyDown(editor, { key: 'z', code: 'KeyZ', ctrlKey: true })).toBe(false);
    expect(callbacks.onUndo).toHaveBeenCalledOnce();
    fireEvent.keyDown(editor, { key: 'y', code: 'KeyY', ctrlKey: true });
    expect(callbacks.onRedo).toHaveBeenCalledOnce();
    // Other shortcuts stay off in the field.
    fireEvent.keyDown(editor, { key: 'n', code: 'KeyN' });
    expect(callbacks.onAddBlock).not.toHaveBeenCalled();

    editor.removeAttribute('data-untouched');
    expect(isUntouchedTextField(editor)).toBe(false);
    expect(fireEvent.keyDown(editor, { key: 'z', code: 'KeyZ', ctrlKey: true })).toBe(true);
    expect(callbacks.onUndo).toHaveBeenCalledOnce();
    remove();
  });
});

describe('Enter outside a field', () => {
  it('leaves Enter to a focused control, a text field and key repeat', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const button = document.createElement('button');
    const input = document.createElement('input');
    document.body.append(button, input);
    expect(fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'Enter', code: 'Enter', repeat: true })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'Enter', code: 'Enter', shiftKey: true })).toBe(true);
    expect(callbacks.onAppendBlock).not.toHaveBeenCalled();
    button.remove();
    input.remove();
  });
});

describe('day shortcuts', () => {
  const pressShiftDigit = (digit: number, target: Element | Window = window, key = String(digit)) =>
    fireEvent.keyDown(target, { key, code: `Digit${digit}`, shiftKey: true });

  it('Shift+digit selects the day at that position', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(pressShiftDigit(2)).toBe(false);
    expect(callbacks.onSelectDay).toHaveBeenCalledWith('d2');
  });

  it('goes by the physical key, whatever character the layout produces', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    pressShiftDigit(1, window, '!');
    expect(callbacks.onSelectDay).toHaveBeenCalledWith('d1');
  });

  it('ignores a day that does not exist', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(pressShiftDigit(3)).toBe(true);
    expect(callbacks.onSelectDay).not.toHaveBeenCalled();
  });

  it('does not add a block of that type instead', () => {
    const callbacks = { ...options(), blockTypes: [{ id: 'input', name: 'Input', color: '#000' }, { id: 'x', name: 'X', color: '#000' }] };
    renderHook(() => useKeyboardShortcuts(callbacks));
    pressShiftDigit(2);
    expect(callbacks.onAddBlockOfType).not.toHaveBeenCalled();
  });

  it('Shift+T adds a day, T still focuses the title', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    fireEvent.keyDown(window, { key: 'T', code: 'KeyT', shiftKey: true });
    expect(callbacks.onAddDay).toHaveBeenCalledOnce();
    expect(callbacks.onFocusSessionTitle).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 't', code: 'KeyT' });
    expect(callbacks.onAddDay).toHaveBeenCalledOnce();
    expect(callbacks.onFocusSessionTitle).toHaveBeenCalledOnce();
  });

  it('stays out of text fields', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const input = document.createElement('input');
    document.body.append(input);
    pressShiftDigit(2, input);
    fireEvent.keyDown(input, { key: 'T', code: 'KeyT', shiftKey: true });
    expect(callbacks.onSelectDay).not.toHaveBeenCalled();
    expect(callbacks.onAddDay).not.toHaveBeenCalled();
    input.remove();
  });
});

describe('Live Mode keys', () => {
  it('do nothing while Live Mode is off, and leave the page scrolling alone', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts({ ...callbacks, live: null }));
    expect(fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'ArrowRight', code: 'ArrowRight' })).toBe(true);
    expect(fireEvent.keyDown(window, { key: 'e', code: 'KeyE' })).toBe(true);
  });

  it('take PageDown / PageUp from a presenter clicker while live, also with character keys off', () => {
    const live = liveHandlers();
    renderHook(() => useKeyboardShortcuts({ ...options(), live, characterKeysEnabled: false }));
    expect(fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' })).toBe(false);
    expect(fireEvent.keyDown(window, { key: 'PageUp', code: 'PageUp' })).toBe(false);
    expect(live.onNext).toHaveBeenCalledOnce();
    expect(live.onPrevious).toHaveBeenCalledOnce();
    // Letters stay off with the setting.
    fireEvent.keyDown(window, { key: 'e', code: 'KeyE' });
    expect(live.onExtend5).not.toHaveBeenCalled();
  });

  it('read "+" by character, also when the layout needs Shift for it', () => {
    const live = liveHandlers();
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts({ ...callbacks, live }));
    fireEvent.keyDown(window, { key: '+', code: 'Equal', shiftKey: true });
    expect(live.onExtend1).toHaveBeenCalledOnce();
    expect(callbacks.onOpenStartTime).not.toHaveBeenCalled();
  });

  it('leave the arrows to controls that use them and to text fields', () => {
    const live = liveHandlers();
    renderHook(() => useKeyboardShortcuts({ ...options(), live }));
    const tab = document.createElement('button');
    tab.setAttribute('role', 'tab');
    const input = document.createElement('input');
    document.body.append(tab, input);
    expect(fireEvent.keyDown(tab, { key: 'ArrowRight', code: 'ArrowRight' })).toBe(true);
    expect(fireEvent.keyDown(input, { key: 'ArrowRight', code: 'ArrowRight' })).toBe(true);
    expect(live.onNext).not.toHaveBeenCalled();
    tab.remove();
    input.remove();
  });

  it('describe both keys of a step for people and assistive technology', () => {
    const t = (key: string) => key;
    expect(getShortcutKeyLabels('liveNext', t)).toEqual(['→']);
    expect(getShortcutAltKeyLabels('liveNext', t)).toEqual(['shortcuts.keys.pageDown']);
    expect(getAriaKeyShortcuts('liveNext')).toBe('ArrowRight PageDown');
    expect(getAriaKeyShortcuts('liveExtend1')).toBe('Plus');
    expect(getShortcutKeyLabels('liveShorten1', t)).toEqual(['−']);
  });
});

describe('the tool panels H / M / S (SIDEBAR_SPEC §7.3)', () => {
  it.each([
    ['h', 'KeyH', 'add'],
    ['m', 'KeyM', 'people'],
    ['s', 'KeyS', 'setup'],
  ] as const)('%s opens its tool', (key, code, tool) => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(fireEvent.keyDown(window, { key, code })).toBe(false);
    expect(callbacks.onOpenTool).toHaveBeenCalledWith(tool);
  });

  it('work in Live (the tools stay), and Shift+S stays the start time', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts({ ...callbacks, live: liveHandlers() }));
    fireEvent.keyDown(window, { key: 'm', code: 'KeyM' });
    fireEvent.keyDown(window, { key: 'S', code: 'KeyS', shiftKey: true });
    expect(callbacks.onOpenTool).toHaveBeenCalledWith('people');
    expect(callbacks.onOpenTool).toHaveBeenCalledOnce();
    expect(callbacks.onOpenStartTime).toHaveBeenCalledOnce();
  });

  it('do nothing in a field, with an overlay open, with the keys switched off or without tools (viewers)', () => {
    const callbacks = options();
    const { unmount } = renderHook(() => useKeyboardShortcuts(callbacks));
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'h', code: 'KeyH' });
    input.remove();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    document.body.append(dialog);
    fireEvent.keyDown(window, { key: 'h', code: 'KeyH' });
    dialog.remove();
    unmount();
    renderHook(() => useKeyboardShortcuts({ ...callbacks, characterKeysEnabled: false }));
    fireEvent.keyDown(window, { key: 'h', code: 'KeyH' });
    expect(callbacks.onOpenTool).not.toHaveBeenCalled();

    const viewer = { ...options(), onOpenTool: undefined };
    renderHook(() => useKeyboardShortcuts(viewer));
    expect(fireEvent.keyDown(window, { key: 'h', code: 'KeyH' })).toBe(true);
  });
});

describe('Escape never closes the session (SIDEBAR_SPEC §7.6)', () => {
  it('outside any field it does nothing and leaves the key to others', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    expect(fireEvent.keyDown(window, { key: 'Escape', code: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' })).toBe(true);
  });

  it('during an IME composition it does not even leave the field', () => {
    const callbacks = options();
    renderHook(() => useKeyboardShortcuts(callbacks));
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape', code: 'Escape', isComposing: true });
    expect(input).toHaveFocus();
    input.remove();
  });

  it('arrow keys in the tool bar or a panel list never reach the Live keys', () => {
    const live = liveHandlers();
    renderHook(() => useKeyboardShortcuts({ ...options(), live }));
    const toolbar = document.createElement('div');
    toolbar.setAttribute('role', 'toolbar');
    const button = document.createElement('button');
    toolbar.append(button);
    const list = document.createElement('ul');
    list.setAttribute('data-roving-list', '');
    const row = document.createElement('button');
    list.append(row);
    document.body.append(toolbar, list);
    fireEvent.keyDown(button, { key: 'ArrowRight', code: 'ArrowRight' });
    fireEvent.keyDown(row, { key: 'ArrowLeft', code: 'ArrowLeft' });
    expect(live.onNext).not.toHaveBeenCalled();
    expect(live.onPrevious).not.toHaveBeenCalled();
    toolbar.remove();
    list.remove();
  });
});
