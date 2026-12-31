import { cn } from "@/lib/utils";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@nanostores/react";
import {
  filter,
  filteredArticles,
  currentPage,
  visibleRange,
} from "@/stores/articlesStore.js";
import {
  readingSession,
  readingSessionPendingCount,
  readingSessionRefreshToken,
  readingSessionRevision,
  readingSessionError,
  resetReadingSession,
  applyReadingSessionUpdate,
  refreshReadingSession,
  setSessionSelection,
  setSessionScrollAnchor,
} from "@/stores/readingSessionStore.js";
import { useLiveQuery } from "dexie-react-hooks";
import {
  loadArticleHeadRows,
  loadArticlePage,
} from "@/services/articleService.js";
import { db } from "@/db/database";
import { Button } from "@/components/ui/button";
import { LiquidGlass } from "@/components/ui/liquid-glass";
import { ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import ArticleListHeader from "./components/ArticleListHeader";
import ArticleListContent from "./components/ArticleListContent";
import ArticleListFooter from "./components/ArticleListFooter";
import { settingsState } from "@/stores/settingsStore.js";
import { sessionAccount } from "@/stores/authStore.js";
import { useIsMedium } from "@/hooks/use-mobile.jsx";
import { reportError } from "@/lib/errors.js";
import ArticleView from "@/components/ArticleView/ArticleView.jsx";
import ReadingLayout from "@/components/ReadingLayout.jsx";
import {
  READING_SESSION_PAGE_SIZE,
  buildReadingScopeKey,
  makeArticleCursor,
} from "@/domain/articles/readingSession.js";
const ArticleList = () => {
  const { t } = useTranslation();
  const { feedId, categoryId, articleId } = useParams();
  const $filteredArticles = useStore(filteredArticles);
  const $filter = useStore(filter);
  const $currentPage = useStore(currentPage);
  const $refreshToken = useStore(readingSessionRefreshToken);
  const $sessionRevision = useStore(readingSessionRevision);
  const $pendingCount = useStore(readingSessionPendingCount);
  const $listError = useStore(readingSessionError);
  const { sortDirection, sortField, showHiddenFeeds, readSessionCleanup } =
    useStore(settingsState);
  const virtuosoRef = useRef(null);
  const panelRef = useRef(null);
  // The real ScrollArea viewport is owned by ArticleListContent; lift the
  // element reference so the footer hook can listen to the actual scroller.
  const [scrollViewport, setScrollViewport] = useState(null);
  const isMedium = useIsMedium();
  // 判断是否在移动端且正在查看文章详情
  const isArticleDetailOpen = isMedium && !!articleId;
  const scopeKey = useMemo(
    () =>
      buildReadingScopeKey({
        accountId: sessionAccount.databaseName ?? sessionAccount.id ?? null,
        feedId,
        categoryId,
        filter: $filter,
        sortField,
        sortDirection,
        showHiddenFeeds,
      }),
    [feedId, categoryId, $filter, sortField, sortDirection, showHiddenFeeds],
  );
  const previousScope = useRef(null);
  // Account, feed/category, filter, sort or visibility changed: start a new session.
  useEffect(() => {
    if (previousScope.current === scopeKey) return;
    previousScope.current = scopeKey;
    resetReadingSession(scopeKey);
  }, [scopeKey]);
  // Selection is independent from list membership.
  useEffect(() => {
    setSessionSelection(articleId);
  }, [articleId]);

  // 1) Observe only the session entries that are currently loaded in memory.
  //    Dexie records the exact primary keys, so writes to other articles or
  //    other feeds never re-read this list.
  const retainedResult = useLiveQuery(
    async () => {
      const session = readingSession.get();
      const sameScope = session.scopeKey === scopeKey;
      const ids = sameScope ? session.entryIds : [];
      const generation = sameScope
        ? session.generation
        : session.generation + 1;
      if (!ids.length) {
        return {
          kind: "retained",
          scopeKey,
          generation,
          sessionIds: [],
          retained: [],
        };
      }
      try {
        const rows = await db.articles.bulkGet(ids);
        const retained = [];
        for (let index = 0; index < ids.length; index += 1) {
          if (rows[index]) retained.push([ids[index], rows[index]]);
        }
        return {
          kind: "retained",
          scopeKey,
          generation,
          sessionIds: ids,
          retained,
        };
      } catch (error) {
        reportError(error, "articles.listRetain");
        return {
          kind: "retained",
          scopeKey,
          generation,
          sessionIds: [],
          retained: [],
        };
      }
    },
    [scopeKey, $sessionRevision],
  );

  // 2) Scope query: rebuild (top page), append (next cursor page) or update the
  //    new-article hint from a key-only head window. The head range is bounded
  //    at the current session head, so changes in older rows do not re-run it.
  const scopeResult = useLiveQuery(
    async () => {
      const session = readingSession.get();
      const sameScope = session.scopeKey === scopeKey;
      const generation = sameScope
        ? session.generation
        : session.generation + 1;
      const requestedPage = sameScope ? Math.max(1, currentPage.get()) : 1;
      const pageRequest = {
        sourceId: feedId || categoryId,
        type: feedId ? "feed" : categoryId ? "category" : "all",
        pageSize: READING_SESSION_PAGE_SIZE,
        filter: $filter,
        settings: { sortDirection, sortField, showHiddenFeeds },
      };
      try {
        if (
          !sameScope ||
          session.refreshToken !== session.appliedRefreshToken ||
          session.entryIds.length === 0
        ) {
          const top = await loadArticlePage({ ...pageRequest, cursor: null });
          return {
            kind: "top",
            scopeKey,
            generation,
            refreshToken: $refreshToken,
            requestedPage: 1,
            top,
          };
        }
        if (requestedPage > session.pagesLoaded) {
          const next = await loadArticlePage({
            ...pageRequest,
            cursor: session.cursor,
          });
          return {
            kind: "next",
            scopeKey,
            generation,
            refreshToken: $refreshToken,
            requestedPage,
            next,
          };
        }
        const headArticle = filteredArticles.get()[0] ?? null;
        const headCursor = headArticle
          ? makeArticleCursor(headArticle, sortField)
          : null;
        const headRows = await loadArticleHeadRows({
          ...pageRequest,
          untilCursor: headCursor,
          limit: READING_SESSION_PAGE_SIZE,
        });
        return {
          kind: "head",
          scopeKey,
          generation,
          refreshToken: $refreshToken,
          top: { articles: headRows, isMore: false },
        };
      } catch (error) {
        reportError(error, "articles.listLoad");
        return {
          kind: "error",
          scopeKey,
          generation,
          refreshToken: $refreshToken,
          message: error?.message || "query failed",
        };
      }
    },
    [
      scopeKey,
      $refreshToken,
      $currentPage,
      $sessionRevision,
      feedId,
      categoryId,
      $filter,
      sortDirection,
      sortField,
      showHiddenFeeds,
    ],
  );

  useEffect(() => {
    if (!retainedResult || retainedResult.scopeKey !== scopeKey) return;
    applyReadingSessionUpdate(retainedResult, {
      scopeKey,
      filter: $filter,
      sortField,
      sortDirection,
      cleanupMode: readSessionCleanup,
    });
  }, [retainedResult, scopeKey, $filter, sortField, sortDirection, readSessionCleanup]);
  useEffect(() => {
    if (!scopeResult || scopeResult.scopeKey !== scopeKey) return;
    applyReadingSessionUpdate(scopeResult, {
      scopeKey,
      filter: $filter,
      sortField,
      sortDirection,
      cleanupMode: readSessionCleanup,
    });
  }, [scopeResult, scopeKey, $filter, sortField, sortDirection, readSessionCleanup]);

  const setVisibleRange = useCallback((range) => {
    visibleRange.set(range);
    const anchor = filteredArticles.get()[range.startIndex]?.id ?? null;
    setSessionScrollAnchor(anchor);
  }, []);
  const showNewArticles = useCallback(() => {
    refreshReadingSession();
    visibleRange.set({ startIndex: 0, endIndex: 0 });
    virtuosoRef.current?.scrollToIndex({ index: 0, behavior: "auto" });
  }, []);

  return (
    <ReadingLayout reader={<ArticleView />}>
      <div
        ref={panelRef}
        className={cn(
          "article-list-panel motion-sensitive relative flex h-dvh w-full min-w-0 flex-col overflow-hidden",
          // iOS 风格动画：移动端查看文章详情时，列表向左移动
          isArticleDetailOpen && "article-list-shifted",
        )}
      >
        <ArticleListHeader />
        {$listError && (
          <div
            role="alert"
            className="mx-4 mb-1 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-muted-foreground"
          >
            {t("articleList.loadFailed")}
          </div>
        )}
        {$pendingCount > 0 && (
          <div className="absolute top-16 inset-x-0 flex justify-center pointer-events-none z-10">
            <LiquidGlass className="pointer-events-auto">
              <Button
                size="sm"
                variant="ghost"
                className="rounded-full"
                onClick={showNewArticles}
              >
                <ArrowUp data-icon="inline-start" />
                {t("common.newArticles", { count: $pendingCount })}
              </Button>
            </LiquidGlass>
          </div>
        )}
        <ArticleListContent
          articles={$filteredArticles}
          virtuosoRef={virtuosoRef}
          setVisibleRange={setVisibleRange}
          scrollViewport={scrollViewport}
          setScrollViewport={setScrollViewport}
        />
        <ArticleListFooter
          containerRef={panelRef}
          scrollViewport={scrollViewport}
        />
      </div>
    </ReadingLayout>
  );
};
export default ArticleList;
