import { useTranslation } from "react-i18next";
import { NotFancyLogo } from "@/components/Settings/components/NotFancyLogo.jsx";
import { Heart, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  getDesktopInfo,
  isDesktopRuntime,
  openDataDirectory,
} from "@/desktop/runtime.js";

export default function About() {
  const { t } = useTranslation();
  const desktop = isDesktopRuntime();
  const [desktopInfo, setDesktopInfo] = useState(null);

  useEffect(() => {
    if (!desktop) return undefined;
    let cancelled = false;
    getDesktopInfo()
      .then((info) => {
        if (!cancelled) setDesktopInfo(info);
      })
      .catch((error) => console.warn("Unable to read desktop info", error));
    return () => {
      cancelled = true;
    };
  }, [desktop]);

  const handleOpenDataDirectory = async () => {
    try {
      await openDataDirectory();
    } catch (error) {
      console.error(error);
      toast.error(t("about.openDataDirectoryFailed"));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <NotFancyLogo since={2025} />

      {/* Made with love section */}
      <div className="text-center text-muted-foreground px-3">
        Made with{" "}
        <span className="text-destructive">
          <Heart className="size-3 fill-current inline-block" />
        </span>{" "}
        by{" "}
        <a
          href="https://github.com/electh"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary hover:underline"
        >
          electh
        </a>
      </div>

      {/* Acknowledgments section */}
      <div className="flex flex-col gap-2 items-center px-3 pb-3 text-muted-foreground">
        {t("about.acknowledgments")}
        <div className="flex flex-col gap-0.5 items-center justify-center text-sm">
          <a
            href="https://reederapp.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            Reeder
          </a>
          <a
            href="https://www.heroui.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            HeroUI
          </a>
          <a
            href="https://ui.shadcn.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            shadcn/ui
          </a>
          <a
            href="https://videojs.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            Video.js
          </a>
          <a
            href="https://tailwindcss.com"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            TailwindCSS
          </a>
          <a
            href="https://react-photo-view.vercel.app"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            React-photo-view
          </a>
          <a
            href="https://virtuoso.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            Virtuoso
          </a>
        </div>
      </div>
      {desktop && (
        <div className="flex flex-col items-center gap-2 px-3 pb-3 text-center text-sm text-muted-foreground">
          <span>
            {t("about.desktopVersion", {
              version: desktopInfo?.version || "0.1.0",
            })}
          </span>
          {desktopInfo && (
            <span className="text-xs break-all">
              {t("about.webview2Runtime", {
                mode:
                  desktopInfo.runtimeMode === "fixed"
                    ? t("about.runtimeFixed")
                    : t("about.runtimeSystem"),
                version: desktopInfo.webview2Version || "-",
              })}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOpenDataDirectory}
          >
            <FolderOpen data-icon="inline-start" />
            {t("about.openDataDirectory")}
          </Button>
          {desktopInfo?.dataDir && (
            <span className="text-xs break-all">{desktopInfo.dataDir}</span>
          )}
        </div>
      )}
    </div>
  );
}
