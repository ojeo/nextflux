import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { RefreshCw } from "lucide-react";
import { useStore } from "@nanostores/react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import {
  readingSessionRefreshing,
  refreshReadingSession,
} from "@/stores/readingSessionStore.js";
export default function RefreshListButton() {
  const { t } = useTranslation();
  const refreshing = useStore(readingSessionRefreshing);
  return (
    <Tooltip>
      <TooltipTrigger
        closeOnClick={false}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            aria-label={t("articleList.refreshList")}
            aria-busy={refreshing}
            onClick={() => refreshReadingSession()}
          >
            <RefreshCw
              className={cn(
                "size-4 text-muted-foreground",
                refreshing && "animate-spin",
              )}
            />
          </Button>
        }
      />
      <TooltipContent>{t("articleList.refreshList")}</TooltipContent>
    </Tooltip>
  );
}
