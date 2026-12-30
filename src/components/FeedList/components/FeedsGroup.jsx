import { useStore } from "@nanostores/react";
import {
  cleanReadFeeds,
  feedsByCategory,
  readFeedCleanup,
} from "@/stores/feedsStore.js";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
} from "@/components/ui/sidebar";
import FeedsGroupContent from "@/components/FeedList/components/FeedsGroupContent.jsx";
import { useTranslation } from "react-i18next";
import { ListX } from "lucide-react";
import {
  computeFeedScrollAdjustment,
  pickFeedScrollAnchor,
  pickSurvivingAnchorKey,
} from "@/domain/feeds/feedScrollAnchor.js";

function rowKey(element) {
  if (element.dataset.feedId) return "feed:" + element.dataset.feedId;
  if (element.dataset.categoryId) {
    return "category:" + element.dataset.categoryId;
  }
  return null;
}

function findRow(viewport, key) {
  if (!viewport || !key) return null;
  const rows = viewport.querySelectorAll(
    "[data-feed-id], [data-category-id]",
  );
  for (const row of rows) {
    if (rowKey(row) === key) return row;
  }
  return null;
}

function captureScrollAnchor(viewport) {
  if (!viewport) return null;
  const viewportRect = viewport.getBoundingClientRect();
  const rows = Array.from(
    viewport.querySelectorAll("[data-feed-id], [data-category-id]"),
  );
  return pickFeedScrollAnchor({
    keys: rows.map(rowKey),
    rects: rows.map((row) => row.getBoundingClientRect()),
    viewportTop: viewportRect.top,
  });
}

function restoreScrollAnchor(viewport, anchor) {
  if (!viewport || !anchor) return;
  const existingKeys = new Set(
    Array.from(
      viewport.querySelectorAll("[data-feed-id], [data-category-id]"),
    ).map(rowKey),
  );
  const key = pickSurvivingAnchorKey(anchor, (candidate) =>
    existingKeys.has(candidate),
  );
  const row = key ? findRow(viewport, key) : null;
  if (!row) return;
  const viewportRect = viewport.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  const delta = computeFeedScrollAdjustment({
    anchor,
    rowTop: rowRect.top,
    viewportTop: viewportRect.top,
  });
  if (Math.abs(delta) > 0.5) viewport.scrollTop += delta;
}

const FeedsGroup = ({ scrollViewportRef }) => {
  const { t } = useTranslation();
  const $feedsByCategory = useStore(feedsByCategory);
  const $cleanup = useStore(readFeedCleanup);

  const handleCleanReadFeeds = () => {
    if (!$cleanup.canClean) return;
    const viewport = scrollViewportRef?.current ?? null;
    const anchor = captureScrollAnchor(viewport);
    cleanReadFeeds();
    if (!anchor) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        restoreScrollAnchor(viewport, anchor);
      });
    });
  };

  const cleanupLabel = t("sidebar.cleanReadFeeds");
  const cleanupTitle = $cleanup.canClean
    ? cleanupLabel
    : $cleanup.ready
      ? t("sidebar.noReadFeedsToClean")
      : t("sidebar.cleanReadFeedsDescription");

  return (
    <SidebarGroup>
      <SidebarGroupLabel>{t("common.feed")}</SidebarGroupLabel>
      {$cleanup.eligible && (
        <SidebarGroupAction
          type="button"
          data-clean-read-feeds="true"
          aria-label={cleanupLabel}
          title={cleanupTitle}
          disabled={!$cleanup.canClean}
          onClick={handleCleanReadFeeds}
          className="disabled:pointer-events-none disabled:opacity-40"
        >
          <ListX />
        </SidebarGroupAction>
      )}
      <SidebarGroupContent>
        <SidebarMenu>
          {$feedsByCategory.map((category) => (
            <FeedsGroupContent
              key={category.id}
              category={category}
              scrollViewportRef={scrollViewportRef}
            />
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
};

export default FeedsGroup;
