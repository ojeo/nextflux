import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LiquidGlass } from "@/components/ui/liquid-glass";
import { audioDock } from "@/stores/audioStore.js";
import { filter } from "@/stores/articlesStore";
import { Circle, Star, Text } from "lucide-react";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { useMemo, useRef } from "react";
import { settingsState } from "@/stores/settingsStore.js";
import { useAutoHideArticleFilterBar } from "@/hooks/useAutoHideArticleFilterBar.js";
export default function ArticleListFooter({ containerRef, scrollViewport }) {
  const { t } = useTranslation();
  const { feedId, categoryId, articleId } = useParams();
  const $filter = useStore(filter);
  const { autoHideArticleFilterBar } = useStore(settingsState);
  const toolbarRef = useRef(null);
  // Switching feeds intentionally does not wake the bar; category/filter
  // changes and returning from an article to the list do.
  const revealTarget = useMemo(
    () => ({ feedId, categoryId, articleId, filter: $filter }),
    [feedId, categoryId, articleId, $filter],
  );
  const { visible } = useAutoHideArticleFilterBar({
    enabled: autoHideArticleFilterBar,
    containerRef,
    toolbarRef,
    scrollViewport,
    revealTarget,
  });
  return (
    <div className="article-list-footer absolute bottom-0 w-full bg-transparent flex flex-col items-center justify-center pb-4 standalone:pb-safe-or-4">
      <div
        ref={audioDock.set}
        className="absolute inset-x-0 bottom-full mb-3"
      />
      {/* Only the filter toolbar auto-hides; the audio dock above stays mounted. */}
      <div
        ref={toolbarRef}
        data-visible={visible ? "true" : "false"}
        className="article-filter-bar"
      >
        <Tabs
          aria-label="filter"
          value={$filter}
          onValueChange={(value) => {
            filter.set(value);
          }}
        >
          <LiquidGlass>
            <TabsList
              variant="pill"
              aria-label="filter"
              className="bg-transparent w-fit *:h-6 *:w-fit *:px-3 *:text-xs *:font-normal"
            >
              <TabsTrigger value="starred">
                <div className="flex items-center gap-1.5">
                  <Star className="size-3 fill-current" strokeWidth={0} />
                  <span>{t("articleList.starred")}</span>
                </div>
              </TabsTrigger>
              <TabsTrigger value="unread">
                <div className="flex items-center gap-1.5">
                  <Circle className="size-3 p-px fill-current" strokeWidth={0} />
                  <span>{t("articleList.unread")}</span>
                </div>
              </TabsTrigger>
              <TabsTrigger value="all">
                <div className="flex items-center gap-1.5">
                  <Text strokeWidth={4} className="size-3" />
                  <span>{t("articleList.all")}</span>
                </div>
              </TabsTrigger>
            </TabsList>
          </LiquidGlass>
        </Tabs>
      </div>
    </div>
  );
}
