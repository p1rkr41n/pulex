import * as Immutable from "immutable";
import { mutableGet, StateRef } from "oneref";
import * as actions from "./actions";
import { AppState } from "./AppState";
import { Activity } from "./components/defs";
import { AppStateWithTabs, TabEntry } from "./tabManager";
import { toggleActiveTheme } from "./toadTheme";

export type FocusZone =
  | "grid"
  | "projects"
  | "pivot"
  | "parse"
  | "queries"
  | "settings"
  | "filter"
  | "detail";

export type FunctionalColorGroup = "data" | "transform" | "system";

export interface TuiKeymapEntry {
  keys: string;
  description: string;
}

export interface TuiKeymapSection {
  id: string;
  title: string;
  group: FunctionalColorGroup;
  items: ReadonlyArray<TuiKeymapEntry>;
}

export type KeyBadgeMode = "smart" | "always" | "hidden";

export const KEY_BADGE_MODE_STORAGE_KEY = "pulex-key-badges-mode";
export const SINGLE_KEY_SHORTCUTS_STORAGE_KEY = "pulex-single-key-shortcuts";
export const INTERFACE_DENSITY_STORAGE_KEY = "pulex-interface-density";
export const REDUCE_MOTION_STORAGE_KEY = "pulex-reduce-motion";

export type InterfaceDensity = "compact" | "comfortable";

export type ZoneActionHandler = (e: KeyboardEvent) => boolean | void;

export type ZoneActionMap = Record<string, ZoneActionHandler>;

export const ZONE_LABELS: Record<FocusZone, string> = {
  grid: "GRID",
  projects: "PROJECTS",
  pivot: "PIVOT",
  parse: "PARSE",
  queries: "QUERIES",
  settings: "SETTINGS",
  filter: "FILTER",
  detail: "DETAIL",
};

export const ZONE_CONTEXT_HINTS: Record<FocusZone, string> = {
  grid: "j/k move · ↵ detail · p parse · / filter",
  projects: "j/k nav · n new · r refresh · s search",
  pivot: "s search · a/u cols",
  parse: "v/g mode · t test · r reset · Ctrl+↵ apply",
  queries: "s search · n new · ↵ add · Esc close",
  settings: "←/→ tabs · t theme · b badges · q quit",
  filter: "v/s mode · a rule · c clear · Ctrl+↵ apply",
  detail: "/ filter · y copy · e empty · Esc close",
};

export interface GridNavController {
  moveCell: (dRow: number, dCol: number) => boolean;
  openActiveRowDetail: () => boolean;
  copyActiveCell: () => boolean;
  copyActiveRowJson: () => boolean;
  focusGrid: () => boolean;
  getActiveRowIndex: () => number | null;
  moveToRow?: (rowIndex: number) => boolean;
  moveToLastRow?: () => boolean;
  getActiveColumnId?: () => string | null;
}

export interface TuiKeyCallbacks {
  toggleFilterPanel?: () => void;
  openFilterPanel?: () => void;
  closeFilterPanel?: () => void;
  isFilterOpen?: () => boolean;
  focusFilterInput?: () => void;
  isDetailOpen?: () => boolean;
  toggleDetailForActiveRow?: () => void;
  closeDetailPanel?: () => void;
  prevPage?: () => void;
  nextPage?: () => void;
  firstPage?: () => void;
  lastPage?: () => void;
  applyActiveFilter?: () => void;
  applyActiveParse?: () => void;
  parseActiveColumn?: (colId?: string | null) => void;
  openFilterRawSql?: () => void;
  toggleTheme?: () => void;
  isModalOpen?: () => boolean;
  nextTab?: () => void;
  prevTab?: () => void;
  closeActiveTab?: () => void;
}

export const TUI_KEYMAP_SECTIONS: ReadonlyArray<TuiKeymapSection> = [
  {
    id: "data",
    title: "Data & Grid",
    group: "data",
    items: [
      { keys: "1 / Alt+1", description: "Open and focus Projects sidebar" },
      { keys: "0 / Alt+0", description: "Focus Data Grid" },
      { keys: "d / Alt+D", description: "Toggle Event Detail for active row" },
      { keys: "j k h l / Arrows", description: "Navigate rows, columns, or list items" },
      { keys: "gg / G", description: "Jump to first / last row on page" },
      { keys: "gt / gT / gx", description: "Next tab / prev tab / close active tab" },
      { keys: "Ctrl+Shift+T / D", description: "Reopen closed tab / duplicate active tab" },
      { keys: "Ctrl+Shift+PgUp/Dn", description: "Move active tab left or right" },
      { keys: "Enter", description: "Inspect active row or activate item" },
      { keys: "[ ] / { }", description: "Prev / next page, or first / last page" },
      { keys: "y / Y", description: "Copy active cell / copy row as JSON" },
    ],
  },
  {
    id: "transform",
    title: "Transform & Filter",
    group: "transform",
    items: [
      { keys: "2 / Alt+2", description: "Open and focus Pivot & Columns sidebar" },
      { keys: "3 / Alt+3", description: "Open and focus Parse Columns sidebar" },
      { keys: "p / g p", description: "Parse active grid column" },
      { keys: "/ / Alt+5 / Alt+/", description: "Open Filter bar / jump to Raw SQL" },
      { keys: "Ctrl+Enter", description: "Apply active Filter or Parse rules" },
      { keys: "Space", description: "Toggle checkbox or column selection" },
    ],
  },
  {
    id: "system",
    title: "System & Spatial Hints",
    group: "system",
    items: [
      { keys: "4 / Alt+4", description: "Open and focus Settings sidebar" },
      { keys: "Ctrl+K", description: "Open Command Palette" },
      { keys: "F6 / Shift+F6", description: "Cycle focus across workspace zones" },
      { keys: "f / Alt+F", description: "Trigger spatial key hints (active zone first)" },
      { keys: "? / Alt+?", description: "Toggle full keyboard shortcuts overlay" },
      { keys: "t", description: "Toggle Light / Dark theme (in Settings)" },
      { keys: "b", description: "Show / hide TUI trigger labels (in Settings)" },
      { keys: "Zone badges", description: "Press highlighted inline keys inside focused panel" },
      { keys: "Esc", description: "Cancel chord, dismiss overlay, or return to Grid" },
    ],
  },
];

// ---------------------------------------------------------------------------
// Focus Zone Store
// ---------------------------------------------------------------------------

let currentFocusZone: FocusZone = "grid";
const focusZoneListeners = new Set<(zone: FocusZone) => void>();

export function getFocusZone(): FocusZone {
  return currentFocusZone;
}

