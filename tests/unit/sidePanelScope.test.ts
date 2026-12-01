import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSidePanelTabScope } from '@/lib/sidepanel/tabScope';

const makeTab = (id: number, url?: string): Browser.tabs.Tab => ({
  id,
  index: 0,
  highlighted: false,
  active: true,
  pinned: false,
  incognito: false,
  windowId: 0,
  frozen: false,
  selected: false,
  discarded: false,
  autoDiscardable: true,
  groupId: -1,
  lastAccessed: 0,
  url,
});

describe('initSidePanelTabScope', () => {
  let setPanelBehavior: ReturnType<typeof vi.fn>;
  let setOptions: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    setPanelBehavior = vi.fn(async () => {});
    setOptions = vi.fn(async () => {});
    fakeBrowser.sidePanel.setPanelBehavior = setPanelBehavior as typeof fakeBrowser.sidePanel.setPanelBehavior;
    fakeBrowser.sidePanel.setOptions = setOptions as typeof fakeBrowser.sidePanel.setOptions;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fakeBrowser.reset();
  });

  it('enables opening on action click and disables the global default side panel at startup', async () => {
    await initSidePanelTabScope(fakeBrowser);

    expect(setPanelBehavior).toHaveBeenCalledWith({ openPanelOnActionClick: true });
    expect(setOptions).toHaveBeenCalledWith({ enabled: false });
  });

  it('backfills existing tabs on startup: enables video tabs and disables non-video and undefined-url tabs', async () => {
    const bvTab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/video/BV1xx411c7mD/' });
    const avTab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/video/av170001?p=2' });
    const listTab = await fakeBrowser.tabs.create({
      url: 'https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD&p=1',
    });
    const homeTab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/' });
    const unknownTab = await fakeBrowser.tabs.create({ url: undefined });

    await initSidePanelTabScope(fakeBrowser);

    expect(setOptions).toHaveBeenCalledWith({ tabId: bvTab.id, path: 'sidepanel.html', enabled: true });
    expect(setOptions).toHaveBeenCalledWith({ tabId: avTab.id, path: 'sidepanel.html', enabled: true });
    expect(setOptions).toHaveBeenCalledWith({ tabId: listTab.id, path: 'sidepanel.html', enabled: true });
    expect(setOptions).toHaveBeenCalledWith({ tabId: homeTab.id, enabled: false });
    expect(setOptions).toHaveBeenCalledWith({ tabId: unknownTab.id, enabled: false });
  });

  it('updates tab scope on SPA navigation between non-video and video Bilibili pages', async () => {
    const tab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/' });
    await initSidePanelTabScope(fakeBrowser);
    setOptions.mockClear();

    await fakeBrowser.tabs.update(tab.id, { url: 'https://www.bilibili.com/video/BV1xx411c7mD/' });
    expect(setOptions).toHaveBeenLastCalledWith({ tabId: tab.id, path: 'sidepanel.html', enabled: true });

    await fakeBrowser.tabs.update(tab.id, { url: 'https://www.bilibili.com/opus/12345' });
    expect(setOptions).toHaveBeenLastCalledWith({ tabId: tab.id, enabled: false });
  });

  it('disables tab scope on cross-origin navigation when changeInfo only has status and tab.url is undefined', async () => {
    const tab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/video/BV1xx411c7mD/' });
    await initSidePanelTabScope(fakeBrowser);
    setOptions.mockClear();

    await fakeBrowser.tabs.onUpdated.trigger(
      tab.id!,
      { status: 'loading' },
      { ...tab, url: undefined, status: 'loading' },
    );
    expect(setOptions).toHaveBeenCalledWith({ tabId: tab.id, enabled: false });

    setOptions.mockClear();
    await fakeBrowser.tabs.onUpdated.trigger(
      tab.id!,
      { status: 'complete' },
      { ...tab, url: undefined, status: 'complete' },
    );
    expect(setOptions).toHaveBeenCalledWith({ tabId: tab.id, enabled: false });
  });

  it('reconciles the activated tab via tabs.get on tabs.onActivated', async () => {
    const videoTab = await fakeBrowser.tabs.create({ url: 'https://www.bilibili.com/video/BV1xx411c7mD/' });
    const otherTab = await fakeBrowser.tabs.create({ url: undefined });
    await initSidePanelTabScope(fakeBrowser);
    setOptions.mockClear();

    await fakeBrowser.tabs.onActivated.trigger({ tabId: videoTab.id!, windowId: videoTab.windowId });
    expect(setOptions).toHaveBeenCalledWith({ tabId: videoTab.id, path: 'sidepanel.html', enabled: true });

    await fakeBrowser.tabs.onActivated.trigger({ tabId: otherTab.id!, windowId: otherTab.windowId });
    expect(setOptions).toHaveBeenCalledWith({ tabId: otherTab.id, enabled: false });
  });

  it('does not overwrite an in-flight onUpdated state with a stale tabs.query snapshot', async () => {
    let resolveQuery!: (tabs: Browser.tabs.Tab[]) => void;
    vi.spyOn(fakeBrowser.tabs, 'query').mockImplementation(
      () =>
        new Promise<Browser.tabs.Tab[]>((resolve) => {
          resolveQuery = resolve;
        }) as unknown as ReturnType<typeof fakeBrowser.tabs.query>,
    );

    const ready = initSidePanelTabScope(fakeBrowser);
    setOptions.mockClear();

    // Tab 7 navigates away from a video before the initial tabs.query resolves.
    await fakeBrowser.tabs.onUpdated.trigger(7, { status: 'loading' }, makeTab(7));
    expect(setOptions).toHaveBeenCalledWith({ tabId: 7, enabled: false });
    setOptions.mockClear();

    // Initial snapshot still reflects the old video URL for tab 7, plus an untouched tab 8.
    resolveQuery([
      makeTab(7, 'https://www.bilibili.com/video/BV1xx411c7mD/'),
      makeTab(8, 'https://www.bilibili.com/video/BV1yy411c7mD/'),
    ]);
    await ready;

    expect(setOptions).not.toHaveBeenCalledWith(expect.objectContaining({ tabId: 7 }));
    expect(setOptions).toHaveBeenCalledWith({ tabId: 8, path: 'sidepanel.html', enabled: true });
  });

  it('ignores stale tabs.get results when onUpdated or onRemoved happens while tabs.get is in flight', async () => {
    let resolveGet!: (tab: Browser.tabs.Tab) => void;
    vi.spyOn(fakeBrowser.tabs, 'get').mockImplementation(
      () =>
        new Promise<Browser.tabs.Tab>((resolve) => {
          resolveGet = resolve;
        }) as unknown as ReturnType<typeof fakeBrowser.tabs.get>,
    );

    await initSidePanelTabScope(fakeBrowser);
    setOptions.mockClear();

    const activatePromise = fakeBrowser.tabs.onActivated.trigger({ tabId: 11, windowId: 0 });
    await fakeBrowser.tabs.onUpdated.trigger(11, { status: 'loading' }, makeTab(11));
    setOptions.mockClear();

    resolveGet(makeTab(11, 'https://www.bilibili.com/video/BV1xx411c7mD/'));
    await activatePromise;

    expect(setOptions).not.toHaveBeenCalled();

    const activateRemovedPromise = fakeBrowser.tabs.onActivated.trigger({ tabId: 12, windowId: 0 });
    await fakeBrowser.tabs.onRemoved.trigger(12, { isWindowClosing: false, windowId: 0 });
    resolveGet(makeTab(12, 'https://www.bilibili.com/video/BV1xx411c7mD/'));
    await activateRemovedPromise;

    expect(setOptions).not.toHaveBeenCalled();
  });

  it('swallows transient errors from setOptions and tabs.get without unhandled rejections', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      setOptions.mockRejectedValue(new Error('No tab with id: 99'));
      vi.spyOn(fakeBrowser.tabs, 'get').mockRejectedValue(new Error('No tab with id: 99'));

      await expect(initSidePanelTabScope(fakeBrowser)).resolves.toBeUndefined();

      await fakeBrowser.tabs.onUpdated.trigger(
        99,
        { url: 'https://www.bilibili.com/video/BV1xx411c7mD/' },
        makeTab(99, 'https://www.bilibili.com/video/BV1xx411c7mD/'),
      );
      await fakeBrowser.tabs.onActivated.trigger({ tabId: 99, windowId: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
