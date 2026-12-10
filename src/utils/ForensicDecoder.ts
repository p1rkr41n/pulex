/**
 * ForensicDecoder.ts
 * Thin Tauri IPC wrapper & TypeScript contract for DFIR Forensic Decoders & Defanger.
 * Core decoding, defanging, and row capability scanning run natively in Rust (`src-tauri/src/engine/forensic_decoder.rs`).
 */

import { getHostBridge } from "host-bridge";

export const MAX_DECODE_INPUT_CHARS = 4096;
export const MAX_DECODE_TOKENS = 20;

export type DecodeType = "b64_utf16le" | "b64_utf8" | "url" | "defang";

export interface DecodeResult {
  success: boolean;
  type: DecodeType;
  original: string;
  result: string;
  label: string;
}

export interface ForensicCapabilities {
  canDecodeUtf16LE: boolean;
  canDecodeUtf8: boolean;
  canDecodeUrl: boolean;
  canDefang: boolean;
  detectedBase64Token?: string;
}

export function hasTauriIpc(): boolean {
  const hasWindowInvoke =
    typeof window !== "undefined" && Boolean((window as any).__TAURI__?.core?.invoke);
  const hasMockInvoke = typeof (globalThis as any).__tauriMockInvoke === "function";
  return hasWindowInvoke || hasMockInvoke;
}

export async function decodeForensicValue(
  type: DecodeType,
  text: string
): Promise<DecodeResult> {
  return getHostBridge().invoke<DecodeResult>("pulex:forensic_decode", {
    decodeType: type,
    text,
  });
}

export async function decodeBase64Utf16LE(rawB64: string): Promise<DecodeResult> {
  return decodeForensicValue("b64_utf16le", rawB64);
}

export async function decodeBase64Utf8(rawB64: string): Promise<DecodeResult> {
  return decodeForensicValue("b64_utf8", rawB64);
}

export async function decodeUrl(rawText: string): Promise<DecodeResult> {
  return decodeForensicValue("url", rawText);
}

export async function defangIoC(text: string): Promise<DecodeResult> {
  return decodeForensicValue("defang", text);
}

export async function scanForensicCapabilitiesBatch(
  row: Record<string, unknown>
): Promise<Record<string, ForensicCapabilities>> {
  const res = await getHostBridge().invoke<{
    capabilities?: Record<string, ForensicCapabilities>;
  }>("pulex:forensic_scan_batch", { row });
  return res?.capabilities && typeof res.capabilities === "object" ? res.capabilities : {};
}
