import * as React from "react";
import { useEffect, useState } from "react";
import {
  closeKeymapOverlay,
  isKeymapOverlayOpen,
  subscribeKeymapOverlay,
  TUI_KEYMAP_SECTIONS,
} from "../keyboardNav";

const GLOBAL_CTRL_SHORTCUTS: ReadonlyArray<{ keys: string; label: string }> = [
  { keys: "Ctrl+T", label: "New tab" },
  { keys: "Ctrl+W", label: "Close tab" },
  { keys: "Ctrl+Tab", label: "Switch tab" },
  { keys: "Ctrl+1..9", label: "Jump to tab" },
  { keys: "Ctrl+F", label: "Filter" },
  { keys: "Ctrl+O", label: "Open" },
  { keys: "Ctrl+R", label: "Reload" },
  { keys: "Ctrl+B", label: "Sidebar" },
  { keys: "Ctrl+Shift+H", label: "Hidden cols" },
  { keys: "Ctrl+0/=/−", label: "Zoom" },
  { keys: "F5", label: "Reload" },
];

export const KeymapOverlay: React.FC = () => {
  const [isOpen, setIsOpen] = useState<boolean>(() => isKeymapOverlayOpen());

  useEffect(() => {
    return subscribeKeymapOverlay((open) => {
      setIsOpen(open);
    });
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key || "";
      const code = e.code || "";
      const hasMod = Boolean(e.ctrlKey || e.metaKey);

      const isEsc = !hasMod && !e.altKey && (key === "Escape" || key === "Esc" || code === "Escape");
      const isPlainQuestion = !hasMod && !e.altKey && key === "?";
      const isAltQuestion =
        !hasMod &&
        e.altKey &&
        (key === "?" || (e.shiftKey && (code === "Slash" || key === "/")));

      if (isEsc || isPlainQuestion || isAltQuestion) {
        e.preventDefault?.();
        e.stopPropagation?.();
        if (typeof (e as any).stopImmediatePropagation === "function") {
          (e as any).stopImmediatePropagation();
        }
        closeKeymapOverlay();
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("keydown", handleKeyDown, true);
      }
    };
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="pulex-keymap-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts"
    >
      <div
        className="pulex-keymap-backdrop"
        onClick={() => closeKeymapOverlay()}
      />
      <div className="pulex-keymap-dialog">
        <div className="pulex-keymap-header">
          <h2 className="pulex-keymap-title">Keyboard Shortcuts</h2>
          <button
            type="button"
            className="pulex-keymap-close"
            aria-label="Close Keyboard Shortcuts"
            onClick={() => closeKeymapOverlay()}
          >
            Esc / Close
          </button>
        </div>

        <div className="pulex-keymap-grid">
          {TUI_KEYMAP_SECTIONS.map((section) => (
            <section
              key={section.id}
              className={`pulex-keymap-section pulex-keymap-group-${section.group}`}
            >
              <div className="pulex-keymap-section-title">{section.title}</div>
              {section.items.map((item) => (
                <div key={item.keys} className="pulex-keymap-row">
                  <kbd className="pulex-keymap-kbd">{item.keys}</kbd>
                  <span className="pulex-keymap-desc">{item.description}</span>
                </div>
              ))}
            </section>
          ))}
        </div>

        <div className="pulex-keymap-footer">
          <span>Global:</span>
          {GLOBAL_CTRL_SHORTCUTS.map((item) => (
            <span
              key={item.keys}
              style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
            >
              <kbd className="pulex-keymap-kbd">{item.keys}</kbd>
              <span>{item.label}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
};
