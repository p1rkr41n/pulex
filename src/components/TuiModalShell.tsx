import * as React from "react";
import { useEffect, useId, useRef } from "react";
import { FocusZone, getFocusZone, setFocusZone } from "../keyboardNav";

export const PULEX_CONFIRM_DANGER_INPUT_CLASS = "pulex-confirm-danger-input";

export interface TuiModalShellProps {
  isOpen: boolean;
  role?: "dialog" | "alertdialog";
  variant?: "default" | "confirm-danger";
  title?: React.ReactNode;
  titleId?: string;
  descriptionId?: string;
  ariaLabel?: string;
  onClose: () => void;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  cancelFocusRef?: React.RefObject<HTMLElement | null>;
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  className?: string;
  backdropClassName?: string;
  dialogClassName?: string;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  showHeader?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled]):not([aria-disabled='true'])",
  "a[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function getFocusableElements(root: HTMLElement | null): HTMLElement[] {
  if (!root || typeof root.querySelectorAll !== "function") {
    return [];
  }
  const candidates = Array.from(
    root.querySelectorAll(FOCUSABLE_SELECTOR)
  ) as HTMLElement[];
  return candidates.filter((el) => {
    if (!el || (el as any).disabled) return false;
    if (el.getAttribute?.("aria-hidden") === "true") return false;
    if (el.getAttribute?.("tabindex") === "-1") return false;
    return true;
  });
}

function findSafeCancelButton(root: HTMLElement | null): HTMLElement | null {
  if (!root || typeof root.querySelectorAll !== "function") {
    return null;
  }
  const explicit = root.querySelector?.(
    "[data-pulex-modal-cancel]"
  ) as HTMLElement | null;
  if (explicit && !(explicit as any).disabled) {
    return explicit;
  }
  const buttons = Array.from(
    root.querySelectorAll("button:not([disabled])")
  ) as HTMLElement[];
  for (const btn of buttons) {
    const txt = (btn.textContent || "").trim();
    if (/^cancel$/i.test(txt) || /^stay$/i.test(txt) || /^close$/i.test(txt)) {
      return btn;
    }
  }
  return null;
}

