import { atom, computed } from "nanostores";
import { persistentAtom } from "@nanostores/persistent";
import { getFeeds, getCategories, getFeedCounts } from "../db/storage";
import { filter } from "@/stores/articleFilterStore.js";
import { starredCounts, unreadCounts } from "@/stores/feedCountersStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import {
  reconcileRecords,
  sameRecord,
} from "@/domain/sync/reconcileRecords.js";
import { reportError } from "@/lib/errors.js";
import {
  buildFeedGroups,
  getCleanableFeedIds,
  getProtectedFeedIds,
  normalizeUnreadFeedVisibility,
  selectVisibleFeeds,
} from "@/domain/feeds/feedReadingSession.js";
import {
  applyFeedReadingSessionEvent,
  cleanReadFeeds as cleanSessionReadFeeds,
  feedCountsReady,
  feedReadingSession,
  feedSnapshotReady,
  resetFeedReadingSession,
  selectedFeedRoute,
  setFeedCountsReady,
  setFeedSnapshotReady,
} from "@/stores/feedReadingSessionStore.js";

export {
  starredCounts,
  totalStarredCount,
  totalUnreadCount,
  unreadCounts,
} from "@/stores/feedCountersStore.js";

export const feeds = atom([]);
export const categories = atom([]);
export const error = atom(null);

import { authState, sessionAccount } from "@/stores/authStore.js";
import { accountStorageKey } from "@/domain/auth/accounts.js";

export const categoryExpandedState = persistentAtom(
  accountStorageKey(sessionAccount, "categoryExpanded"),
  {},
  {
    encode: (value) => JSON.stringify(value),
    decode: (str) => JSON.parse(str),
  },
);

// 更新分类展开状态
export const updateCategoryExpandState = (categoryId, isExpanded) => {
  const currentState = categoryExpandedState.get();
  if (currentState[categoryId] === isExpanded) return;
  categoryExpandedState.set({
    ...currentState,
    [categoryId]: isExpanded,
  });
};

const feedAccountId =
  sessionAccount?.databaseName ?? sessionAccount?.id ?? null;

const getUnreadFeedMode = (settings) =>
  normalizeUnreadFeedVisibility(settings?.unreadFeedVisibility);

export const unreadFeedVisibility = computed(settingsState, ($settings) =>
  getUnreadFeedMode($settings),
);

const accountMatchesSession = (session) =>
  !session?.accountId || session.accountId === feedAccountId;

let previousFilteredFeeds = [];
export const filteredFeeds = computed(
  [
    feeds,
    filter,
    starredCounts,
    unreadCounts,
    settingsState,
    feedReadingSession,
    selectedFeedRoute,
  ],
  (
    $feeds,
    $filter,
    $starredCounts,
    $unreadCounts,
    $settings,
    $session,
    $route,
  ) => {
    const mode = getUnreadFeedMode($settings);
    const accountMatches = accountMatchesSession($session);
    const retainedFeedIds =
      $session.active && mode === "session" && accountMatches
        ? $session.retainedFeedIds
        : [];
    const protectedFeedIds = getProtectedFeedIds({
      route: $route,
      feeds: $feeds,
      showHiddenFeeds: $settings.showHiddenFeeds,
      accountMatches,
    });
    const next = selectVisibleFeeds({
      feeds: $feeds,
      counts: $unreadCounts,
      starredCounts: $starredCounts,
      filter: $filter,
      showHiddenFeeds: $settings.showHiddenFeeds,
      mode,
      retainedFeedIds,
      protectedFeedIds,
    });
    previousFilteredFeeds = reconcileRecords(previousFilteredFeeds, next);
    return previousFilteredFeeds;
  },
);

let previousGroups = [];
export const feedsByCategory = computed(
  [
    filteredFeeds,
    categories,
    feeds,
    filter,
    settingsState,
    selectedFeedRoute,
    feedReadingSession,
  ],
  (
    $filteredFeeds,
    $categories,
    $feeds,
    $filter,
    $settings,
    $route,
    $session,
  ) => {
    const next = buildFeedGroups({
      filteredFeeds: $filteredFeeds,
      categories: $categories,
      feeds: $feeds,
      filter: $filter,
      mode: getUnreadFeedMode($settings),
      route: $route,
      showHiddenFeeds: $settings.showHiddenFeeds,
      accountMatches: accountMatchesSession($session),
    });
    previousGroups = reconcileRecords(previousGroups, next);
    return previousGroups;
  },
);

