import * as React from "react";
import { useEffect, useRef, useState } from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "@/lib/utils";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { isClipboardApiAvailable, readText, copyText } from "@/lib/clipboard";
import { Copy, Scissors, ClipboardPaste, Type } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useMessage } from "@/components/providers/message";

type TextInputElement = HTMLInputElement | HTMLTextAreaElement;

/** 只有文本类 input / textarea 才支持选区读写（checkbox、file 等没有 selectionStart）。 */
function isTextInputElement(target: Element | null): target is TextInputElement {
  if (!target) return false;
  if (target instanceof HTMLTextAreaElement) return true;
  if (!(target instanceof HTMLInputElement)) return false;
  const type = target.type;
  return (
    type === "text" ||
    type === "search" ||
    type === "url" ||
    type === "tel" ||
    type === "password" ||
    type === "email"
  );
}

function selectedTextOf(element: TextInputElement): string {
  const start = element.selectionStart ?? 0;
  const end = element.selectionEnd ?? 0;
  return element.value.slice(start, end);
}

/**
 * 用原生 value setter 改写值并派发 input 事件。
 * 不走 execCommand("insertText")：打开右键菜单后焦点在菜单上，insertText 会落空；
 * 这样写 React 受控组件也能经 onChange 收到新值。
 */
function replaceSelection(element: TextInputElement, insertText: string): void {
  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? start;
  const nextValue = element.value.slice(0, start) + insertText + element.value.slice(end);
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (setter) setter.call(element, nextValue);
  else element.value = nextValue;
  element.focus();
  const caret = start + insertText.length;
  element.setSelectionRange(caret, caret);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

export function GlobalTextContextMenu() {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ getBoundingClientRect: () => DOMRect } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [isEditable, setIsEditable] = useState(false);
  /** 右键命中的可编辑元素：菜单打开会抢焦点，后续操作直接作用于这个元素。 */
  const editableRef = useRef<HTMLElement | null>(null);
  const handleOpenChange: NonNullable<MenuPrimitive.Root.Props["onOpenChange"]> = (
    nextOpen,
    eventDetails,
  ) => {
    if (nextOpen) {
      setOpen(true);
      return;
    }

    const reason = eventDetails.reason;
    if (reason === "outside-press" || reason === "escape-key" || reason === "item-press") {
      setOpen(false);
    }
  };

  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;

      const target = e.target as HTMLElement;
      if (
        target &&
        typeof target.closest === "function" &&
        target.closest('[data-slot="context-menu-trigger"]')
      ) {
        return;
      }
      e.preventDefault();

      const textInput = isTextInputElement(target) ? target : null;
      const contentEditable = !textInput && target?.isContentEditable ? target : null;
      const editableElement: HTMLElement | null = textInput ?? contentEditable;
      const editable = editableElement !== null;

      setAnchor({
        getBoundingClientRect: () =>
          DOMRect.fromRect({
            x: e.clientX,
            y: e.clientY,
            width: 0,
            height: 0,
          }),
      });

      requestAnimationFrame(() => {
        const selectionObj = window.getSelection();
        const selection = selectionObj?.toString() || "";
        let nextHasSelection = textInput
          ? selectedTextOf(textInput).trim().length > 0
          : selection.trim().length > 0;

        // A selection may persist from elsewhere in the document (e.g. text
        // selected in chat-area while right-clicking the sidebar). Only treat
        // it as a real selection if the click actually landed on it.
        if (!textInput && nextHasSelection && selectionObj && target instanceof Node) {
          if (!selectionObj.containsNode(target, true)) {
            nextHasSelection = false;
          }
        }
        if (!nextHasSelection && !editable) {
          editableRef.current = null;
          setOpen(false);
          return;
        }
        editableRef.current = editableElement;
        setHasSelection(nextHasSelection);
        setIsEditable(editable);
        setOpen(true);
      });
    };

    document.addEventListener("contextmenu", handleContextMenu);
    return () => document.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  if (!open) return null;

  const handleSelectAll = () => {
    const element = editableRef.current;
    if (isTextInputElement(element) && element.isConnected) {
      element.focus();
      element.select();
    } else if (element?.isConnected && element.isContentEditable) {
      element.focus();
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } else {
      document.execCommand("selectAll");
    }
    setOpen(false);
  };

  const handleCut = () => {
    const element = editableRef.current;
    if (isTextInputElement(element) && element.isConnected) {
      const text = selectedTextOf(element);
      if (text) {
        void copyText(text).then((ok) => {
          if (ok) replaceSelection(element, "");
        });
      }
    } else if (element?.isConnected && element.isContentEditable) {
      const text = window.getSelection()?.toString() || "";
      void copyText(text).then((ok) => {
        if (!ok) return;
        element.focus();
        document.execCommand("delete");
      });
    } else {
      document.execCommand("cut");
    }
    setOpen(false);
  };

  const handleCopy = () => {
    const element = editableRef.current;
    const text =
      isTextInputElement(element) && element.isConnected
        ? selectedTextOf(element)
        : (window.getSelection()?.toString() ?? "");
    void copyText(text);
    setOpen(false);
  };

  const handlePaste = async () => {
    const element = editableRef.current;
    const text = await readText();
    setOpen(false);
    if (text === null) {
      toast.error(t("contextMenu.pasteFailed", "Could not read the clipboard."));
      return;
    }
    if (isTextInputElement(element) && element.isConnected) {
      replaceSelection(element, text);
      return;
    }
    if (element?.isConnected && element.isContentEditable) {
      element.focus();
      document.execCommand("insertText", false, text);
    }
  };

  return (
    <MenuPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          anchor={anchor}
          className="isolate z-50 outline-none"
          side="bottom"
          align="start"
        >
          <MenuPrimitive.Popup
            className={cn(
              "z-50 max-h-(--available-height) min-w-38 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover py-1 px-1 space-y-0.5 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            )}
          >
            {isEditable && (
              <DropdownMenuItem onClick={handleSelectAll}>
                <Type />
                {t("contextMenu.selectAll", "Select All")}
              </DropdownMenuItem>
            )}
            {isEditable && <DropdownMenuSeparator />}
            {isEditable && (
              <DropdownMenuItem onClick={handleCut}>
                <Scissors />
                {t("contextMenu.cut", "Cut")}
              </DropdownMenuItem>
            )}
            {(hasSelection || isEditable) && (
              <DropdownMenuItem onClick={handleCopy}>
                <Copy />
                {t("contextMenu.copy", "Copy")}
              </DropdownMenuItem>
            )}
            {isEditable && isClipboardApiAvailable() && (
              <DropdownMenuItem onClick={() => void handlePaste()}>
                <ClipboardPaste />
                {t("contextMenu.paste", "Paste")}
              </DropdownMenuItem>
            )}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}