export const TuiModalShell: React.FC<TuiModalShellProps> = ({
  isOpen,
  role = "dialog",
  variant = "default",
  title,
  titleId,
  descriptionId,
  ariaLabel,
  onClose,
  initialFocusRef,
  cancelFocusRef,
  restoreFocusRef,
  className,
  backdropClassName,
  dialogClassName,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  showHeader = true,
  footer,
  children,
}) => {
  const autoId = useId();
  const resolvedTitleId = titleId || `pulex-modal-title-${autoId}`;
  const shellRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const prevActiveRef = useRef<HTMLElement | null>(null);
  const prevZoneRef = useRef<FocusZone>("grid");
  const inertNodesRef = useRef<HTMLElement[]>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    prevActiveRef.current =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    prevZoneRef.current = getFocusZone();

    const markedInert: HTMLElement[] = [];
    const shellEl = shellRef.current;
    if (shellEl && typeof document !== "undefined") {
      let cur: HTMLElement | null = shellEl;
      while (cur && cur.parentElement && cur !== document.body) {
        const parentEl: HTMLElement = cur.parentElement;
        const siblings = Array.from(parentEl.children || []) as HTMLElement[];
        for (const sib of siblings) {
          if (sib === cur || sib.tagName === "SCRIPT" || sib.tagName === "STYLE") {
            continue;
          }
          const alreadyInert =
            (sib as any).inert === true ||
            (typeof sib.hasAttribute === "function" && sib.hasAttribute("inert"));
          if (!alreadyInert) {
            try {
              (sib as any).inert = true;
              sib.setAttribute?.("inert", "");
              markedInert.push(sib);
            } catch {
              // Ignore in minimal DOM shims
            }
          }
        }
        cur = parentEl;
      }
    }
    inertNodesRef.current = markedInert;

    const focusInitialTarget = () => {
      const dialogEl = dialogRef.current;
      if (initialFocusRef?.current) {
        initialFocusRef.current.focus?.();
        return;
      }
      if (variant === "confirm-danger") {
        const cancelTarget =
          cancelFocusRef?.current || findSafeCancelButton(dialogEl);
        if (cancelTarget) {
          cancelTarget.focus?.();
          return;
        }
      }
      const focusables = getFocusableElements(dialogEl);
      if (focusables.length > 0) {
        focusables[0].focus?.();
      } else {
        dialogEl?.focus?.();
      }
    };

    const focusTimer =
      typeof setTimeout === "function" ? setTimeout(focusInitialTarget, 0) : null;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key || "";
      const code = e.code || "";
      const hasMod = Boolean(e.ctrlKey || e.metaKey);

      if (
        closeOnEscape &&
        !hasMod &&
        !e.altKey &&
        (key === "Escape" || key === "Esc" || code === "Escape")
      ) {
        e.preventDefault?.();
        e.stopPropagation?.();
        if (typeof (e as any).stopImmediatePropagation === "function") {
          (e as any).stopImmediatePropagation();
        }
        onCloseRef.current();
        return;
      }

      if (key === "Tab" || code === "Tab") {
        const dialogEl = dialogRef.current;
        const focusables = getFocusableElements(dialogEl);
        if (focusables.length === 0) {
          e.preventDefault?.();
          dialogEl?.focus?.();
          return;
        }
        const activeEl =
          typeof document !== "undefined"
            ? (document.activeElement as HTMLElement | null)
            : null;
        const idx = activeEl ? focusables.indexOf(activeEl) : -1;
        let nextIdx: number;
        if (e.shiftKey) {
          nextIdx = idx <= 0 ? focusables.length - 1 : idx - 1;
        } else {
          nextIdx = idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1;
        }
        e.preventDefault?.();
        e.stopPropagation?.();
        focusables[nextIdx]?.focus?.();
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      if (focusTimer !== null && typeof clearTimeout === "function") {
        clearTimeout(focusTimer);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", handleKeyDown, true);
      }
      for (const el of inertNodesRef.current) {
        try {
          (el as any).inert = false;
          el.removeAttribute?.("inert");
        } catch {
          // Ignore in minimal DOM shims
        }
      }
      inertNodesRef.current = [];

      const restoreTarget = restoreFocusRef?.current || prevActiveRef.current;
      if (restoreTarget && typeof restoreTarget.focus === "function") {
        try {
          restoreTarget.focus();
        } catch {
          // Ignore focus restore errors if element unmounted
        }
      }
      setFocusZone(prevZoneRef.current);
    };
  }, [isOpen, variant, closeOnEscape, initialFocusRef, cancelFocusRef, restoreFocusRef]);

  if (!isOpen) {
    return null;
  }

  const isAlert = role === "alertdialog" || variant === "confirm-danger";
  const shellClasses = ["pulex-tui-modal-shell"];
  if (className) shellClasses.push(className);

  const backdropClasses = ["pulex-tui-modal-backdrop"];
  if (backdropClassName) backdropClasses.push(backdropClassName);

  const dialogClasses = ["pulex-tui-modal-dialog"];
  if (isAlert) dialogClasses.push("pulex-modal-alert");
  if (dialogClassName) dialogClasses.push(dialogClassName);

  return (
    <div
      ref={shellRef}
      className={shellClasses.join(" ")}
      data-zone="modal"
      data-modal-variant={variant}
      role={role}
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabel ? undefined : title !== undefined ? resolvedTitleId : undefined}
      aria-describedby={descriptionId}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div
        className={backdropClasses.join(" ")}
        onClick={(e) => {
          e.stopPropagation();
          if (closeOnBackdropClick) {
            onClose();
          }
        }}
      />
      <div
        ref={dialogRef}
        className={dialogClasses.join(" ")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        {showHeader && title !== undefined && (
          <div className="pulex-tui-modal-header">
            <h2 id={resolvedTitleId} className="pulex-tui-modal-title">
              {title}
            </h2>
            <button
              type="button"
              className="pulex-tui-modal-close"
              aria-label="Close dialog"
              onClick={onClose}
            >
              ×
            </button>
          </div>
        )}
        <div className="pulex-tui-modal-body">{children}</div>
        {footer && <div className="pulex-tui-modal-footer">{footer}</div>}
      </div>
    </div>
  );
};
