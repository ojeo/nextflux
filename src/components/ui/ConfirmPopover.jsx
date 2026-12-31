import { useRef } from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

// 通用锚定式确认弹窗：不依赖任何业务 Store / API，业务逻辑由调用方负责。
export default function ConfirmPopover({
  open,
  onOpenChange,
  trigger,
  icon,
  title,
  description,
  confirmText,
  cancelText,
  onConfirm,
  onCancel,
  loading = false,
  disabled = false,
  variant = "destructive",
  side = "bottom",
  align = "end",
  sideOffset = 8,
  className,
}) {
  const { t } = useTranslation();
  const cancelRef = useRef(null);

  const requestClose = () => {
    if (loading) return;
    onCancel?.();
    onOpenChange?.(false);
  };

  const handleOpenChange = (nextOpen) => {
    if (!nextOpen) {
      if (loading) return;
      onCancel?.();
    }
    onOpenChange?.(nextOpen);
  };

  const destructive = variant === "destructive";

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger render={trigger} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          className="isolate z-50 outline-none"
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
          arrowPadding={8}
          collisionAvoidance={{
            side: "flip",
            align: "shift",
            fallbackAxisSide: "none",
          }}
        >
          <PopoverPrimitive.Popup
            data-slot="confirm-popover-content"
            initialFocus={cancelRef}
            className={cn(
              "group/confirm-popover relative w-[min(340px,calc(100vw-16px))] max-w-[calc(100vw-16px)] origin-(--transform-origin) rounded-2xl border border-border bg-popover p-4 text-popover-foreground shadow-custom-md outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
              className,
            )}
          >
            <PopoverPrimitive.Arrow className="absolute size-2.5 rotate-45 border-l border-t border-border bg-popover group-data-[side=top]/confirm-popover:border-l-0 group-data-[side=top]/confirm-popover:border-t-0 group-data-[side=top]/confirm-popover:border-r group-data-[side=top]/confirm-popover:border-b" />
            <div className="flex items-start gap-3">
              {icon ? (
                <span
                  className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-4"
                  aria-hidden="true"
                >
                  {icon}
                </span>
              ) : null}
              <PopoverPrimitive.Title className="min-w-0 flex-1 pt-0.5 break-words text-[15px] leading-snug font-semibold text-foreground">
                {title}
              </PopoverPrimitive.Title>
              <Button
                data-slot="confirm-popover-close"
                type="button"
                variant="ghost"
                size="icon-xs"
                className="rounded-full text-muted-foreground hover:text-foreground"
                aria-label={t("common.close")}
                disabled={loading}
                onClick={requestClose}
              >
                <X className="size-4" />
              </Button>
            </div>
            {description ? (
              <PopoverPrimitive.Description className="mt-2.5 break-words text-[13.5px] leading-relaxed text-muted-foreground">
                {description}
              </PopoverPrimitive.Description>
            ) : null}
            <div className="mt-4 flex items-center justify-end gap-2">
              <Button
                data-slot="confirm-popover-cancel"
                ref={cancelRef}
                type="button"
                variant="outline"
                size="sm"
                className="h-8 rounded-lg px-3"
                disabled={loading}
                onClick={requestClose}
              >
                {cancelText ?? t("common.cancel")}
              </Button>
              <Button
                data-slot="confirm-popover-confirm"
                type="button"
                variant={destructive ? "destructive" : "default"}
                size="sm"
                className={cn(
                  "h-8 rounded-lg px-3",
                  destructive &&
                    "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/90 dark:hover:bg-destructive/80",
                )}
                disabled={disabled || loading}
                aria-busy={loading}
                onClick={onConfirm}
              >
                {loading ? <Spinner data-icon="inline-start" /> : null}
                {loading ? t("common.processing") : confirmText}
              </Button>
            </div>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
