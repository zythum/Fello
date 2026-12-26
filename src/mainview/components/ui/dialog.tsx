import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"
import { useAppStore } from "../../store"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/70 transition-none duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    >
      <div
        className="absolute left-0 top-0 right-0 h-12"
        style={{ WebkitAppRegion: "drag" }}
      ></div>
    </DialogPrimitive.Backdrop>
  )
}

function DialogContent({
  className,
  bodyClassName,
  children,
  showCloseButton = true,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** 内层滚动内容容器的额外 class（如调整 header / body / footer 之间的间距 gap-*）。 */
  bodyClassName?: string
}) {
  // 滚动后给吸顶的 header 加一条分界，避免滚动内容与 header 混在一起
  const [scrolled, setScrolled] = React.useState(false);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          // 窄屏（< md）统一全屏；桌面端（≥ md）居中卡片
          "fixed z-50 flex w-full flex-col overflow-hidden bg-popover text-sm text-popover-foreground ring-1 ring-foreground/10 outline-none shadow-lg transition-none duration-100",
          // 窄屏全屏用 visualViewport 高度，软键盘弹出时 footer 会跟着上移不被挡住
          "max-md:inset-x-0 max-md:top-[var(--fello-vv-top,0px)] max-md:h-[var(--fello-vv-height,100dvh)] max-md:max-h-none max-md:max-w-none max-md:rounded-none",
          "md:top-1/2 md:left-1/2 md:max-h-[calc(100dvh-2rem)] md:max-w-sm md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl",
          // 窄屏全屏只从底部滑入/滑出（不做整体淡入淡出，避免半透明时透出背后的列表显得“闪”）；桌面端保留淡入 + 缩放
          "data-open:animate-in data-closed:animate-out",
          "max-md:data-open:slide-in-from-bottom max-md:data-closed:slide-out-to-bottom",
          "md:data-open:fade-in-0 md:data-closed:fade-out-0 md:data-open:zoom-in-95 md:data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {/* 头部 / 主体 / 底部统一放进可滚动容器：头部、底部 sticky 固定，只滚中间；
            窄屏全屏时 body 用 grow 撑满、footer 用 mt-auto 贴底（内容不足也贴底）。
            这里不用 ScrollArea：弹窗高度是 auto + max-h，ScrollArea 的 viewport 依赖定高容器，
            在这里撑不开；原生滚动 + 隐藏滚动条可随内容自适应。 */}
        <div
          data-slot="dialog-body"
          data-scrolled={scrolled ? "" : undefined}
          onScroll={(event) => {
            const next = event.currentTarget.scrollTop > 0;
            if (next !== scrolled) setScrolled(next);
          }}
          className={cn(
            "flex min-h-0 grow shrink flex-col gap-4 overflow-y-auto overscroll-contain p-4",
            bodyClassName
          )}
        >
          {children}
        </div>
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2 right-2 z-20"
                size="icon-sm"
                // 与 Sheet 关闭按钮一致：靠近窗口顶部拖拽区，必须显式排除在拖拽区外
                style={{ WebkitAppRegion: "no-drag" }}
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  const isMacApp = useAppStore((s) => s.isMacApp)
  const isFullScreen = useAppStore((s) => s.isFullScreen)
  // 窄屏下弹窗铺满整个窗口：macOS 窗口化时标题要让开左上角的红绿灯
  const reserveMacTrafficLightSpace = isMacApp && !isFullScreen
  return (
    // 头部固定在弹窗顶部（-mx-4 -mt-4 抵消 body 的 p-4，滚动内容从它下面穿过）。
    // 吸顶区只放标题：描述等介绍性内容放到 DialogHeader 外，随正文一起滚动。
    <div
      data-slot="dialog-header"
      className={cn(
        "sticky -top-4 z-10 -mx-4 -mt-4 flex shrink-0 flex-col gap-2 bg-popover px-4 pt-4 max-md:pt-[max(1rem,env(safe-area-inset-top))] max-md:pb-3",
        reserveMacTrafficLightSpace && "max-md:pl-22",
        className
      )}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "sticky -bottom-4 z-10 -mx-4 -mb-4 mt-auto flex shrink-0 flex-col-reverse gap-2 border-t bg-[color-mix(in_oklch,var(--muted)_50%,var(--popover))] p-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] md:flex-row md:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        // 窄屏全屏时描述紧跟标题栏：用负 margin 吃掉一部分 dialog-body 的 gap-4
        "text-sm text-muted-foreground max-md:-mt-3 *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