export const getCategoryCount = computed(
  [feeds, filter, starredCounts, unreadCounts],
  ($feeds, $filter, $starredCounts, $unreadCounts) => (categoryId) => {
    // 根据分类ID筛选出该分类下的所有订阅源
    const categoryFeeds = $feeds.filter((feed) =>
      categoryId === "uncategorized"
        ? !feed.categoryId
        : feed.categoryId === parseInt(categoryId),
    );

    switch ($filter) {
      case "starred":
        return categoryFeeds.reduce(
          (sum, feed) => sum + ($starredCounts[feed.id] || 0),
          0,
        );
      case "unread":
      default:
        return categoryFeeds.reduce(
          (sum, feed) => sum + ($unreadCounts[feed.id] || 0),
          0,
        );
    }
  },
);

export const getFeedCount = computed(
  [filter, starredCounts, unreadCounts],
  ($filter, $starredCounts, $unreadCounts) => (feedId) => {
    switch ($filter) {
      case "starred":
        return $starredCounts[feedId] || 0;
      case "unread":
      default:
        return $unreadCounts[feedId] || 0;
    }
  },
);

// Each row subscribes to its own numeric value instead of the shared count function.
export const createFeedCountStore = (id) =>
  computed(getFeedCount, (getCount) => getCount(id));
export const createCategoryCountStore = (id) =>
  computed(getCategoryCount, (getCount) => getCount(id));

export const readFeedCleanup = computed(
  [
    feedReadingSession,
    feeds,
    categories,
    unreadCounts,
    filter,
    settingsState,
    selectedFeedRoute,
    feedCountsReady,
  ],
  (
    $session,
    $feeds,
    $categories,
    $unreadCounts,
    $filter,
    $settings,
    $route,
    $countsReady,
  ) => {
    const mode = getUnreadFeedMode($settings);
    const eligible = $filter === "unread" && mode === "session";
    const candidates = eligible
      ? getCleanableFeedIds($session, {
          accountId: feedAccountId,
          feeds: $feeds,
          categories: $categories,
          counts: $unreadCounts,
          route: $route,
          showHiddenFeeds: $settings.showHiddenFeeds,
          filter: $filter,
          mode,
          countsReady: $countsReady,
          accountMatches: accountMatchesSession($session),
        })
      : [];
    return {
      eligible,
      ready: $countsReady,
      count: candidates.length,
      canClean: eligible && $countsReady && candidates.length > 0,
      candidates,
    };
  },
);

export function cleanReadFeeds({ expectedGeneration } = {}) {
  const settings = settingsState.get();
  return cleanSessionReadFeeds({
    accountId: feedAccountId,
    feeds: feeds.get(),
    categories: categories.get(),
    counts: unreadCounts.get(),
    route: selectedFeedRoute.get(),
    showHiddenFeeds: settings.showHiddenFeeds,
    filter: filter.get(),
    mode: getUnreadFeedMode(settings),
    countsReady: feedCountsReady.get(),
    accountMatches: accountMatchesSession(feedReadingSession.get()),
    expectedGeneration,
  });
}

let loadVersion = 0;
let snapshotPublishing = false;
let sessionAccountInvalidated = false;

