import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { CircleCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import ConfirmPopover from "@/components/ui/ConfirmPopover";
import { handleMarkAllRead } from "@/handlers/articleHandlers";
import { filter, markingAllAsRead } from "@/stores/articlesStore.js";
import { isSyncing } from "@/stores/syncStore.js";
import { feeds, categories } from "@/stores/feedsStore.js";
import { unreadCounts } from "@/stores/feedCountersStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import { authState } from "@/stores/authStore.js";
import {
  getScopeUnreadCount,
  resolveMarkAllReadScope,
} from "@/domain/articles/articleScope.js";

const sameScope = (a, b) =>
  Boolean(a && b) &&
  a.type === b.type &&
  String(a.id ?? "") === String(b.id ?? "");

export default function MarkAllReadButton() {
  const { t } = useTranslation();
  const { feedId, categoryId } = useParams();
  const $filter = useStore(filter);
  const $isSyncing = useStore(isSyncing);
  const $markingAllAsRead = useStore(markingAllAsRead);
  const $feeds = useStore(feeds);
  const $categories = useStore(categories);
  const $unreadCounts = useStore(unreadCounts);
  const $settings = useStore(settingsState);
  const $account = useStore(authState);
  const showHiddenFeeds = Boolean($settings.showHiddenFeeds);
  const accountKey = $account?.id ?? null;

  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const routeScope = useMemo(
    () => resolveMarkAllReadScope({ feedId, categoryId }),
    [feedId, categoryId],
  );

  // 弹窗打开期间使用打开时记录的范围；未打开时展示当前路由范围。
  const activeScope = open && snapshot ? snapshot.scope : routeScope;

  const unreadCount = useMemo(
    () =>
      getScopeUnreadCount($feeds, $unreadCounts, {
        type: activeScope.type,
        id: activeScope.id,
        showHiddenFeeds,
      }),
    [$feeds, $unreadCounts, activeScope, showHiddenFeeds],
  );

  const isPending = $isSyncing || $markingAllAsRead || submitting;
  const isTriggerDisabled =
    $filter === "starred" || isPending || unreadCount <= 0;

  const handleOpenChange = useCallback(
    (nextOpen) => {
      if (!nextOpen) {
        if (submitting) return;
        setOpen(false);
        setSnapshot(null);
        return;
      }
      if (submitting || isTriggerDisabled) return;
      // 打开时记录账户、操作范围、筛选与可见性设置，确认时只使用这份快照。
      setSnapshot({
        scope: routeScope,
        accountKey,
        filter: $filter,
        showHiddenFeeds,
      });
      setOpen(true);
    },
    [
      accountKey,
      $filter,
      isTriggerDisabled,
      routeScope,
      showHiddenFeeds,
      submitting,
    ],
  );

  // 切换订阅源 / 分类 / 筛选 / 账户 / 可见范围时关闭旧弹窗，避免用旧范围执行。
  useEffect(() => {
    if (!open || !snapshot) return;
    const scopeChanged = !sameScope(snapshot.scope, routeScope);
    const accountChanged = snapshot.accountKey !== accountKey;
    const filterChanged = snapshot.filter !== $filter;
    const visibilityChanged = snapshot.showHiddenFeeds !== showHiddenFeeds;
    if (scopeChanged || accountChanged || filterChanged || visibilityChanged) {
      setOpen(false);
      setSnapshot(null);
    }
  }, [
    open,
    snapshot,
    routeScope,
    accountKey,
    $filter,
    showHiddenFeeds,
  ]);

  const scopeTitle = useMemo(() => {
    if (activeScope.type === "feed") {
      return $feeds.find((feed) => String(feed.id) === String(activeScope.id))
        ?.title;
    }
    if (activeScope.type === "category") {
      return $categories.find(
        (category) => String(category.id) === String(activeScope.id),
      )?.title;
    }
    return "";
  }, [activeScope, $feeds, $categories]);

  const description =
    activeScope.type === "feed"
      ? t("articleList.markAllReadConfirm.descriptionFeed", {
          name: scopeTitle ?? "",
          count: unreadCount,
        })
      : activeScope.type === "category"
        ? t("articleList.markAllReadConfirm.descriptionCategory", {
            name: scopeTitle ?? "",
            count: unreadCount,
          })
        : t("articleList.markAllReadConfirm.descriptionAll", {
            count: unreadCount,
          });

  const handleConfirm = async () => {
    if (submittingRef.current || $markingAllAsRead || !snapshot) return;
    if (snapshot.accountKey !== accountKey) {
      setOpen(false);
      setSnapshot(null);
      return;
    }
    if (unreadCount <= 0 || $filter === "starred") return;
    // 同步守卫：同一事件循环内连续点击也只会发出一次请求。
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await handleMarkAllRead(
        snapshot.scope.type,
        snapshot.scope.id,
      );
      if (result?.ok) {
        setOpen(false);
        setSnapshot(null);
      } else {
        toast.error(
          result?.error?.message ||
            t("articleList.markAllReadConfirm.failed"),
        );
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <ConfirmPopover
      open={open}
      onOpenChange={handleOpenChange}
      trigger={
        <Button
          data-testid="mark-all-read-trigger"
          type="button"
          className="rounded-full"
          variant="ghost"
          disabled={isTriggerDisabled}
          aria-busy={isPending}
          aria-label={t("articleList.markAllRead")}
          size="icon-sm"
        >
          {isPending ? (
            <Spinner />
          ) : (
            <CircleCheck className="size-4 text-muted-foreground" />
          )}
        </Button>
      }
      icon={<CircleCheck />}
      title={t("articleList.markAllReadConfirm.title")}
      description={description}
      confirmText={t("articleList.markAllRead")}
      cancelText={t("common.cancel")}
      onConfirm={handleConfirm}
      loading={submitting}
      disabled={unreadCount <= 0 || $isSyncing || $markingAllAsRead}
      variant="destructive"
      side="bottom"
      align="end"
      sideOffset={8}
    />
  );
}
