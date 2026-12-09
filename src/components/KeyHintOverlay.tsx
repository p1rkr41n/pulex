import * as React from "react";
import { useEffect, useRef, useState } from "react";
import {
  classifyElementGroup,
  closeHintOverlay,
  FocusZone,
  FunctionalColorGroup,
  generateHintCodes,
  getFocusZone,
  isHintOverlayOpen,
  setFocusZone,
  subscribeHintOverlay,
} from "../keyboardNav";

interface HintTargetItem {
  el: HTMLElement;
  code: string;
  group: FunctionalColorGroup;
  top: number;
  left: number;
  inActiveZone: boolean;
}

const HINT_TARGET_SELECTOR =
  'button, [role="tab"], [role="menuitem"], input, select, textarea, .slick-header-column, .project-file-row, .file-table-row, .project-accordion-header, [data-pulex-hint]';

const VALID_ZONES = new Set<FocusZone>([
  "grid",
  "projects",
  "pivot",
  "parse",
  "settings",
  "filter",
  "detail",
]);

function hasClass(el: any, cls: string): boolean {
  if (!el) return false;
  if (el.classList && typeof el.classList.contains === "function") {
    return el.classList.contains(cls);
  }
  if (typeof el.className === "string") {
    return el.className.split(/\s+/).includes(cls);
  }
  return false;
}

function getParentEl(el: any): any {
  return el?.parentElement ?? el?.parentNode ?? null;
}

function isHintCandidateVisible(el: any): boolean {
  if (!el) return false;
  if (el.disabled === true) return false;

  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
    if (tag === "INPUT") {
      const inputType = (el.getAttribute("type") || el.type || "").toLowerCase();
      if (inputType === "hidden") return false;
    }
  }

  let cur: any = el;
  let depth = 0;
  while (cur && depth < 64) {
    if (hasClass(cur, "pulex-hint-overlay") || hasClass(cur, "sidebar-collapsed")) {
      return false;
    }
    if (typeof cur.getAttribute === "function" && cur.getAttribute("aria-hidden") === "true") {
      return false;
    }
    if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden")) {
      return false;
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      try {
        const style = window.getComputedStyle(cur);
        if (
          style &&
          (style.display === "none" ||
            style.visibility === "hidden" ||
            style.opacity === "0")
        ) {
          return false;
        }
      } catch {
        // Ignore computed style errors in minimal DOM shims
      }
    }
    cur = getParentEl(cur);
    depth++;
  }

  return true;
}

function findZoneForElement(el: any): FocusZone | null {
  let cur: any = el;
  let depth = 0;
  while (cur && depth < 64) {
    if (typeof cur.getAttribute === "function") {
      const zoneAttr = cur.getAttribute("data-pulex-zone") as FocusZone | null;
      if (zoneAttr && VALID_ZONES.has(zoneAttr)) {
        return zoneAttr;
      }
    }
    cur = getParentEl(cur);
    depth++;
  }
  return null;
}

function triggerClick(el: HTMLElement): void {
  if (typeof el.click === "function") {
    el.click();
    return;
  }
  if (typeof el.dispatchEvent === "function" && typeof MouseEvent !== "undefined") {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }
}

function activateHintTarget(el: HTMLElement): void {
  closeHintOverlay();

  const zone = findZoneForElement(el);
  if (zone) {
    setFocusZone(zone);
  }

  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT") {
    const input = el as HTMLInputElement;
    const inputType = (
      (typeof input.getAttribute === "function" ? input.getAttribute("type") : null) ||
      input.type ||
      "text"
    ).toLowerCase();
    if (inputType === "checkbox" || inputType === "radio") {
      input.focus?.();
      triggerClick(input);
      return;
    }
    input.focus?.();
    input.select?.();
    return;
  }

  if (tag === "TEXTAREA") {
    const textarea = el as HTMLTextAreaElement;
    textarea.focus?.();
    textarea.select?.();
    return;
  }

  if (tag === "SELECT") {
    el.focus?.();
    return;
  }

  el.focus?.();
  triggerClick(el);
}

