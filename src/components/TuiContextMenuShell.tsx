import * as React from "react";
import { useEffect, useRef } from "react";
import { Icon, IconName } from "@blueprintjs/core";

export interface TuiContextMenuItem {
  id: string;
  label: string;
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  className?: string;
  title?: string;
  onSelect?: () => void;
}

export interface TuiContextMenuShellProps {
  isOpen: boolean;
  x?: number;
  y?: number;
  ariaLabel?: string;
  header?: React.ReactNode;
  items?: TuiContextMenuItem[];
  onClose: () => void;
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}

function getEnabledMenuItems(root: HTMLElement | null): HTMLElement[] {
  if (!root || typeof root.querySelectorAll !== "function") {
    return [];
  }
  const nodes = Array.from(
    root.querySelectorAll('[role="menuitem"]')
  ) as HTMLElement[];
  return nodes.filter((el) => {
    if (!el) return false;
    if ((el as any).disabled) return false;
    if (el.getAttribute?.("aria-disabled") === "true") return false;
    if (el.classList?.contains?.("bp4-disabled")) return false;
    return true;
  });
}

export const TuiContextMenuShell: React.FC<TuiContextMenuShellProps> = ({
  isOpen,
  x = 0,
  y = 0,
  ariaLabel = "Context menu",
  header,
  items,
  onClose,
  restoreFocusRef,
  className,
  style,
  children,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const openingEvent =
      typeof window !== "undefined" ? (window as any).event : undefined;

    triggerRef.current =
      restoreFocusRef?.current ||
      (typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null);

    const focusTimer =
      typeof setTimeout === "function"
        ? setTimeout(() => {
            const enabled = getEnabledMenuItems(menuRef.current);
            try {
              enabled[0]?.focus?.({ preventScroll: true });
            } catch {
              enabled[0]?.focus?.();
            }
          }, 0)
        : null;

    const handleCloseOutside = (e?: Event) => {
      if (openingEvent && e === openingEvent) {
        return;
      }
      onCloseRef.current();
    };

    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Esc") {
        e.preventDefault?.();
        e.stopPropagation?.();
        onCloseRef.current();
        const restoreEl = restoreFocusRef?.current || triggerRef.current;
        restoreEl?.focus?.();
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("click", handleCloseOutside);
      window.addEventListener("contextmenu", handleCloseOutside);
      window.addEventListener("keydown", handleWindowKeyDown);
      window.addEventListener("wheel", handleCloseOutside);
      window.addEventListener("scroll", handleCloseOutside, { capture: true });
    }

    return () => {
      if (focusTimer !== null && typeof clearTimeout === "function") {
        clearTimeout(focusTimer);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("click", handleCloseOutside);
        window.removeEventListener("contextmenu", handleCloseOutside);
        window.removeEventListener("keydown", handleWindowKeyDown);
        window.removeEventListener("wheel", handleCloseOutside);
        window.removeEventListener("scroll", handleCloseOutside, { capture: true });
      }
    };
  }, [isOpen, restoreFocusRef]);

  if (!isOpen) {
    return null;
  }

  const winW = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
  const winH = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const left = Math.max(8, Math.min(safeX, winW - 250));
  const top = Math.max(8, Math.min(safeY, winH - 280));

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const enabled = getEnabledMenuItems(menuRef.current);
    if (enabled.length === 0) return;

    const activeEl =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;
    const curIdx = activeEl ? enabled.indexOf(activeEl) : -1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      enabled[(curIdx + 1) % enabled.length]?.focus?.();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      enabled[(curIdx - 1 + enabled.length) % enabled.length]?.focus?.();
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      enabled[0]?.focus?.();
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      enabled[enabled.length - 1]?.focus?.();
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      if (curIdx >= 0 && enabled[curIdx]) {
        enabled[curIdx].click?.();
      }
      return;
    }
    if (e.key === "Escape" || e.key === "Esc") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      const restoreEl = restoreFocusRef?.current || triggerRef.current;
      restoreEl?.focus?.();
      return;
    }

    // Type-ahead single-character match across menu items
    if (
      e.key.length === 1 &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      /\S/.test(e.key)
    ) {
      const ch = e.key.toLowerCase();
      for (let offset = 1; offset <= enabled.length; offset++) {
        const candidate = enabled[(Math.max(0, curIdx) + offset) % enabled.length];
        const labelText = (candidate.textContent || "").trim().toLowerCase();
        if (labelText.startsWith(ch)) {
          e.preventDefault();
          e.stopPropagation();
          candidate.focus?.();
          return;
        }
      }
    }
  };

  const classes = ["pulex-context-menu"];
  if (className) classes.push(className);

  return (
    <div
      ref={menuRef}
      className={classes.join(" ")}
      role="menu"
      aria-label={ariaLabel}
      style={{
        position: "fixed",
        left,
        top,
        zIndex: 2700,
        ...style,
      }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={handleMenuKeyDown}
    >
      {header && <div className="pulex-context-menu-header">{header}</div>}
      {items
        ? items.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && (
                <div role="separator" className="pulex-context-menu-divider bp4-menu-divider" />
              )}
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={item.disabled ? "true" : undefined}
                disabled={item.disabled}
                title={item.disabled && item.disabledReason ? item.disabledReason : item.title}
                className={[
                  "pulex-context-menu-item",
                  "bp4-menu-item",
                  item.disabled ? "bp4-disabled" : "",
                  item.danger ? "bp4-intent-danger" : "",
                  item.className || "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => {
                  if (item.disabled) return;
                  onClose();
                  item.onSelect?.();
                }}
              >
                {item.icon && (
                  <span className="pulex-context-menu-icon">
                    <Icon icon={item.icon} size={13} />
                  </span>
                )}
                <span className="pulex-context-menu-label bp4-fill bp4-text-overflow-ellipsis">
                  <span>{item.label}</span>
                  {item.disabled && item.disabledReason && (
                    <span className="pulex-context-menu-reason">
                      {item.disabledReason}
                    </span>
                  )}
                </span>
                {item.shortcut && (
                  <span className="bp4-menu-item-label">{item.shortcut}</span>
                )}
              </button>
            </React.Fragment>
          ))
        : children}
    </div>
  );
};
