import * as React from "react";
import { useEffect, useState } from "react";
import { Button, Classes, Icon } from "@blueprintjs/core";
import { getHostBridge } from "host-bridge";
import { openFeedback } from "../appCommands";
import { TuiModalShell } from "./TuiModalShell";

export interface AboutDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const FALLBACK_VERSION = "3.1.0";

export const AboutDialog: React.FC<AboutDialogProps> = ({
  isOpen,
  onClose,
}) => {
  const [version, setVersion] = useState<string>(FALLBACK_VERSION);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    try {
      const bridge = getHostBridge();
      bridge
        .invoke("toad:get_setup_info", {})
        .then((res: any) => {
          if (!active) return;
          if (res && typeof res.version === "string" && res.version.trim()) {
            setVersion(res.version.trim());
          } else {
            setVersion(FALLBACK_VERSION);
          }
        })
        .catch(() => {
          if (active) setVersion(FALLBACK_VERSION);
        });
    } catch {
      setVersion(FALLBACK_VERSION);
    }
    return () => {
      active = false;
    };
  }, [isOpen]);

  // Accessible About Dialog via TuiModalShell
  return (
    <TuiModalShell
      isOpen={isOpen}
      onClose={onClose}
      title="About Pulex"
      className="pulex-about-overlay"
      dialogClassName="pulex-about-dialog"
    >
      <div className={Classes.DIALOG_BODY}>
        <div className="pulex-about-header">
          <div className="pulex-about-badge">
            <Icon icon="database" iconSize={24} />
          </div>
          <div className="pulex-about-title-group">
            <h3 className="pulex-about-name">Pulex Data Analyzer</h3>
            <span className="pulex-about-version">Version {version}</span>
          </div>
        </div>
        <p className="pulex-about-desc pulex-prose-measure">
          High-performance desktop forensic and analytical data viewer for CSV,
          Parquet, JSONL, EVTX, and SQLite/DuckDB datasets.
        </p>
        <div className="pulex-about-meta">
          <div className="pulex-about-meta-row">
            <span className="pulex-about-meta-label">Engine stack</span>
            <span className="pulex-about-meta-value">
              Tauri v2 + Rust + DuckDB 1.2.2 + Apache Arrow IPC
            </span>
          </div>
          <div className="pulex-about-meta-row">
            <span className="pulex-about-meta-label">Copyright</span>
            <span className="pulex-about-meta-value">
              Copyright (c) 2026 HelloKittyXamKinLung
            </span>
          </div>
        </div>
      </div>
      <div className={Classes.DIALOG_FOOTER}>
        <div className={Classes.DIALOG_FOOTER_ACTIONS}>
          <Button icon="issue" onClick={() => void openFeedback()}>
            Send feedback / Report issue
          </Button>
          <Button intent="primary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </TuiModalShell>
  );
};
