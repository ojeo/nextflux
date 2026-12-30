import { atom, computed } from "nanostores";
import {
  currentPage,
  filteredArticles,
  hasMore,
  loading,
  loadingMore,
  visibleRange,
} from "./articlesStore.js";
import { filter } from "./articleFilterStore.js";
import { settingsState } from "./settingsStore.js";
import { reconcileRecords } from "@/domain/sync/reconcileRecords.js";
import {
  applyReadingSessionHead,
  applyReadingSessionNext,
  applyReadingSessionResult,
  applyReadingSessionRetained,
  applyReadingSessionTop,
  createReadingSession,
  leaveReadingSessionEntry,
  READ_SESSION_CLEANUP,
} from "@/domain/articles/readingSession.js";

// Current reading session: scope, ordered visible entry ids and paging cursor.
export const readingSession = atom(createReadingSession());
// Distinguishes a failed local query from an empty list; old rows stay visible.
export const readingSessionError = atom(null);
export const readingSessionRefreshToken = computed(
  readingSession,
  (session) => session.refreshToken,
);
export const readingSessionRevision = computed(
  readingSession,
  (session) => session.revision,
);
export const readingSessionPendingCount = computed(
  readingSession,
  (session) => session.pendingCount,
);
export const readingSessionRefreshing = computed(
  readingSession,
  (session) => session.refreshing,
);

// Scope change (account, feed, category, filter, sort, visibility): new session.
export function resetReadingSession(scopeKey) {
  const session = readingSession.get();
  if (session.scopeKey === scopeKey) return;
  readingSession.set({
    ...createReadingSession(),
    scopeKey,
    generation: session.generation + 1,
    refreshToken: session.refreshToken,
    appliedRefreshToken: -1,
    selectedEntryId: session.selectedEntryId,
    revision: session.revision + 1,
  });
  readingSessionError.set(null);
  filteredArticles.set([]);
  currentPage.set(1);
  visibleRange.set({ startIndex: 0, endIndex: 0 });
  loading.set(true);
  loadingMore.set(false);
  hasMore.set(true);
}

// Explicit user refresh: rebuild from the current real state of the database.
export function refreshReadingSession() {
  const session = readingSession.get();
  readingSession.set({
    ...session,
    refreshToken: session.refreshToken + 1,
    refreshing: true,
    cursor: null,
    pagesLoaded: 0,
    hasMore: true,
    pendingCount: 0,
  });
  readingSessionError.set(null);
  currentPage.set(1);
  loadingMore.set(false);
}

// Applies one combined live query result (kept for compatibility/tests).
export function applyReadingSessionPage(result, context = {}) {
  const session = readingSession.get();
  const outcome = applyReadingSessionResult(session, result, {
    ...context,
    currentArticles: filteredArticles.get(),
  });
  if (!outcome) return false;
  filteredArticles.set(reconcileRecords(filteredArticles.get(), outcome.articles));
  readingSession.set(outcome.session);
  readingSessionError.set(null);
  hasMore.set(outcome.session.hasMore);
  loading.set(false);
  if (currentPage.get() <= outcome.session.pagesLoaded) {
    loadingMore.set(false);
  }
  return true;
}

// Applies one split live query result (retained / top / next / head / error).
export function applyReadingSessionUpdate(result, context = {}) {
  if (!result) return false;
  if (result.scopeKey !== undefined && context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return false;
  }
  const currentSession = readingSession.get();
  const currentArticles = filteredArticles.get();
  if (result.kind === "error") {
    if (result.scopeKey !== context.scopeKey) return false;
    if (
      currentSession.scopeKey === result.scopeKey &&
      result.generation !== undefined &&
      result.generation !== currentSession.generation
    ) {
      return false;
    }
    readingSessionError.set(result.message || "load failed");
    loading.set(false);
    loadingMore.set(false);
    return true;
  }
  const sharedContext = { ...context, currentArticles };
  let outcome;
  if (result.kind === "retained") {
    outcome = applyReadingSessionRetained(currentSession, result, sharedContext);
  } else if (result.kind === "top") {
    outcome = applyReadingSessionTop(currentSession, result, sharedContext);
  } else if (result.kind === "next") {
    outcome = applyReadingSessionNext(currentSession, result, sharedContext);
  } else if (result.kind === "head") {
    outcome = applyReadingSessionHead(currentSession, result, sharedContext);
  } else {
    outcome = applyReadingSessionResult(currentSession, result, sharedContext);
  }
  if (!outcome) return false;
  readingSessionError.set(null);
  if (outcome.changed === false) return true;
  const nextArticles =
    outcome.articles !== undefined
      ? reconcileRecords(currentArticles, outcome.articles)
      : currentArticles;
  if (nextArticles !== currentArticles) filteredArticles.set(nextArticles);
  const nextSession = outcome.session ?? currentSession;
  if (nextSession !== currentSession) readingSession.set(nextSession);
  hasMore.set(nextSession.hasMore);
  loading.set(false);
  if (currentPage.get() <= nextSession.pagesLoaded) {
    loadingMore.set(false);
  }
  return true;
}

export function setSessionSelection(articleId) {
  const nextId =
    articleId === undefined || articleId === null || articleId === ""
      ? null
      : Number(articleId);
  const session = readingSession.get();
  if (session.selectedEntryId === nextId) return;
  const removed = leaveReadingSessionEntry(
    session,
    filteredArticles.get(),
    nextId,
    settingsState.get().readSessionCleanup ?? READ_SESSION_CLEANUP.onRefresh,
    filter.get(),
  );
  if (removed) {
    readingSession.set({
      ...session,
      selectedEntryId: nextId,
      entryIds: removed.entryIds,
      revision: session.revision + 1,
    });
    filteredArticles.set(removed.articles);
    return;
  }
  readingSession.set({ ...session, selectedEntryId: nextId });
}

export function setSessionScrollAnchor(articleId) {
  const session = readingSession.get();
  if (session.scrollAnchor === articleId) return;
  readingSession.set({ ...session, scrollAnchor: articleId });
}