function collectHintTargets(): HintTargetItem[] {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
    return [];
  }

  const root = document.body || document;
  const rawNodes = Array.from(root.querySelectorAll(HINT_TARGET_SELECTOR)) as any[];
  const vw =
    typeof window !== "undefined" && typeof window.innerWidth === "number"
      ? window.innerWidth
      : 1440;
  const vh =
    typeof window !== "undefined" && typeof window.innerHeight === "number"
      ? window.innerHeight
      : 900;

  const activeZone = getFocusZone();
  const activeZoneTargets: Array<{ el: HTMLElement; top: number; left: number; inActiveZone: boolean }> = [];
  const otherTargets: Array<{ el: HTMLElement; top: number; left: number; inActiveZone: boolean }> = [];
  const seen = new Set<any>();
  let visibleCount = 0;

  for (const node of rawNodes) {
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (!isHintCandidateVisible(node)) continue;

    let top = 12 + visibleCount * 22;
    let left = 12;

    if (typeof node.getBoundingClientRect === "function") {
      try {
        const rect = node.getBoundingClientRect();
        if (rect && typeof rect.width === "number" && typeof rect.height === "number") {
          if (rect.width <= 0 || rect.height <= 0) {
            continue;
          }
          if (
            rect.bottom <= 0 ||
            rect.right <= 0 ||
            rect.top >= vh ||
            rect.left >= vw
          ) {
            continue;
          }
          top = Math.max(2, Math.min(vh - 20, rect.top - 4));
          left = Math.max(2, Math.min(vw - 28, rect.left - 2));
        }
      } catch {
        // Ignore rect errors in minimal DOM shims
      }
    }

    visibleCount++;
    const inActiveZone = findZoneForElement(node) === activeZone;
    const entry = { el: node as HTMLElement, top, left, inActiveZone };
    if (inActiveZone) {
      activeZoneTargets.push(entry);
    } else {
      otherTargets.push(entry);
    }
  }

  const orderedEntries = [...activeZoneTargets, ...otherTargets];
  const codes = generateHintCodes(orderedEntries.length);
  return orderedEntries.map((entry, idx) => ({
    el: entry.el,
    code: codes[idx] || String(idx + 1),
    group: classifyElementGroup(entry.el),
    top: entry.top,
    left: entry.left,
    inActiveZone: entry.inActiveZone,
  }));
}

export const KeyHintOverlay: React.FC = () => {
  const [isOpen, setIsOpen] = useState<boolean>(() => isHintOverlayOpen());
  const [targets, setTargets] = useState<HintTargetItem[]>([]);
  const [typed, setTyped] = useState<string>("");

  const targetsRef = useRef<HintTargetItem[]>([]);
  const typedRef = useRef<string>("");

  useEffect(() => {
    return subscribeHintOverlay((open) => {
      setIsOpen(open);
    });
  }, []);

  useEffect(() => {
    if (!isOpen) {
      targetsRef.current = [];
      typedRef.current = "";
      setTargets([]);
      setTyped("");
      return;
    }

    const collected = collectHintTargets();
    targetsRef.current = collected;
    typedRef.current = "";
    setTargets(collected);
    setTyped("");

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key || "";
      const keyLower = key.toLowerCase();
      const code = e.code || "";

      if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") {
        return;
      }

      e.preventDefault?.();
      e.stopPropagation?.();
      if (typeof (e as any).stopImmediatePropagation === "function") {
        (e as any).stopImmediatePropagation();
      }

      if (key === "Escape" || key === "Esc" || code === "Escape") {
        closeHintOverlay();
        return;
      }

      if (e.altKey && !e.ctrlKey && !e.metaKey && (keyLower === "f" || code === "KeyF")) {
        if (!e.repeat) {
          closeHintOverlay();
        }
        return;
      }

      if (key === "Backspace") {
        const next = typedRef.current.slice(0, -1);
        typedRef.current = next;
        setTyped(next);
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey && key.length === 1) {
        const next = typedRef.current + keyLower;
        const matches = targetsRef.current.filter((t) => t.code.startsWith(next));
        if (matches.length === 1 && matches[0].code === next) {
          activateHintTarget(matches[0].el);
          return;
        }
        if (matches.length > 0) {
          typedRef.current = next;
          setTyped(next);
        }
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("keydown", handleKeyDown, true);
    }

    let attachedCancel = false;
    const handleOutsideClick = () => {
      closeHintOverlay();
    };
    const timerId =
      typeof setTimeout === "function"
        ? setTimeout(() => {
            attachedCancel = true;
            if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
              window.addEventListener("mousedown", handleOutsideClick, true);
              window.addEventListener("click", handleOutsideClick, true);
            }
          }, 0)
        : null;

    return () => {
      if (timerId !== null && typeof clearTimeout === "function") {
        clearTimeout(timerId);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", handleKeyDown, true);
        if (attachedCancel) {
          window.removeEventListener("mousedown", handleOutsideClick, true);
          window.removeEventListener("click", handleOutsideClick, true);
        }
      }
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  const visibleTargets = typed
    ? targets.filter((t) => t.code.startsWith(typed))
    : targets;

  return (
    <div
      className="pulex-hint-overlay"
      role="presentation"
      aria-label="Spatial keyboard hints"
    >
      {visibleTargets.map((item) => (
        <div
          key={`${item.code}-${item.top}-${item.left}`}
          className={`pulex-hint-badge pulex-hint-group-${item.group}${
            item.inActiveZone ? " is-active-zone-hint" : ""
          }`}
          style={{ top: `${item.top}px`, left: `${item.left}px` }}
        >
          {typed.length > 0 ? (
            <>
              <span className="pulex-hint-matched">
                {item.code.slice(0, typed.length)}
              </span>
              <span>{item.code.slice(typed.length)}</span>
            </>
          ) : (
            item.code
          )}
        </div>
      ))}
      <div className="pulex-hint-bar" aria-live="polite">
        {`HINTS: ${typed} · Esc cancel`}
      </div>
    </div>
  );
};
