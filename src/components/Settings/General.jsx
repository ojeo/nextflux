import { Separator } from "@/components/ui/separator";
import { settingsState } from "@/stores/settingsStore";
import {
  CircleCheck,
  CircleDot,
  ClockArrowDown,
  ClockArrowUp,
  Eye,
  FolderOpen,
  RefreshCw,
  CalendarDays,
  ListX,
  ListFilter,
} from "lucide-react";
import { useStore } from "@nanostores/react";
import {
  ItemWrapper,
  SelItem,
  SwitchItem,
} from "@/components/ui/settingItem.jsx";
import Language from "@/components/Settings/components/Language.jsx";
import { useTranslation } from "react-i18next";
import SettingIcon from "@/components/ui/SettingIcon";
export default function General() {
  const {
    sortDirection,
    sortField,
    showHiddenFeeds,
    markAsReadOnScroll,
    syncInterval,
    defaultExpandCategory,
    showUnreadByDefault,
    readSessionCleanup,
    unreadFeedVisibility,
  } = useStore(settingsState);
  const { t } = useTranslation();
  return (
    <>
      <Language />
      <ItemWrapper title={t("settings.general.sync")}>
        <SelItem
          label={t("settings.general.syncInterval")}
          icon={
            <SettingIcon variant="default">
              <RefreshCw />
            </SettingIcon>
          }
          settingName="syncInterval"
          settingValue={syncInterval}
          options={[
            {
              value: "0",
              label: t("settings.general.syncOff"),
            },
            {
              value: "5",
              label: t("settings.general.sync5min"),
            },
            {
              value: "15",
              label: t("settings.general.sync15min"),
            },
            {
              value: "30",
              label: t("settings.general.sync30min"),
            },
            {
              value: "60",
              label: t("settings.general.sync1hour"),
            },
          ]}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.general.feeds")}>
        <SwitchItem
          label={t("settings.general.showHiddenFeeds")}
          icon={
            <SettingIcon variant="purple">
              <Eye />
            </SettingIcon>
          }
          settingName="showHiddenFeeds"
          settingValue={showHiddenFeeds}
        />
        <Separator />
        <SelItem
          label={t("settings.general.unreadFeedVisibility")}
          description={t("settings.general.unreadFeedVisibilityDescription")}
          icon={
            <SettingIcon variant="green">
              <ListFilter />
            </SettingIcon>
          }
          settingName="unreadFeedVisibility"
          settingValue={unreadFeedVisibility}
          options={[
            {
              value: "session",
              label: t("settings.general.unreadFeedVisibilitySession"),
            },
            {
              value: "strict",
              label: t("settings.general.unreadFeedVisibilityStrict"),
            },
            {
              value: "all",
              label: t("settings.general.unreadFeedVisibilityAll"),
            },
          ]}
        />
        <Separator />
        <SwitchItem
          label={t("settings.general.defaultExpandCategory")}
          icon={
            <SettingIcon variant="blue">
              <FolderOpen />
            </SettingIcon>
          }
          settingName="defaultExpandCategory"
          settingValue={defaultExpandCategory}
        />
      </ItemWrapper>
      <ItemWrapper title={t("settings.general.articleList")}>
        <SelItem
          label={t("settings.general.sortItems")}
          icon={
            <SettingIcon variant="blue">
              {sortDirection === "desc" ? <ClockArrowDown /> : <ClockArrowUp />}
            </SettingIcon>
          }
          settingName="sortDirection"
          settingValue={sortDirection}
          options={[
            {
              value: "desc",
              label: t("settings.general.sortDesc"),
            },
            {
              value: "asc",
              label: t("settings.general.sortAsc"),
            },
          ]}
        />
        <Separator />
        <SelItem
          label={t("settings.general.sortField")}
          icon={
            <SettingIcon variant="blue">
              <CalendarDays />
            </SettingIcon>
          }
          settingName="sortField"
          settingValue={sortField}
          options={[
            {
              value: "published_at",
              label: t("settings.general.sortByPublishDate"),
            },
            {
              value: "created_at",
              label: t("settings.general.sortByCreateDate"),
            },
          ]}
        />
        <Separator />
        <SwitchItem
          label={t("settings.general.showUnreadByDefault")}
          description={t("settings.general.showUnreadByDefaultDescription")}
          icon={
            <SettingIcon variant="amber">
              <CircleDot className="p-1 fill-current" />
            </SettingIcon>
          }
          settingName="showUnreadByDefault"
          settingValue={showUnreadByDefault}
        />
        <Separator />
        <SwitchItem
          label={t("settings.general.markAsReadOnScroll")}
          icon={
            <SettingIcon variant="red">
              <CircleCheck />
            </SettingIcon>
          }
          settingName="markAsReadOnScroll"
          settingValue={markAsReadOnScroll}
        />
        <Separator />
        <SelItem
          label={t("settings.general.readSessionCleanup")}
          description={t("settings.general.readSessionCleanupDescription")}
          icon={
            <SettingIcon variant="green">
              <ListX />
            </SettingIcon>
          }
          settingName="readSessionCleanup"
          settingValue={readSessionCleanup}
          options={[
            {
              value: "immediate",
              label: t("settings.general.readSessionCleanupImmediate"),
            },
            {
              value: "onLeave",
              label: t("settings.general.readSessionCleanupOnLeave"),
            },
            {
              value: "onRefresh",
              label: t("settings.general.readSessionCleanupOnRefresh"),
            },
          ]}
        />
      </ItemWrapper>
    </>
  );
}