export function setFocusZone(zone: FocusZone): void {
  if (currentFocusZone === zone) {
    return;
  }
  clearPendingChord();
  currentFocusZone = zone;
  for (const listener of focusZoneListeners) {
    try {
      listener(currentFocusZone);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeFocusZone(listener: (zone: FocusZone) => void): () => void {
  focusZoneListeners.add(listener);
  return () => {
    focusZoneListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Key Badge Mode Store
// ---------------------------------------------------------------------------

const VALID_KEY_BADGE_MODES = new Set<KeyBadgeMode>(["smart", "always", "hidden"]);
let keyBadgeModeFallback: KeyBadgeMode = "hidden";
let keyBadgeStorageFailed = false;
const keyBadgeModeListeners = new Set<(mode: KeyBadgeMode) => void>();

export function getKeyBadgeMode(): KeyBadgeMode {
  if (keyBadgeStorageFailed) {
    return keyBadgeModeFallback;
  }
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
      const raw = localStorage.getItem(KEY_BADGE_MODE_STORAGE_KEY);
      if (raw && VALID_KEY_BADGE_MODES.has(raw as KeyBadgeMode)) {
        return raw as KeyBadgeMode;
      }
      return "hidden";
    }
  } catch {
    // Fall back to in-memory cache when storage is unavailable
  }
  return keyBadgeModeFallback;
}

export function setKeyBadgeMode(mode: KeyBadgeMode): void {
  const normalized: KeyBadgeMode = VALID_KEY_BADGE_MODES.has(mode) ? mode : "hidden";
  const prev = getKeyBadgeMode();
  keyBadgeModeFallback = normalized;
  keyBadgeStorageFailed = false;
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
      localStorage.setItem(KEY_BADGE_MODE_STORAGE_KEY, normalized);
    }
  } catch {
    keyBadgeStorageFailed = true;
  }
  if (prev !== normalized) {
    for (const listener of keyBadgeModeListeners) {
      try {
        listener(normalized);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}

export function toggleKeyBadgeVisibility(): KeyBadgeMode {
  const current = getKeyBadgeMode();
  const next: KeyBadgeMode = current === "hidden" ? "smart" : "hidden";
  setKeyBadgeMode(next);
  return next;
}

export function cycleKeyBadgeMode(): KeyBadgeMode {
  return toggleKeyBadgeVisibility();
}

export function subscribeKeyBadgeMode(listener: (mode: KeyBadgeMode) => void): () => void {
  keyBadgeModeListeners.add(listener);
  return () => {
    keyBadgeModeListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Single-Key Shortcuts Guard Store (WCAG 2.1.4)
// ---------------------------------------------------------------------------

let singleKeyShortcutsFallback = true;
let singleKeyStorageFailed = false;
const singleKeyShortcutsListeners = new Set<(enabled: boolean) => void>();

export function isSingleKeyShortcutsEnabled(): boolean {
  if (singleKeyStorageFailed) {
    return singleKeyShortcutsFallback;
  }
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
      const raw = localStorage.getItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY);
      if (raw === "false" || raw === "0") {
        return false;
      }
      if (raw === "true" || raw === "1") {
        return true;
      }
      return true;
    }
  } catch {
    // Fall back to in-memory cache
  }
  return singleKeyShortcutsFallback;
}

export function setSingleKeyShortcutsEnabled(enabled: boolean): void {
  const normalized = Boolean(enabled);
  const prev = isSingleKeyShortcutsEnabled();
  singleKeyShortcutsFallback = normalized;
  singleKeyStorageFailed = false;
  if (!normalized) {
    clearPendingChord();
  }
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
      localStorage.setItem(SINGLE_KEY_SHORTCUTS_STORAGE_KEY, normalized ? "true" : "false");
    }
  } catch {
    singleKeyStorageFailed = true;
  }
  if (prev !== normalized) {
    for (const listener of singleKeyShortcutsListeners) {
      try {
        listener(normalized);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}

export function subscribeSingleKeyShortcuts(
  listener: (enabled: boolean) => void
): () => void {
  singleKeyShortcutsListeners.add(listener);
  return () => {
    singleKeyShortcutsListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Interface Density Store (WCAG 2.5.5 AAA 44px Mode)
// ---------------------------------------------------------------------------

let interfaceDensityFallback: InterfaceDensity = "compact";
let interfaceDensityStorageFailed = false;
const interfaceDensityListeners = new Set<(density: InterfaceDensity) => void>();

export function applyInterfaceDensityClass(density: InterfaceDensity): void {
  if (typeof document === "undefined") return;
  const isComfortable = density === "comfortable";
  const targets = [document.documentElement, document.body];
  for (const el of targets) {
    if (el?.classList) {
      if (isComfortable) {
        el.classList.add("pulex-density-comfortable");
      } else {
        el.classList.remove("pulex-density-comfortable");
      }
    }
  }
}

export function getInterfaceDensity(): InterfaceDensity {
  if (interfaceDensityStorageFailed) {
    return interfaceDensityFallback;
  }
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
      const raw = localStorage.getItem(INTERFACE_DENSITY_STORAGE_KEY);
      if (raw === "comfortable" || raw === "compact") {
        return raw;
      }
      return "compact";
    }
  } catch {
    // Fall back to in-memory cache
  }
  return interfaceDensityFallback;
}

export function setInterfaceDensity(density: InterfaceDensity): void {
  const normalized: InterfaceDensity =
    density === "comfortable" ? "comfortable" : "compact";
  const prev = getInterfaceDensity();
  interfaceDensityFallback = normalized;
  interfaceDensityStorageFailed = false;
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
      localStorage.setItem(INTERFACE_DENSITY_STORAGE_KEY, normalized);
    }
  } catch {
    interfaceDensityStorageFailed = true;
  }
  applyInterfaceDensityClass(normalized);
  if (prev !== normalized) {
    for (const listener of interfaceDensityListeners) {
      try {
        listener(normalized);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}

export function subscribeInterfaceDensity(
  listener: (density: InterfaceDensity) => void
): () => void {
  interfaceDensityListeners.add(listener);
  return () => {
    interfaceDensityListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Reduce Motion Store (WCAG 2.3.3)
// ---------------------------------------------------------------------------

let reduceMotionFallback: boolean | null = null;
let reduceMotionStorageFailed = false;
const reduceMotionListeners = new Set<(enabled: boolean) => void>();

function getPrefersReducedMotionDefault(): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return Boolean(window.matchMedia("(prefers-reduced-motion: reduce)")?.matches);
    }
  } catch {
    // Ignore matchMedia errors
  }
  return false;
}

export function applyReduceMotionClass(enabled: boolean): void {
  if (typeof document === "undefined") return;
  if (document.documentElement?.classList) {
    if (enabled) {
      document.documentElement.classList.add("pulex-reduced-motion");
    } else {
      document.documentElement.classList.remove("pulex-reduced-motion");
    }
  }
  if (document.body?.classList) {
    if (enabled) {
      document.body.classList.add("pulex-reduce-motion");
    } else {
      document.body.classList.remove("pulex-reduce-motion");
    }
  }
}

export function isReduceMotionEnabled(): boolean {
  if (reduceMotionStorageFailed && reduceMotionFallback !== null) {
    return reduceMotionFallback;
  }
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
      const raw = localStorage.getItem(REDUCE_MOTION_STORAGE_KEY);
      if (raw === "true" || raw === "1") {
        return true;
      }
      if (raw === "false" || raw === "0") {
        return false;
      }
      return getPrefersReducedMotionDefault();
    }
  } catch {
    // Fall back to in-memory cache
  }
  return reduceMotionFallback ?? getPrefersReducedMotionDefault();
}

export function setReduceMotionEnabled(enabled: boolean): void {
  const normalized = Boolean(enabled);
  const prev = isReduceMotionEnabled();
  reduceMotionFallback = normalized;
  reduceMotionStorageFailed = false;
  try {
    if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
      localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, normalized ? "true" : "false");
    }
  } catch {
    reduceMotionStorageFailed = true;
  }
  applyReduceMotionClass(normalized);
  if (prev !== normalized) {
    for (const listener of reduceMotionListeners) {
      try {
        listener(normalized);
      } catch {
        // Ignore subscriber errors
      }
    }
  }
}

