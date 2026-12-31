import { memo, useEffect, useMemo, useState } from "react";
import ArticleCard from "./ArticleCard";
import { useParams } from "react-router-dom";
import {
  hasMore,
  currentPage,
  loadingMore,
  loading,
} from "@/stores/articlesStore.js";
import { useStore } from "@nanostores/react";
import { readingSessionError } from "@/stores/readingSessionStore.js";
import { Virtuoso } from "react-virtuoso";
import { useIsMedium } from "@/hooks/use-mobile.jsx";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils.js";
import { useReducedMotion } from "@/hooks/useReducedMotion.js";
import { ScrollArea } from "@/components/ui/scroll-area.jsx";
import { settingsState } from "@/stores/settingsStore.js";
import { getArticleListDensityStyle } from "@/domain/preferences/articleListDensity.js";
const ArticleItem = memo(({ article, isLast }) => (
  <div className="mx-auto w-full max-w-[560px] px-2">
    <ArticleCard article={article} />
    {!isLast && <div className="h-[var(--article-item-gap)]" />}
  </div>
));
ArticleItem.displayName = "ArticleItem";
const ListHeader = () => <div className="vlist-header h-2" />;
// 底部不再展示“全部标记为已读”按钮，仅保留留白，避免最后一张卡片被悬浮筛选栏遮挡
const ListFooter = () => <div className="vlist-footer h-24" />;
const listComponents = { Header: ListHeader, Footer: ListFooter };
export default function ArticleListContent({
  articles,
  setVisibleRange,
  virtuosoRef,
}) {
  const { t } = useTranslation();
  const { articleId } = useParams();
  const isMedium = useIsMedium();
  const index = articles.findIndex(
    (article) => article.id === parseInt(articleId),
  );
  const $hasMore = useStore(hasMore);
  const $loading = useStore(loading);
  const $listError = useStore(readingSessionError);
  const reduceMotion = useReducedMotion();
  const { articleListDensity } = useStore(settingsState);
  const densityStyle = useMemo(
    () => getArticleListDensityStyle(articleListDensity),
    [articleListDensity],
  );
  const [scrollViewport, setScrollViewport] = useState(null);
  useEffect(() => {
    if (isMedium) {
      return;
    }
    if (index >= 0) {
      virtuosoRef.current?.scrollIntoView({
        index: index,
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }
  }, [isMedium, index, reduceMotion, virtuosoRef, scrollViewport]);
  const handleEndReached = () => {
    if (!$hasMore || loadingMore.get()) return;
    loadingMore.set(true);
    currentPage.set(currentPage.get() + 1);
  };
  return (
    <div className="min-h-0 flex-1 overflow-hidden" style={densityStyle}>
      {$loading && !$listError ? (
        <Loader2 className="size-4 animate-spin mx-auto mt-3 text-primary" />
      ) : $listError && articles.length === 0 ? (
        <div className="p-5 text-sm text-muted-foreground" role="alert">
          {t("articleList.loadFailed")}
        </div>
      ) : (
        <ScrollArea
          viewportRef={setScrollViewport}
          className={cn(
            "motion-sensitive article-list-content h-full",
            reduceMotion
              ? ""
              : " animate-in duration-400 fade-in slide-in-from-bottom-12 ease-in-out",
          )}
        >
          {scrollViewport && (
            <Virtuoso
              ref={virtuosoRef}
              className="v-list"
              customScrollParent={scrollViewport}
              overscan={{
                main: 2,
                reverse: 0,
              }}
              data={articles}
              rangeChanged={setVisibleRange}
              computeItemKey={(_, article) => article.id}
              totalCount={articles.length}
              endReached={handleEndReached}
              components={listComponents}
              itemContent={(index, article) => (
                <ArticleItem
                  key={article.id}
                  article={article}
                  isLast={index === articles.length - 1}
                />
              )}
            />
          )}
        </ScrollArea>
      )}
    </div>
  );
}
