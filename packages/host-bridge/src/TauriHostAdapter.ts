import {
  IHostBridge,
  OpenDialogOptions,
  SaveDialogOptions,
  AppConfigDTO,
  EngineName,
  UnlistenFn,
} from "./IHostBridge";
import { REVERSE_COMMAND_ALIAS_MAP, COMMAND_ALIAS_MAP } from "./commandAliases";

/**
 * Ring 2: Tauri Host Adapter
 * Concrete implementation of IHostBridge for Tauri v2 Runtime (Rust backend).
 * Communicates via window.__TAURI__.core.invoke and window.__TAURI__.event.
 */
export class TauriHostAdapter implements IHostBridge {
  readonly engineName: EngineName = "tauri";
  public readonly dataPort: any = null;
  private clipboardText = "";
  private currentTheme: "light" | "dark" = "light";

  constructor() { }

  public setupDataPort(_port: any): void {
    // In Tauri v2, binary IPC response is streamed directly through core.invoke
  }

  private normalizeArgs(args?: any): any {
    if (!args) return {};
    if (typeof args === "string") {
      try {
        const parsed = JSON.parse(args);
        if (parsed && typeof parsed === "object" && parsed.req && typeof parsed.req === "object") {
          return { ...parsed, ...parsed.req };
        }
        return parsed;
      } catch {
        return { raw: args };
      }
    }
    if (typeof args === "object" && args.req && typeof args.req === "object") {
      return { ...args, ...args.req };
    }
    return args;
  }

  private wrapEngineError(err: unknown): Error {
    if (err instanceof Error) {
      const errObj: any = err;
      errObj.isEngineApplicationError = true;
      return errObj;
    }

    let msg = "";
    let extraCode: unknown;
    let extraDetails: unknown;

    if (typeof err === "string") {
      msg = err;
    } else if (err && typeof err === "object") {
      const rec = err as Record<string, unknown>;
      extraCode = rec.code;
      extraDetails = rec.details;
      if (typeof rec.message === "string" && rec.message.trim().length > 0) {
        msg = rec.message;
      } else if (typeof rec.error === "string" && rec.error.trim().length > 0) {
        msg = rec.error;
      } else {
        try {
          msg = JSON.stringify(err);
        } catch {
          msg = String(err);
        }
      }
    } else {
      msg = String(err);
    }

    const errObj: any = new Error(msg || "Unknown engine error");
    if (extraCode !== undefined) errObj.code = extraCode;
    if (extraDetails !== undefined) errObj.details = extraDetails;
    errObj.isEngineApplicationError = true;
    return errObj;
  }

  /**
   * Resolve a command to its canonical Tauri namespace
   */
  public resolveTauriCommand(cmd: string): string {
    return REVERSE_COMMAND_ALIAS_MAP[cmd] || cmd;
  }

  /**
   * Resolve a Tauri canonical command back to legacy IPC channel
   */
  public resolveLegacyCommand(cmd: string): string {
    return COMMAND_ALIAS_MAP[cmd] || cmd;
  }

  private getTauri(): any {
    if (typeof window !== "undefined") {
      return (window as any).__TAURI__ || null;
    }
    return null;
  }

  async invoke<T = any>(cmd: string, args?: Record<string, unknown> | any): Promise<T> {
    const tauriCmd = this.resolveTauriCommand(cmd);
    const tauri = this.getTauri();
    const cleanArgs = this.normalizeArgs(args);
    if (tauri?.core?.invoke) {
      try {
        return await tauri.core.invoke(tauriCmd, cleanArgs);
      } catch (err) {
        throw this.wrapEngineError(err);
      }
    }
    // Fallback for mock/test environments
    if ((globalThis as any).__tauriMockInvoke) {
      try {
        return await (globalThis as any).__tauriMockInvoke(tauriCmd, cleanArgs);
      } catch (err) {
        throw this.wrapEngineError(err);
      }
    }
    throw new Error(
      `[TauriHostAdapter] Tauri runtime not detected for invoking '${cmd}' (mapped to '${tauriCmd}')`
    );
  }

  async invokeBinary(cmd: string, args?: Record<string, unknown> | any): Promise<Uint8Array> {
    const tauriCmd = this.resolveTauriCommand(cmd);
    const tauri = this.getTauri();
    const cleanArgs = this.normalizeArgs(args);
    if (tauri?.core?.invoke) {
      try {
        const res = await tauri.core.invoke(tauriCmd, cleanArgs);
        if (res instanceof Uint8Array) return res;
        if (res instanceof ArrayBuffer) return new Uint8Array(res);
        if (typeof Buffer !== "undefined" && Buffer.isBuffer(res)) {
          return new Uint8Array(res.buffer, res.byteOffset, res.byteLength);
        }
        return new Uint8Array(res);
      } catch (err) {
        throw this.wrapEngineError(err);
      }
    }
    if ((globalThis as any).__tauriMockInvoke) {
      try {
        const res = await (globalThis as any).__tauriMockInvoke(tauriCmd, cleanArgs);
        if (res instanceof Uint8Array) return res;
        if (res instanceof ArrayBuffer) return new Uint8Array(res);
        if (typeof Buffer !== "undefined" && Buffer.isBuffer(res)) {
          return new Uint8Array(res.buffer, res.byteOffset, res.byteLength);
        }
        return new Uint8Array(res);
      } catch (err) {
        throw this.wrapEngineError(err);
      }
    }
    return new Uint8Array();
  }