export function subscribeReduceMotion(
  listener: (enabled: boolean) => void
): () => void {
  reduceMotionListeners.add(listener);
  return () => {
    reduceMotionListeners.delete(listener);
  };
}

if (typeof document !== "undefined") {
  try {
    applyInterfaceDensityClass(getInterfaceDensity());
    applyReduceMotionClass(isReduceMotionEnabled());
  } catch {
    // Ignore early DOM initialization errors
  }
}

// ---------------------------------------------------------------------------
// Zone-Local Action Registry
// ---------------------------------------------------------------------------

interface ZoneActionRegistration {
  id: number;
  handlers: Map<string, ZoneActionHandler>;
}

let nextZoneActionId = 1;
const zoneActionRegistry = new Map<FocusZone, ZoneActionRegistration[]>();

export function registerZoneActions(zone: FocusZone, handlers: ZoneActionMap): () => void {
  const normalized = new Map<string, ZoneActionHandler>();
  if (handlers && typeof handlers === "object") {
    for (const [rawKey, fn] of Object.entries(handlers)) {
      if (typeof fn === "function") {
        normalized.set(rawKey.toLowerCase(), fn);
      }
    }
  }
  const entry: ZoneActionRegistration = {
    id: nextZoneActionId++,
    handlers: normalized,
  };
  let list = zoneActionRegistry.get(zone);
  if (!list) {
    list = [];
    zoneActionRegistry.set(zone, list);
  }
  list.push(entry);

  return () => {
    const current = zoneActionRegistry.get(zone);
    if (!current) return;
    const idx = current.findIndex((item) => item.id === entry.id);
    if (idx >= 0) {
      current.splice(idx, 1);
    }
    if (current.length === 0) {
      zoneActionRegistry.delete(zone);
    }
  };
}