export async function loadFeeds() {
  const version = ++loadVersion;
  try {
    const [storedFeeds, storedCategories, counts] = await Promise.all([
      getFeeds(),
      getCategories(),
      getFeedCounts(),
    ]);
    if (version !== loadVersion || sessionAccountInvalidated) return;
    snapshotPublishing = true;
    try {
      feeds.set(reconcileRecords(feeds.get(), storedFeeds));
      categories.set(reconcileRecords(categories.get(), storedCategories));
      const settings = settingsState.get();
      const visibleIds = new Set(
        storedFeeds
          .filter(
            (feed) => settings.showHiddenFeeds || !feed.hide_globally,
          )
          .map(({ id }) => String(id)),
      );
      const visibleCounts = (values) =>
        Object.fromEntries(
          Object.entries(values).filter(([id]) => visibleIds.has(id)),
        );
      const unread = visibleCounts(counts.unread);
      const starred = visibleCounts(counts.starred);
      if (!sameRecord(unreadCounts.get(), unread)) unreadCounts.set(unread);
      if (!sameRecord(starredCounts.get(), starred)) starredCounts.set(starred);
      setFeedSnapshotReady(true);
      setFeedCountsReady(true);
      applyFeedReadingSessionEvent({
        kind: "snapshot",
        accountId: feedAccountId,
        feeds: storedFeeds,
        counts: unread,
        filter: filter.get(),
        mode: getUnreadFeedMode(settings),
        route: selectedFeedRoute.get(),
        showHiddenFeeds: settings.showHiddenFeeds,
        version,
        authoritative: true,
        accountMatches: true,
      });
    } finally {
      snapshotPublishing = false;
    }
  } catch (err) {
    setFeedCountsReady(false);
    error.set(reportError(err, "feeds.load", "加载订阅源失败"));
  }
}

function currentFeedSessionEvent(kind, overrides = {}) {
  const settings = settingsState.get();
  return {
    kind,
    accountId: feedAccountId,
    feeds: feeds.get(),
    categories: categories.get(),
    counts: unreadCounts.get(),
    filter: filter.get(),
    mode: getUnreadFeedMode(settings),
    route: selectedFeedRoute.get(),
    showHiddenFeeds: settings.showHiddenFeeds,
    authoritative: feedSnapshotReady.get() && kind !== "counts",
    countsReady: feedCountsReady.get(),
    accountMatches: accountMatchesSession(feedReadingSession.get()),
    ...overrides,
  };
}

function syncFeedReadingSession(kind, overrides = {}) {
  if (sessionAccountInvalidated) return feedReadingSession.get();
  return applyFeedReadingSessionEvent(
    currentFeedSessionEvent(kind, overrides),
  );
}

let stopFeedReadingSession = null;

// App-level binding. Keeping the listeners here (not inside a FeedItem or the
// sidebar) means collapsing the sidebar or changing routes never resets the
// session, and unread count updates are still observed without waiting for a
// full sidebar refresh.
export function startFeedReadingSession() {
  if (stopFeedReadingSession) return stopFeedReadingSession;
  sessionAccountInvalidated = false;

  const unsubscribers = [];
  unsubscribers.push(
    unreadCounts.listen(() => {
      if (snapshotPublishing) return;
      syncFeedReadingSession("counts");
    }),
  );
  unsubscribers.push(filter.listen(() => syncFeedReadingSession("filter")));
  unsubscribers.push(
    selectedFeedRoute.listen((route, previousRoute) =>
      syncFeedReadingSession("route", { previousRoute }),
    ),
  );
  unsubscribers.push(
    settingsState.listen((next, previous) => {
      const nextMode = getUnreadFeedMode(next);
      const previousMode = getUnreadFeedMode(previous);
      if (nextMode !== previousMode) {
        syncFeedReadingSession("view");
        return;
      }
      if (
        previous &&
        next?.showHiddenFeeds !== previous.showHiddenFeeds
      ) {
        syncFeedReadingSession("settings");
      }
    }),
  );

  const onLogout = () => {
    setFeedSnapshotReady(false);
    setFeedCountsReady(false);
    resetFeedReadingSession({
      accountId: null,
      mode: getUnreadFeedMode(settingsState.get()),
    });
  };
  if (typeof window !== "undefined") {
    window.addEventListener("nextflux:logout", onLogout);
  }

  unsubscribers.push(
    authState.listen((auth) => {
      const nextId = auth?.databaseName ?? auth?.id ?? null;
      if (nextId === feedAccountId) return;
      sessionAccountInvalidated = true;
      setFeedSnapshotReady(false);
      setFeedCountsReady(false);
      resetFeedReadingSession({
        accountId: nextId,
        mode: getUnreadFeedMode(settingsState.get()),
      });
    }),
  );

  syncFeedReadingSession("view");

  stopFeedReadingSession = () => {
    for (const unsubscribe of unsubscribers) unsubscribe?.();
    if (typeof window !== "undefined") {
      window.removeEventListener("nextflux:logout", onLogout);
    }
    stopFeedReadingSession = null;
    sessionAccountInvalidated = false;
  };
  return stopFeedReadingSession;
}
