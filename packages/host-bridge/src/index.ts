import { IHostBridge } from "./IHostBridge";
import { TauriHostAdapter } from "./TauriHostAdapter";

let activeBridge: IHostBridge | null = null;

/**
 * Get the active singleton HostBridge instance.
 * Always instantiates TauriHostAdapter (supports both live Tauri v2 runtime
 * and __tauriMockInvoke in headless/unit test environments).
 */
export function getHostBridge(): IHostBridge {
  if (!activeBridge) {
    activeBridge = new TauriHostAdapter();
  }
  return activeBridge;
}

/**
 * Override the active HostBridge (for testing or custom mocks).
 */
export function setHostBridge(customBridge: IHostBridge): void {
  activeBridge = customBridge;
}

export * from "./IHostBridge";
export * from "./commandAliases";
export * from "./TauriHostAdapter";