function getZoneActionHandler(zone: FocusZone, normalizedKey: string): ZoneActionHandler | null {
  const list = zoneActionRegistry.get(zone);
  if (!list || list.length === 0) {
    return null;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    const fn = list[i].handlers.get(normalizedKey);
    if (fn) {
      return fn;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pending Chord Store (2-Key 'g' Prefix)
// ---------------------------------------------------------------------------

const CHORD_TIMEOUT_MS = 800;
let pendingChord: string | null = null;
let pendingChordTimer: ReturnType<typeof setTimeout> | null = null;
const pendingChordListeners = new Set<(chord: string | null) => void>();

function notifyPendingChordListeners(): void {
  for (const listener of pendingChordListeners) {
    try {
      listener(pendingChord);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function clearPendingChord(): void {
  if (pendingChordTimer !== null && typeof clearTimeout === "function") {
    clearTimeout(pendingChordTimer);
    pendingChordTimer = null;
  }
  if (pendingChord !== null) {
    pendingChord = null;
    notifyPendingChordListeners();
  }
}

function setPendingChord(chord: string | null): void {
  if (pendingChordTimer !== null && typeof clearTimeout === "function") {
    clearTimeout(pendingChordTimer);
    pendingChordTimer = null;
  }
  const changed = pendingChord !== chord;
  pendingChord = chord;
  if (chord !== null && typeof setTimeout === "function") {
    pendingChordTimer = setTimeout(() => {
      pendingChordTimer = null;
      if (pendingChord !== null) {
        pendingChord = null;
        notifyPendingChordListeners();
      }
    }, CHORD_TIMEOUT_MS);
    if (typeof (pendingChordTimer as any)?.unref === "function") {
      (pendingChordTimer as any).unref();
    }
  }
  if (changed) {
    notifyPendingChordListeners();
  }
}

export function getPendingChord(): string | null {
  return pendingChord;
}

export function subscribePendingChord(listener: (chord: string | null) => void): () => void {
  pendingChordListeners.add(listener);
  return () => {
    pendingChordListeners.delete(listener);
  };
}

export function getZoneColorGroup(zone: FocusZone): FunctionalColorGroup {
  switch (zone) {
    case "projects":
    case "grid":
    case "detail":
      return "data";
    case "pivot":
    case "parse":
    case "queries":
    case "filter":
      return "transform";
    case "settings":
      return "system";
  }
}

// ---------------------------------------------------------------------------
// Hint Overlay Store
// ---------------------------------------------------------------------------

let hintOverlayOpen = false;
const hintOverlayListeners = new Set<(open: boolean) => void>();

function notifyHintOverlayListeners(): void {
  for (const listener of hintOverlayListeners) {
    try {
      listener(hintOverlayOpen);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function isHintOverlayOpen(): boolean {
  return hintOverlayOpen;
}

export function closeHintOverlay(): void {
  if (!hintOverlayOpen) {
    return;
  }
  hintOverlayOpen = false;
  notifyHintOverlayListeners();
}

export function openHintOverlay(): void {
  clearPendingChord();
  if (keymapOverlayOpen) {
    closeKeymapOverlay();
  }
  if (hintOverlayOpen) {
    return;
  }
  hintOverlayOpen = true;
  notifyHintOverlayListeners();
}

export function toggleHintOverlay(): void {
  if (hintOverlayOpen) {
    closeHintOverlay();
  } else {
    openHintOverlay();
  }
}

export function subscribeHintOverlay(listener: (open: boolean) => void): () => void {
  hintOverlayListeners.add(listener);
  return () => {
    hintOverlayListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Keymap Overlay Store
// ---------------------------------------------------------------------------

let keymapOverlayOpen = false;
const keymapOverlayListeners = new Set<(open: boolean) => void>();

function notifyKeymapOverlayListeners(): void {
  for (const listener of keymapOverlayListeners) {
    try {
      listener(keymapOverlayOpen);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function isKeymapOverlayOpen(): boolean {
  return keymapOverlayOpen;
}

export function closeKeymapOverlay(): void {
  if (!keymapOverlayOpen) {
    return;
  }
  keymapOverlayOpen = false;
  notifyKeymapOverlayListeners();
}

export function openKeymapOverlay(): void {
  clearPendingChord();
  if (hintOverlayOpen) {
    closeHintOverlay();
  }
  if (keymapOverlayOpen) {
    return;
  }
  keymapOverlayOpen = true;
  notifyKeymapOverlayListeners();
}

export function toggleKeymapOverlay(): void {
  if (keymapOverlayOpen) {
    closeKeymapOverlay();
  } else {
    openKeymapOverlay();
  }
}

export function subscribeKeymapOverlay(listener: (open: boolean) => void): () => void {
  keymapOverlayListeners.add(listener);
  return () => {
    keymapOverlayListeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Bridge Registrations
// ---------------------------------------------------------------------------

let gridNavController: GridNavController | null = null;
let parseApplyHandler: (() => void) | null = null;

export function registerGridNavController(ctrl: GridNavController | null): () => void {
  gridNavController = ctrl;
  return () => {
    if (gridNavController === ctrl) {
      gridNavController = null;
    }
  };
}

export function getGridNavController(): GridNavController | null {
  return gridNavController;
}

export function registerParseApplyHandler(fn: (() => void) | null): () => void {
  parseApplyHandler = fn;
  return () => {
    if (parseApplyHandler === fn) {
      parseApplyHandler = null;
    }
  };
}

export function triggerParseApply(): boolean {
  if (typeof parseApplyHandler === "function") {
    parseApplyHandler();
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Pure Utilities
// ---------------------------------------------------------------------------

const DEFAULT_HINT_ALPHABET = "asdfghjklqwertzxcvb";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") {
    return false;
  }
  let cur: any = target;
  let depth = 0;
  while (cur && depth < 32) {
    const tag = typeof cur.tagName === "string" ? cur.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
    if (cur.isContentEditable === true) {
      return true;
    }
    if (typeof cur.getAttribute === "function") {
      const ce = cur.getAttribute("contenteditable");
      if (ce === "" || ce === "true" || ce === "plaintext-only") {
        return true;
      }
    }
    cur = cur.parentElement ?? null;
    depth++;
  }
  return false;
}

export function isModalDialogOpen(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  if (document.body?.classList?.contains?.("bp4-overlay-open")) {
    return true;
  }
  if (typeof document.querySelector === "function") {
    return Boolean(
      document.querySelector(
        '.bp4-dialog, .pulex-tui-modal-shell, [data-zone="modal"], [aria-modal="true"]'
      )
    );
  }
  return false;
}

/**
 * Generates `count` unique, strictly prefix-free hint codes ordered home-row-first.
 * Expands rightmost shallowest trie leaves so front home-row keys remain 1-char
 * whenever possible, and no assigned code is ever a prefix of another.
 */
export function generateHintCodes(
  count: number,
  alphabet: string = DEFAULT_HINT_ALPHABET
): string[] {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) {
    return [];
  }
  const targetCount = Math.floor(count);

  const seen = new Set<string>();
  const chars: string[] = [];
  const rawAlphabet = typeof alphabet === "string" && alphabet.length > 0 ? alphabet : DEFAULT_HINT_ALPHABET;
  for (const ch of rawAlphabet) {
    if (!seen.has(ch)) {
      seen.add(ch);
      chars.push(ch);
    }
  }
  if (chars.length === 0) {
    for (const ch of DEFAULT_HINT_ALPHABET) {
      if (!seen.has(ch)) {
        seen.add(ch);
        chars.push(ch);
      }
    }
  }

  if (chars.length === 1) {
    return targetCount === 1 ? [chars[0]] : [chars[0]];
  }

  const leaves: string[] = chars.slice();
  while (leaves.length < targetCount) {
    let minLen = leaves[0].length;
    for (let i = 1; i < leaves.length; i++) {
      if (leaves[i].length < minLen) {
        minLen = leaves[i].length;
      }
    }
    let expandIdx = -1;
    for (let i = leaves.length - 1; i >= 0; i--) {
      if (leaves[i].length === minLen) {
        expandIdx = i;
        break;
      }
    }
    if (expandIdx < 0) {
      break;
    }
    const prefix = leaves[expandIdx];
    leaves.splice(expandIdx, 1);
    for (let i = 0; i < chars.length; i++) {
      leaves.push(prefix + chars[i]);
    }
  }

  return leaves.slice(0, targetCount);
}

const VALID_ZONES = new Set<FocusZone>([
  "grid",
  "projects",
  "pivot",
  "parse",
  "queries",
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

export function classifyElementGroup(el: Element | null): FunctionalColorGroup {
  if (!el || typeof el !== "object") {
    return "data";
  }
  let cur: any = el;
  let depth = 0;
  while (cur && depth < 64) {
    if (typeof cur.getAttribute === "function") {
      const zoneAttr = cur.getAttribute("data-pulex-zone") as FocusZone | null;
      if (zoneAttr && VALID_ZONES.has(zoneAttr)) {
        return getZoneColorGroup(zoneAttr);
      }
    }
    if (hasClass(cur, "pulex-activity-data")) {
      return "data";
    }
    if (hasClass(cur, "pulex-activity-transform")) {
      return "transform";
    }
    if (hasClass(cur, "pulex-activity-system")) {
      return "system";
    }
    cur = cur.parentElement ?? null;
    depth++;
  }
  return "data";
}

// ---------------------------------------------------------------------------
// Internal DOM & Navigation Helpers
// ---------------------------------------------------------------------------

function stopEvent(e: KeyboardEvent, immediate: boolean = false): void {
  e.preventDefault?.();
  e.stopPropagation?.();
  if (immediate && typeof (e as any).stopImmediatePropagation === "function") {
    (e as any).stopImmediatePropagation();
  }
}

function safeGetAppState(stateRef: StateRef<AppState> | null | undefined): AppState | null {
  if (!stateRef) return null;
  try {
    return mutableGet(stateRef);
  } catch {
    return null;
  }
}

function findAncestorZone(target: EventTarget | null): FocusZone | null {
  if (!target || typeof target !== "object") {
    return null;
  }
  let cur: any = target;
  let depth = 0;
  while (cur && depth < 64) {
    if (typeof cur.getAttribute === "function") {
      const zoneAttr = cur.getAttribute("data-pulex-zone") as FocusZone | null;
      if (zoneAttr && VALID_ZONES.has(zoneAttr)) {
        return zoneAttr;
      }
    }
    cur = cur.parentElement ?? null;
    depth++;
  }
  return null;
}

function isDescendantOf(el: any, ancestor: any): boolean {
  if (!el || !ancestor) return false;
  if (typeof ancestor.contains === "function") {
    return ancestor.contains(el);
  }
  let cur: any = el;
  let depth = 0;
  while (cur && depth < 64) {
    if (cur === ancestor) return true;
    cur = cur.parentElement ?? null;
    depth++;
  }
  return false;
}

function isElementVisible(el: any): boolean {
  if (!el) return false;
  if (el.disabled === true) return false;
  if (typeof el.getAttribute === "function") {
    if (el.getAttribute("aria-disabled") === "true") return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    try {
      const style = window.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) {
        return false;
      }
    } catch {
      // Ignore style errors in minimal DOM shims
    }
  }
  if (typeof el.getBoundingClientRect === "function") {
    try {
      const rect = el.getBoundingClientRect();
      if (rect && typeof rect.width === "number" && typeof rect.height === "number") {
        // In Node DOM shims default rects may be 0x0; only reject when offsetParent/style explicitly hides or rect exists with 0 size in a real layout
        if (
          typeof document !== "undefined" &&
          document.documentElement &&
          typeof (el as HTMLElement).offsetParent !== "undefined" &&
          rect.width === 0 &&
          rect.height === 0
        ) {
          return false;
        }
      }
    } catch {
      // Ignore rect errors
    }
  }
  return true;
}

const ZONE_FOCUSABLE_SELECTOR =
  'button, [role="tab"], [role="menuitem"], input, select, textarea, .file-table-row, .project-accordion-header, [data-pulex-hint], [tabindex]';

const NATIVE_FOCUSABLE_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

function ensureFocusableAndFocus(target: HTMLElement | null | undefined): void {
  if (!target) return;
  const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  const isNativeAnchorWithHref =
    tag === "A" &&
    ((typeof target.hasAttribute === "function" && target.hasAttribute("href")) ||
      (typeof target.getAttribute === "function" && target.getAttribute("href") !== null));
  if (!NATIVE_FOCUSABLE_TAGS.has(tag) && !isNativeAnchorWithHref) {
    const hasTabIndex =
      typeof target.hasAttribute === "function"
        ? target.hasAttribute("tabindex")
        : typeof target.getAttribute === "function" && target.getAttribute("tabindex") !== null;
    if (!hasTabIndex && typeof target.setAttribute === "function") {
      target.setAttribute("tabindex", "-1");
    }
  }
  if (typeof target.focus === "function") {
    target.focus();
  }
}

function getZoneContainer(zone: FocusZone): Element | null {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return null;
  }
  return document.querySelector(`[data-pulex-zone="${zone}"]`);
}

function getZoneInteractiveItems(container: Element): HTMLElement[] {
  if (typeof container.querySelectorAll !== "function") {
    return [];
  }
  const nodes = Array.from(container.querySelectorAll(ZONE_FOCUSABLE_SELECTOR)) as any[];
  const result: HTMLElement[] = [];
  for (const node of nodes) {
    if (!node) continue;
    const tabIdxAttr =
      typeof node.getAttribute === "function" ? node.getAttribute("tabindex") : null;
    const roleAttr =
      typeof node.getAttribute === "function" ? node.getAttribute("role") : null;
    const hasHintAttr =
      typeof node.hasAttribute === "function"
        ? node.hasAttribute("data-pulex-hint")
        : typeof node.getAttribute === "function" && node.getAttribute("data-pulex-hint") !== null;
    if (
      tabIdxAttr === "-1" &&
      roleAttr !== "tab" &&
      roleAttr !== "menuitem" &&
      !hasClass(node, "file-table-row") &&
      !hasClass(node, "project-accordion-header") &&
      !hasHintAttr
    ) {
      continue;
    }
    if (!isElementVisible(node)) {
      continue;
    }
    result.push(node as HTMLElement);
  }
  return result;
}

function focusFirstInZone(zone: FocusZone): void {
  const container = getZoneContainer(zone);
  if (!container) return;
  const items = getZoneInteractiveItems(container);
  if (items.length > 0) {
    ensureFocusableAndFocus(items[0]);
  }
}

function stepZoneFocus(zone: FocusZone, delta: 1 | -1): boolean {
  const container = getZoneContainer(zone);
  if (!container) return false;
  const items = getZoneInteractiveItems(container);
  if (items.length === 0) return false;

  const active =
    typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
  const idx = active ? items.indexOf(active) : -1;
  let nextIdx: number;
  if (idx < 0) {
    nextIdx = delta > 0 ? 0 : items.length - 1;
  } else {
    nextIdx = (idx + delta + items.length) % items.length;
  }
  const target = items[nextIdx];
  if (target) {
    ensureFocusableAndFocus(target);
    return typeof target.focus === "function";
  }
  return false;
}

function stepHorizontalInZone(zone: FocusZone, delta: 1 | -1): boolean {
  const container = getZoneContainer(zone);
  if (!container) return false;

  const active =
    typeof document !== "undefined" ? (document.activeElement as any) : null;

  let tablist: Element | null = null;
  if (active && typeof active.closest === "function" && isDescendantOf(active, container)) {
    tablist = active.closest('[role="tablist"]');
  }
  if (!tablist && typeof container.querySelector === "function") {
    tablist = container.querySelector('[role="tablist"]');
  }

  if (tablist && typeof tablist.querySelectorAll === "function") {
    const tabs = Array.from(
      tablist.querySelectorAll('[role="tab"]')
    ).filter((el: any) => isElementVisible(el)) as HTMLElement[];
    if (tabs.length > 0) {
      let curIdx = active ? tabs.indexOf(active) : -1;
      if (curIdx < 0) {
        curIdx = tabs.findIndex(
          (t) => typeof t.getAttribute === "function" && t.getAttribute("aria-selected") === "true"
        );
      }
      const nextIdx =
        curIdx < 0
          ? delta > 0
            ? 0
            : tabs.length - 1
          : (curIdx + delta + tabs.length) % tabs.length;
      const nextTab = tabs[nextIdx];
      ensureFocusableAndFocus(nextTab);
      nextTab.click?.();
      return true;
    }
  }

  if (active && isDescendantOf(active, container)) {
    if (
      hasClass(active, "project-accordion-header") ||
      (typeof active.getAttribute === "function" && active.hasAttribute?.("aria-expanded"))
    ) {
      const expanded = active.getAttribute?.("aria-expanded");
      if (expanded === "true" && delta < 0) {
        active.click?.();
        return true;
      }
      if (expanded === "false" && delta > 0) {
        active.click?.();
        return true;
      }
      if (expanded !== "true" && expanded !== "false") {
        active.click?.();
        return true;
      }
    }
  }

  return stepZoneFocus(zone, delta);
}

const ZONE_TO_ACTIVITY: Partial<Record<FocusZone, Activity>> = {
  projects: "DataSource",
  pivot: "Pivot",
  parse: "Parse",
  queries: "Query",
  settings: "Settings",
};

function switchTabRelative(stateRef: StateRef<AppState>, delta: 1 | -1): void {
  const st = safeGetAppState(stateRef);
  if (!st) return;
  const typed = st as unknown as AppStateWithTabs;
  const rawTabs =
    typed.tabs ?? (st as unknown as { get?: (k: string) => unknown }).get?.("tabs");
  if (!Immutable.List.isList(rawTabs) || rawTabs.size <= 1) return;
  const tabs = rawTabs as Immutable.List<TabEntry>;
  const activeTabId =
    typed.activeTabId !== undefined
      ? typed.activeTabId
      : (((st as unknown as { get?: (k: string) => unknown }).get?.("activeTabId") as
          | string
          | null) ?? null);
  const curIdx = activeTabId ? tabs.findIndex((t) => t.tabId === activeTabId) : -1;
  const nextIdx =
    curIdx >= 0
      ? (curIdx + delta + tabs.size) % tabs.size
      : delta > 0
        ? 0
        : tabs.size - 1;
  const target = tabs.get(nextIdx);
  const switchFn = (
    actions as unknown as {
      switchTab?: (tabId: string, sr: StateRef<AppState>) => Promise<void>;
    }
  ).switchTab;
  if (target && typeof switchFn === "function") {
    void switchFn(target.tabId, stateRef);
  }
}

function closeCurrentActiveTab(stateRef: StateRef<AppState>): void {
  const st = safeGetAppState(stateRef);
  if (!st) return;
  const typed = st as unknown as AppStateWithTabs;
  const activeTabId =
    typed.activeTabId !== undefined
      ? typed.activeTabId
      : (((st as unknown as { get?: (k: string) => unknown }).get?.("activeTabId") as
          | string
          | null) ?? null);
  const closeFn = (
    actions as unknown as {
      closeTab?: (tabId: string, sr: StateRef<AppState>) => Promise<void>;
    }
  ).closeTab;
  if (activeTabId && typeof closeFn === "function") {
    void closeFn(activeTabId, stateRef);
  }
}

export function moveActiveTabRelative(
  stateRef: StateRef<AppState>,
  direction: "left" | "right"
): boolean {
  const st = safeGetAppState(stateRef);
  if (!st) return false;
  const typed = st as unknown as AppStateWithTabs;
  const activeTabId =
    typed.activeTabId !== undefined
      ? typed.activeTabId
      : (((st as unknown as { get?: (k: string) => unknown }).get?.("activeTabId") as
          | string
          | null) ?? null);
  const moveFn = (
    actions as unknown as {
      moveTab?: (sr: StateRef<AppState>, tabId: string, dir: "left" | "right") => boolean;
    }
  ).moveTab;
  if (activeTabId && typeof moveFn === "function") {
    return moveFn(stateRef, activeTabId, direction);
  }
  return false;
}

export function cycleFocusZone(
  stateRef: StateRef<AppState>,
  reverse: boolean = false,
  callbacks?: TuiKeyCallbacks
): FocusZone {
  const st = safeGetAppState(stateRef);
  const zones: FocusZone[] = [];

  const activity = st?.activity;
  if (activity === "DataSource") zones.push("projects");
  else if (activity === "Pivot") zones.push("pivot");
  else if (activity === "Parse") zones.push("parse");
  else if (activity === "Query") zones.push("queries");
  else if (activity === "Settings") zones.push("settings");

  zones.push("grid");

  const filterOpen =
    callbacks?.isFilterOpen?.() ??
    (typeof document !== "undefined" &&
      Boolean(
        document.querySelector('[data-pulex-zone="filter"]:not(.footer-collapsed)')
      ));
  if (filterOpen) {
    zones.push("filter");
  }

  const detailOpen =
    callbacks?.isDetailOpen?.() ??
    (typeof document !== "undefined" &&
      Boolean(document.querySelector('[data-pulex-zone="detail"]')));
  if (detailOpen) {
    zones.push("detail");
  }

  const cur = getFocusZone();
  const curIdx = zones.indexOf(cur);
  const delta = reverse ? -1 : 1;
  const nextIdx =
    curIdx < 0
      ? 0
      : (curIdx + delta + zones.length) % zones.length;
  const nextZone = zones[nextIdx] ?? "grid";

  setFocusZone(nextZone);
  if (nextZone === "grid") {
    getGridNavController()?.focusGrid();
  } else {
    focusFirstInZone(nextZone);
  }
  return nextZone;
}

function openSidebarZone(zone: FocusZone, stateRef: StateRef<AppState>): void {
  const activity = ZONE_TO_ACTIVITY[zone];
  if (activity && stateRef) {
    void actions.setActivity(activity, stateRef);
  }
  setFocusZone(zone);
  if (typeof document !== "undefined" && typeof setTimeout === "function") {
    setTimeout(() => {
      focusFirstInZone(zone);
    }, 0);
  }
}

function openFilterZone(callbacks?: TuiKeyCallbacks): void {
  if (callbacks?.openFilterPanel) {
    callbacks.openFilterPanel();
  } else {
    callbacks?.toggleFilterPanel?.();
  }
  setFocusZone("filter");
  callbacks?.focusFilterInput?.();
}

const NATIVE_ACTIVATING_TAGS = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"]);

// ---------------------------------------------------------------------------
// Global TUI Keyboard Router
// ---------------------------------------------------------------------------

export function handleTuiKeyDown(
  e: KeyboardEvent,
  stateRef: StateRef<AppState>,
  callbacks?: TuiKeyCallbacks
): boolean {
  // 1. Early bail if already handled
  if (e.defaultPrevented) {
    return false;
  }

  const key = e.key || "";
  const keyLower = key.toLowerCase();
  const code = e.code || "";
  const hasMod = Boolean(e.ctrlKey || e.metaKey);

  // 2. Ctrl/Cmd+Enter (checked BEFORE isEditableTarget)
  if (hasMod && !e.altKey && !e.shiftKey && (key === "Enter" || code === "Enter")) {
    const targetZone = findAncestorZone(e.target);
    const activeZone = targetZone || getFocusZone();
    let transformTarget: "parse" | "filter" | null = null;

    if (activeZone === "parse") {
      transformTarget = "parse";
    } else if (activeZone === "filter") {
      transformTarget = "filter";
    } else {
      const st = safeGetAppState(stateRef);
      if (st?.activity === "Parse" || st?.regexDialogOpen) {
        transformTarget = "parse";
      } else if (callbacks?.isFilterOpen?.()) {
        transformTarget = "filter";
      }
    }

    if (transformTarget === "parse") {
      stopEvent(e);
      if (!e.repeat) {
        if (callbacks?.applyActiveParse) {
          callbacks.applyActiveParse();
        } else {
          triggerParseApply();
        }
      }
      return true;
    }

    if (transformTarget === "filter") {
      stopEvent(e);
      if (!e.repeat) {
        callbacks?.applyActiveFilter?.();
      }
      return true;
    }

    return false;
  }

  // 2b. F6 / Shift+F6 -> Cycle focus across workspace zones (always active)
  if (!hasMod && !e.altKey && (key === "F6" || code === "F6")) {
    stopEvent(e);
    if (!e.repeat) {
      cycleFocusZone(stateRef, Boolean(e.shiftKey), callbacks);
    }
    return true;
  }

  // 3. Esc Priority Chain (checked BEFORE isModalOpen for overlays)
  if (!hasMod && !e.altKey && (key === "Escape" || key === "Esc" || code === "Escape")) {
    if (isHintOverlayOpen()) {
      closeHintOverlay();
      stopEvent(e, true);
      return true;
    }
    if (isKeymapOverlayOpen()) {
      closeKeymapOverlay();
      stopEvent(e, true);
      return true;
    }
    if (pendingChord !== null) {
      clearPendingChord();
      stopEvent(e, true);
      return true;
    }
    if (callbacks?.isModalOpen?.() || isModalDialogOpen()) {
      return false;
    }
    if (isEditableTarget(e.target)) {
      (e.target as HTMLElement)?.blur?.();
      stopEvent(e, true);
      return true;
    }
    if (callbacks?.isDetailOpen?.()) {
      callbacks.closeDetailPanel?.();
      setFocusZone("grid");
      stopEvent(e, true);
      return true;
    }
    if (callbacks?.isFilterOpen?.()) {
      callbacks.closeFilterPanel?.();
      setFocusZone("grid");
      stopEvent(e, true);
      return true;
    }
    if (getFocusZone() !== "grid") {
      setFocusZone("grid");
      getGridNavController()?.focusGrid();
      stopEvent(e, true);
      return true;
    }
    return false;
  }

  // 4. Always-available Alt+... shortcuts (strictly e.altKey && !ctrlKey && !metaKey)
  if (e.altKey && !hasMod) {
    // Alt+Shift+ArrowLeft / Alt+Shift+ArrowRight -> Move active tab left / right
    if (e.shiftKey && (key === "ArrowLeft" || code === "ArrowLeft")) {
      stopEvent(e);
      if (!e.repeat) {
        moveActiveTabRelative(stateRef, "left");
      }
      return true;
    }
    if (e.shiftKey && (key === "ArrowRight" || code === "ArrowRight")) {
      stopEvent(e);
      if (!e.repeat) {
        moveActiveTabRelative(stateRef, "right");
      }
      return true;
    }
    // Check Alt+? before Alt+/
    if (key === "?" || (e.shiftKey && (code === "Slash" || key === "/"))) {
      stopEvent(e);
      if (!e.repeat) {
        toggleKeymapOverlay();
      }
      return true;
    }
    if (!e.shiftKey && (key === "/" || code === "Slash" || key === "5" || code === "Digit5")) {
      stopEvent(e);
      if (!e.repeat) {
        openFilterZone(callbacks);
      }
      return true;
    }
    if (!e.shiftKey && (key === "1" || code === "Digit1")) {
      stopEvent(e);
      if (!e.repeat) {
        openSidebarZone("projects", stateRef);
      }
      return true;
    }
    if (!e.shiftKey && (key === "2" || code === "Digit2")) {
      stopEvent(e);
      if (!e.repeat) {
        openSidebarZone("pivot", stateRef);
      }
      return true;
    }
    if (!e.shiftKey && (key === "3" || code === "Digit3")) {
      stopEvent(e);
      if (!e.repeat) {
        openSidebarZone("parse", stateRef);
      }
      return true;
    }
    if (!e.shiftKey && (key === "4" || code === "Digit4")) {
      stopEvent(e);
      if (!e.repeat) {
        openSidebarZone("settings", stateRef);
      }
      return true;
    }
    if (!e.shiftKey && (key === "0" || code === "Digit0")) {
      stopEvent(e);
      if (!e.repeat) {
        setFocusZone("grid");
        getGridNavController()?.focusGrid();
      }
      return true;
    }
    if (!e.shiftKey && (keyLower === "d" || code === "KeyD")) {
      stopEvent(e);
      if (!e.repeat) {
        callbacks?.toggleDetailForActiveRow?.();
      }
      return true;
    }
    if (!e.shiftKey && (keyLower === "f" || code === "KeyF")) {
      stopEvent(e);
      if (!e.repeat) {
        toggleHintOverlay();
      }
      return true;
    }
    return false;
  }

  // 5. KeymapOverlay self-toggle (?) before isModalOpen()
  if (isKeymapOverlayOpen() && !hasMod && !e.altKey && key === "?") {
    closeKeymapOverlay();
    stopEvent(e, true);
    return true;
  }

  // 6. Normal-mode single keys (gated by WCAG 2.1.4 Single-Key Shortcuts toggle)
  if (hasMod || e.altKey) {
    return false;
  }

  if (!isSingleKeyShortcutsEnabled()) {
    clearPendingChord();
    return false;
  }

  if (
    isHintOverlayOpen() ||
    isKeymapOverlayOpen() ||
    isEditableTarget(e.target) ||
    callbacks?.isModalOpen?.() ||
    isModalDialogOpen()
  ) {
    return false;
  }

  if (key === "Shift" || key === "Control" || key === "Alt" || key === "Meta") {
    return false;
  }

  const zone = getFocusZone();

  // 6a. Resolve pending 2-key 'g' chord
  if (pendingChord === "g") {
    if (e.repeat && keyLower === "g" && !e.shiftKey) {
      stopEvent(e);
      return true;
    }
    clearPendingChord();
    if (key === "T" || (e.shiftKey && keyLower === "t")) {
      stopEvent(e);
      if (callbacks?.prevTab) {
        callbacks.prevTab();
      } else {
        switchTabRelative(stateRef, -1);
      }
      return true;
    }
    if (!e.shiftKey) {
      if (key === "g") {
        if (zone === "grid") {
          stopEvent(e);
          getGridNavController()?.moveToRow?.(0);
          return true;
        }
        return false;
      }
      if (key === "t") {
        stopEvent(e);
        if (callbacks?.nextTab) {
          callbacks.nextTab();
        } else {
          switchTabRelative(stateRef, 1);
        }
        return true;
      }
      if (key === "x") {
        stopEvent(e);
        if (callbacks?.closeActiveTab) {
          callbacks.closeActiveTab();
        } else {
          closeCurrentActiveTab(stateRef);
        }
        return true;
      }
      if (key === "p") {
        stopEvent(e);
        callbacks?.parseActiveColumn?.(getGridNavController()?.getActiveColumnId?.());
        return true;
      }
      if (key === "f") {
        stopEvent(e);
        callbacks?.openFilterRawSql?.();
        return true;
      }
      if (key === "d") {
        stopEvent(e);
        openSidebarZone("projects", stateRef);
        return true;
      }
      if (key === "s") {
        stopEvent(e);
        openSidebarZone("settings", stateRef);
        return true;
      }
    }
    return false;
  }

  // 6b. Global landmarks (always active in Normal mode across all zones)
  if (key === "1") {
    stopEvent(e);
    if (!e.repeat) {
      openSidebarZone("projects", stateRef);
    }
    return true;
  }
  if (key === "2") {
    stopEvent(e);
    if (!e.repeat) {
      openSidebarZone("pivot", stateRef);
    }
    return true;
  }
  if (key === "3") {
    stopEvent(e);
    if (!e.repeat) {
      openSidebarZone("parse", stateRef);
    }
    return true;
  }
  if (key === "4") {
    stopEvent(e);
    if (!e.repeat) {
      openSidebarZone("settings", stateRef);
    }
    return true;
  }
  if (key === "0") {
    stopEvent(e);
    if (!e.repeat) {
      setFocusZone("grid");
      getGridNavController()?.focusGrid();
    }
    return true;
  }
  if (key === "f" && !e.shiftKey) {
    stopEvent(e);
    if (!e.repeat) {
      openHintOverlay();
    }
    return true;
  }
  if (key === "?") {
    stopEvent(e);
    if (!e.repeat) {
      toggleKeymapOverlay();
    }
    return true;
  }

  // 6c. Zone-local registered actions (checked before zone defaults & g-chord)
  if (!e.shiftKey) {
    const zoneHandler = getZoneActionHandler(zone, keyLower);
    if (zoneHandler) {
      const allowRepeat =
        keyLower === "arrowleft" ||
        keyLower === "arrowright" ||
        keyLower === "," ||
        keyLower === ".";
      if (e.repeat && !allowRepeat) {
        stopEvent(e);
        return true;
      }
      const handled = zoneHandler(e);
      if (handled !== false) {
        stopEvent(e);
        return true;
      }
    }
  }

  // 6d. Start 2-key 'g' chord (only when current zone did not register a direct 'g' action)
  if (key === "g" && !e.shiftKey) {
    stopEvent(e);
    if (!e.repeat) {
      setPendingChord("g");
    }
    return true;
  }

  // 6e. Global pagination, filter, detail, copy & settings theme shortcuts
  if (key === "{" || (e.shiftKey && key === "[")) {
    stopEvent(e);
    if (!e.repeat) {
      callbacks?.firstPage?.();
    }
    return true;
  }
  if (key === "}" || (e.shiftKey && key === "]")) {
    stopEvent(e);
    if (!e.repeat) {
      callbacks?.lastPage?.();
    }
    return true;
  }
  if (key === "[") {
    stopEvent(e);
    callbacks?.prevPage?.();
    return true;
  }
  if (key === "]") {
    stopEvent(e);
    callbacks?.nextPage?.();
    return true;
  }
  if (key === "/") {
    stopEvent(e);
    if (!e.repeat) {
      openFilterZone(callbacks);
    }
    return true;
  }
  if (key === "d" && !e.shiftKey) {
    stopEvent(e);
    if (!e.repeat) {
      callbacks?.toggleDetailForActiveRow?.();
    }
    return true;
  }
  if (key === "t" && !e.shiftKey) {
    if (zone !== "settings") {
      return false;
    }
    stopEvent(e);
    if (!e.repeat) {
      if (callbacks?.toggleTheme) {
        callbacks.toggleTheme();
      } else {
        toggleActiveTheme();
      }
    }
    return true;
  }
  if (key === "y" && !e.shiftKey) {
    stopEvent(e);
    if (!e.repeat) {
      getGridNavController()?.copyActiveCell();
    }
    return true;
  }
  if (key === "Y") {
    stopEvent(e);
    if (!e.repeat) {
      getGridNavController()?.copyActiveRowJson();
    }
    return true;
  }

  if (zone === "grid") {
    if (key === "G" || (e.shiftKey && keyLower === "g")) {
      stopEvent(e);
      if (!e.repeat) {
        getGridNavController()?.moveToLastRow?.();
      }
      return true;
    }
    if (key === "p" && !e.shiftKey) {
      stopEvent(e);
      if (!e.repeat) {
        callbacks?.parseActiveColumn?.(getGridNavController()?.getActiveColumnId?.());
      }
      return true;
    }
    if (key === "j" || key === "ArrowDown") {
      stopEvent(e);
      getGridNavController()?.moveCell(1, 0);
      return true;
    }
    if (key === "k" || key === "ArrowUp") {
      stopEvent(e);
      getGridNavController()?.moveCell(-1, 0);
      return true;
    }
    if (key === "h" || key === "ArrowLeft") {
      stopEvent(e);
      getGridNavController()?.moveCell(0, -1);
      return true;
    }
    if (key === "l" || key === "ArrowRight") {
      stopEvent(e);
      getGridNavController()?.moveCell(0, 1);
      return true;
    }
    if (key === "Enter") {
      stopEvent(e);
      if (!e.repeat) {
        const opened = getGridNavController()?.openActiveRowDetail();
        if (!opened) {
          callbacks?.toggleDetailForActiveRow?.();
        }
      }
      return true;
    }
    if (key === " ") {
      // Defer to useGridCellExpand.ts so onExpandEvent is never double-fired
      return false;
    }
    return false;
  }

  // Non-grid zones (sidebars, detail, filter)
  if (key === "j" && !e.shiftKey) {
    stopEvent(e);
    stepZoneFocus(zone, 1);
    return true;
  }
  if (key === "k" && !e.shiftKey) {
    stopEvent(e);
    stepZoneFocus(zone, -1);
    return true;
  }
  if ((key === "h" || key === "ArrowLeft") && !e.shiftKey) {
    stopEvent(e);
    stepHorizontalInZone(zone, -1);
    return true;
  }
  if ((key === "l" || key === "ArrowRight") && !e.shiftKey) {
    stopEvent(e);
    stepHorizontalInZone(zone, 1);
    return true;
  }

  if (key === "Enter" && typeof document !== "undefined") {
    const active = document.activeElement as HTMLElement | null;
    const container = getZoneContainer(zone);
    if (active && container && isDescendantOf(active, container)) {
      const tag = typeof active.tagName === "string" ? active.tagName.toUpperCase() : "";
      if (!NATIVE_ACTIVATING_TAGS.has(tag)) {
        stopEvent(e);
        if (!e.repeat) {
          active.click?.();
        }
        return true;
      }
    }
    return false;
  }

  if (key === " " && typeof document !== "undefined") {
    const active = document.activeElement as HTMLElement | null;
    const container = getZoneContainer(zone);
    if (active && container && isDescendantOf(active, container)) {
      const tag = typeof active.tagName === "string" ? active.tagName.toUpperCase() : "";
      if (NATIVE_ACTIVATING_TAGS.has(tag)) {
        return false;
      }
      const cb =
        typeof active.querySelector === "function"
          ? (active.querySelector('input[type="checkbox"]:not([disabled])') as HTMLElement | null)
          : null;
      if (cb) {
        stopEvent(e);
        if (!e.repeat) {
          cb.click?.();
        }
        return true;
      }
    }
    return false;
  }

  return false;
}
