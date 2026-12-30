import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "@nanostores/react";
import { toast } from "sonner";
import { LOGOUT_NOTICE_KEY } from "@/services/accountCleanup.js";
import { consumeDesktopNotices } from "@/desktop/credentials.js";
import { databaseNotice } from "@/db/database.js";

export default function SessionNotices() {
  const { t } = useTranslation();
  const $databaseNotice = useStore(databaseNotice);
  useEffect(() => {
    try {
      if (sessionStorage.getItem(LOGOUT_NOTICE_KEY)) {
        sessionStorage.removeItem(LOGOUT_NOTICE_KEY);
        toast.warning(t("auth.logoutCleanupWarning"), { duration: 15_000 });
      }
    } catch {
      /* Notices must not prevent loading the login screen. */
    }
    for (const key of consumeDesktopNotices()) {
      toast.warning(t(key), { duration: 15_000 });
    }
  }, [t]);
  useEffect(() => {
    if (!$databaseNotice) {
      toast.dismiss("database-notice");
      return;
    }
    if ($databaseNotice.key === "database.migrating") {
      toast.loading(t($databaseNotice.key), {
        id: "database-notice",
        duration: Infinity,
      });
      return;
    }
    const options = { id: "database-notice", duration: 15_000 };
    if ($databaseNotice.key === "database.openFailed") {
      toast.error(t($databaseNotice.key), options);
    } else {
      toast.warning(t($databaseNotice.key), options);
    }
  }, [$databaseNotice, t]);
  return null;
}