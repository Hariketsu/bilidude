import { parseVideoUrl } from '@/lib/bili/url';

const SIDEPANEL_PATH = 'sidepanel.html';

export interface SidePanelTabScopeApis {
  sidePanel: {
    setPanelBehavior(behavior: { openPanelOnActionClick?: boolean }): Promise<void>;
    setOptions(options: { tabId?: number; path?: string; enabled?: boolean }): Promise<void>;
  };
  tabs: {
    query(queryInfo: Record<string, never>): Promise<Array<{ id?: number; url?: string }>>;
    get(tabId: number): Promise<{ id?: number; url?: string } | undefined>;
    onUpdated: {
      addListener(
        listener: (
          tabId: number,
          changeInfo: { url?: string; status?: string },
          tab: { id?: number; url?: string },
        ) => void,
      ): void;
    };
    onActivated: {
      addListener(listener: (activeInfo: { tabId: number }) => void): void;
    };
    onRemoved: {
      addListener(listener: (tabId: number) => void): void;
    };
  };
}

/**
 * Scopes the extension's side panel per tab so it is only enabled on recognized Bilibili video pages.
 */
export function initSidePanelTabScope(apis: SidePanelTabScopeApis = browser): Promise<void> {
  const revisions = new Map<number, number>();
  const touchedDuringStartup = new Set<number>();
  let startupQueryPending = true;

  const nextRevision = (tabId: number): number => {
    if (startupQueryPending) touchedDuringStartup.add(tabId);
    const rev = (revisions.get(tabId) ?? 0) + 1;
    revisions.set(tabId, rev);
    return rev;
  };

  const syncTab = (tabId: number, url: string | undefined): Promise<void> => {
    const enabled = parseVideoUrl(url) !== null;
    // Tab-specific calls can race with the tab closing; ignore transient errors.
    return apis.sidePanel
      .setOptions(enabled ? { tabId, path: SIDEPANEL_PATH, enabled: true } : { tabId, enabled: false })
      .catch(() => {});
  };

  apis.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url === undefined && changeInfo.status === undefined) return;
    nextRevision(tabId);
    void syncTab(tabId, changeInfo.url ?? tab.url);
  });

  apis.tabs.onActivated.addListener(({ tabId }) => {
    const rev = nextRevision(tabId);
    void apis.tabs
      .get(tabId)
      .then((tab) => {
        if (tab && revisions.get(tabId) === rev) return syncTab(tabId, tab.url);
      })
      .catch(() => {});
  });

  apis.tabs.onRemoved.addListener((tabId) => {
    if (startupQueryPending) touchedDuringStartup.add(tabId);
    revisions.delete(tabId);
  });

  const consumeTouchedDuringStartup = (): Set<number> => {
    startupQueryPending = false;
    const skipped = new Set(touchedDuringStartup);
    touchedDuringStartup.clear();
    return skipped;
  };

  const backfill = apis.tabs.query({}).then(
    (tabs) => {
      const skipped = consumeTouchedDuringStartup();
      return Promise.all(
        tabs
          .filter((tab): tab is { id: number; url?: string } => typeof tab.id === 'number' && !skipped.has(tab.id))
          .map((tab) => syncTab(tab.id, tab.url)),
      );
    },
    (error) => {
      consumeTouchedDuringStartup();
      console.error(error);
    },
  );

  return Promise.all([
    apis.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error),
    apis.sidePanel.setOptions({ enabled: false }).catch(console.error),
    backfill,
  ]).then(() => {});
}
