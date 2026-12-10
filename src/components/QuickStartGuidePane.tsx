import * as React from "react";
import { Button, Icon } from "@blueprintjs/core";
import { StateRef } from "oneref";
import { AppState } from "../AppState";
import { addFilesToActiveProject, openSampleDataset } from "../appCommands";
import { TUI_KEYMAP_SECTIONS } from "../keyboardNav";

export interface QuickStartGuidePaneProps {
  stateRef: StateRef<AppState>;
  tabId?: string;
}

const GETTING_STARTED_STEPS: ReadonlyArray<{
  step: string;
  title: string;
  desc: string;
}> = [
  {
    step: "1",
    title: "Load forensic or tabular data",
    desc: "Drop CSV, Parquet, JSONL, EVTX, or SQLite files into the window, use Add files (Ctrl+O), or open the built-in sample dataset.",
  },
  {
    step: "2",
    title: "Filter & search at high speed",
    desc: "Open the Filter drawer (Ctrl+F or /) for structured rules and Raw SQL WHERE clauses, or press Ctrl+K for the Command Palette.",
  },
  {
    step: "3",
    title: "Pivot & extract structured fields",
    desc: "Group rows in Pivot (2) and extract JSON or regex capture groups into columns with Parse (3).",
  },
  {
    step: "4",
    title: "Inspect rows & drive by keyboard",
    desc: "Press Enter or d on any row to inspect the full event record, switch tabs with gt / gT, and trigger local shortcuts inside any focused pane.",
  },
];

export const QuickStartGuidePane: React.FC<QuickStartGuidePaneProps> = ({
  stateRef,
  tabId,
}) => {
  return (
    <section
      role={tabId ? "tabpanel" : undefined}
      id={tabId ? `pulex-tabpanel-${tabId}` : undefined}
      aria-labelledby={tabId ? `pulex-tab-${tabId}` : undefined}
      className="pulex-quick-start-pane"
      aria-label="Quick start guide"
      tabIndex={-1}
    >
      <div className="pulex-quick-start-inner">
        <header className="pulex-quick-start-header">
          <div className="pulex-quick-start-title-group">
            <span className="pulex-quick-start-badge" aria-hidden="true">
              <Icon icon="book" size={16} />
            </span>
            <div className="pulex-quick-start-title-text">
              <h2 className="pulex-quick-start-title">Quick start guide</h2>
              <p className="pulex-quick-start-subtitle">
                Local forensic log and tabular analysis powered by DuckDB and Apache Arrow.
              </p>
            </div>
          </div>
          <div className="pulex-quick-start-actions">
            <Button
              intent="primary"
              icon="document-open"
              text="Add files"
              onClick={() => void addFilesToActiveProject(stateRef)}
            />
            <Button
              icon="database"
              text="Open sample dataset"
              onClick={() => void openSampleDataset(stateRef)}
            />
          </div>
        </header>

        <section
          className="pulex-quick-start-steps-section"
          aria-label="Getting started workflow"
        >
          <div className="pulex-quick-start-section-header">
            <h3 className="pulex-quick-start-section-title">Getting started</h3>
            <span className="pulex-quick-start-section-meta">4 core steps</span>
          </div>
          <div className="pulex-quick-start-steps">
            {GETTING_STARTED_STEPS.map((item) => (
              <div key={item.step} className="pulex-quick-start-step">
                <span className="pulex-quick-start-step-num" aria-hidden="true">
                  {item.step}
                </span>
                <div className="pulex-quick-start-step-body">
                  <div className="pulex-quick-start-step-title">{item.title}</div>
                  <div className="pulex-quick-start-step-desc">{item.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section
          className="pulex-quick-start-tui-guide"
          role="region"
          aria-label="TUI keyboard triggers"
        >
          <div className="pulex-tui-guide-header pulex-quick-start-tui-guide-header">
            <div className="pulex-tui-guide-header-text">
              <span className="pulex-tui-guide-title">TUI Keyboard Triggers</span>
              <span className="pulex-tui-guide-subtitle">
                Focus any pane (1px top line) to run its local single-key triggers. Normal mode &amp; Alt shortcuts
              </span>
            </div>
          </div>
          <div className="pulex-tui-guide-sections">
            {TUI_KEYMAP_SECTIONS.map((section) => (
              <div
                key={section.id}
                className={`pulex-tui-guide-section pulex-tui-guide-group-${section.group}`}
              >
                <div className="pulex-tui-guide-section-title">
                  {section.title}
                </div>
                <div className="pulex-tui-guide-list">
                  {section.items.map((item) => (
                    <div key={item.keys} className="pulex-tui-guide-row">
                      <kbd className="pulex-tui-guide-kbd">{item.keys}</kbd>
                      <span className="pulex-tui-guide-desc">
                        {item.description}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </section>
  );
};