  listen<T = any>(event: string, handler: (payload: T) => void): UnlistenFn {
    const tauri = this.getTauri();
    if (tauri?.event?.listen) {
      let active = true;
      let unlistenFn: (() => void) | null = null;
      tauri.event
        .listen(event, (evt: any) => {
          if (active) handler(evt.payload);
        })
        .then((unlisten: any) => {
          if (typeof unlisten === "function") {
            if (!active) {
              unlisten();
            } else {
              unlistenFn = unlisten;
            }
          }
        })
        .catch(() => { });
      return () => {
        active = false;
        if (unlistenFn) {
          const fn = unlistenFn;
          unlistenFn = null;
          fn();
        }
      };
    }
    return () => { };
  }

  emit(event: string, payload?: unknown): void {
    const tauri = this.getTauri();
    if (tauri?.event?.emit) {
      tauri.event.emit(event, payload);
    }
  }

  async invokeCmd<T = any>(command: string, payload?: any): Promise<T> {
    return await this.invoke<T>(command, payload);
  }

  async getConfig(): Promise<AppConfigDTO> {
    try {
      return await this.invoke("toad:get_config");
    } catch {
      return {
        general: {
          viewer: "pulex",
          language: "en",
          page_size: 1000,
          max_concurrent_files: 4,
          max_concurrent_gb: 1.0,
          auto_sort_max_rows: 500000,
        },
        runtime: {
          engine: "tauri",
          auto_fallback: false,
        },
        duckdb: {
          max_memory: "auto",
          threads: 0,
          background_threads: "auto",
          csv_parallel: "auto",
          add_raw_event: false,
        },
        parquet: {
          compression: "snappy",
          row_group_size: 25000,
        },
        system: {
          temp_cleanup: false,
          binary_guard: true,
          max_cache_gb: 10.0,
        },
      };
    }
  }

  async showOpenDialog(options: OpenDialogOptions): Promise<string[] | null> {
    try {
      const res: any = await this.invoke("plugin:dialog|open", { options });
      if (!res) return null;
      if (typeof res === "string") return [res];
      if (Array.isArray(res)) return res;
      return null;
    } catch (err) {
      console.error("[TauriHostAdapter] Error showing open dialog:", err);
      return null;
    }
  }

  async showSaveDialog(options: SaveDialogOptions): Promise<string | null> {
    try {
      const res: any = await this.invoke("plugin:dialog|save", { options });
      if (typeof res === "string") return res;
      return null;
    } catch (err) {
      console.error("[TauriHostAdapter] Error showing save dialog:", err);
      return null;
    }
  }

  async showErrorDialog(title: string, message: string, _fatal = false): Promise<void> {
    try {
      await this.invoke("plugin:dialog|message", { message, title, kind: "error" });
    } catch {
      console.error(`[TauriHostAdapter:ErrorDialog] ${title}: ${message}`);
    }
  }

  async openExternal(url: string): Promise<void> {
    await this.invoke("toad:open_url", { url });
  }

  copyToClipboard(text: string): void {
    this.clipboardText = text;
    this.invoke("plugin:clipboard-manager|write_text", { text }).catch(() => {
      this.invoke("toad:write_clipboard", { text }).catch(() => {
        if (typeof navigator !== "undefined" && navigator.clipboard) {
          navigator.clipboard.writeText(text).catch(() => { });
        }
      });
    });
  }

  getClipboardText(): string {
    return this.clipboardText;
  }

  async openNewWindow(dsPath: any): Promise<void> {
    return await this.invoke("toad:new_window", dsPath);
  }

  onEvent<T = any>(channel: string, listener: (data: T) => void): () => void {
    return this.listen<T>(channel, listener);
  }

  sendEvent(channel: string, payload?: any): void {
    this.emit(channel, payload);
  }

  setTheme(theme: "light" | "dark"): void {
    this.currentTheme = theme;
    if (typeof document !== "undefined") {
      document.documentElement.classList.remove("theme-light", "theme-dark");
      document.documentElement.classList.add(`theme-${theme}`);
      localStorage.setItem("toad-theme-v2", theme);
    }
  }

  getTheme(): "light" | "dark" {
    if (typeof localStorage !== "undefined") {
      return (localStorage.getItem("toad-theme-v2") as "light" | "dark") || "light";
    }
    return this.currentTheme;
  }
}
