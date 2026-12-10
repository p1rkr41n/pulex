# Pulex Apple HIG Redesign Specification

**Target Platform:** Desktop / Tauri v2 (WebView2 on Windows, WKWebView-compatible CSS)  
**Design System:** Apple Human Interface Guidelines (macOS / iPadOS Desktop Ergonomics) + WCAG 2.2 AAA Compliance  
**Author:** Apple HIG Architect & Lead QA Engineer (`hig-architect-qa`)  
**Status:** Stage 1 Specification (Normative for Stage 2 Implementation)

---

## 1. Apple HIG Three Pillars Mapped to Pulex

| Apple HIG Pillar | Desktop / WebView2 Translation in Pulex | Concrete Architectural Decisions |
|---|---|---|
| **Clarity** | High-legibility forensic typography, semantic color hierarchy, crisp 1px hairline separation, and unambiguous status feedback. | Adopt SF Pro / Segoe UI Variable font stack (`--hig-font-sans`) + monospace `JetBrains Mono` (`--hig-font-mono`) with `font-variant-numeric: tabular-nums`. Enforce **WCAG 2.2 AAA (>= 7.0:1)** contrast on all text/label tokens across every Light and Dark surface, and **>= 3.0:1** on non-text borders and focus rings. |
| **Deference** | Content-first forensic grid and inspector where chrome recedes quietly behind data without heavy borders or noisy shadows. | Replace boxed Material/Blueprint chrome with Apple-style `.insetGrouped` sidebars (`--hig-bg-grouped` canvas + `--hig-bg-elevated` rounded cards), Safari-style pill tabs in `TabBar`, `UISegmentedControl`-style switchers in `SettingsMenu`, `SavedQuerySidebar`, `FilterEditor`, and `ParseSidebar`, and whisper-quiet dividers (`--hig-separator`). |
| **Depth** | Distinct surface layering, realistic translucent-feel chrome cues, spring motion curves, and opaque elevated sheets/menus. | Maintain a 3-tier elevation hierarchy (Primary Canvas -> Chrome / Secondary Surface -> Elevated Cards / Opaque Modals & Context Menus). Use `--hig-ease-spring: cubic-bezier(0.22, 1, 0.36, 1)` for responsive micro-interactions while strictly honoring `@media (prefers-reduced-motion: reduce)` and `html.pulex-reduced-motion`. |

---

## 2. Exact CSS Custom Property Token Table & Compatibility Bridges

All new Apple HIG tokens live under `--hig-*` in `less/tuiTokens.less` (`:root` for Light Mode; `html.bp4-dark, html.toad-dark, body.bp4-dark, body.toad-dark, .bp4-dark, .toad-dark` for Dark Mode) and bridge directly into `--pulex-*` and `--md-sys-color-*` compatibility tokens.

### 2.1 Light Mode Tokens (`:root`)

| Token Name | Resolved Value | Role / Mapping | Tested Contrast (Min across `#ffffff`, `#f6f7f9`, `#f2f2f7`) |
|---|---|---|---|
| `--hig-bg-primary` | `#ffffff` | Primary grid/card surface (`systemBackground`) | Surface |
| `--hig-bg-secondary` | `#f6f7f9` | Secondary chrome/toolbar surface (`secondarySystemBackground`) | Surface |
| `--hig-bg-grouped` | `#f2f2f7` | Inset-grouped sidebar canvas (`systemGroupedBackground`) | Surface |
| `--hig-bg-elevated` | `#ffffff` | Elevated grouped card & modal surface (`secondarySystemGroupedBackground`) | Surface |
| `--hig-bg-tertiary` | `#e5e5ea` | Recessed segmented-control track & tertiary fill (`tertiarySystemBackground`) | Surface |
| `--hig-bg-chrome` | `#f5f5f7` | Activity rail, TabBar track, BottomHintsBar chrome | Surface |
| `--hig-label` | `#1c1c1e` | Primary label ink | `15.24:1` (`17.01` on `#fff`, `15.86` on `#f6f7f9`, `15.24` on `#f2f2f7`) |
| `--hig-label-secondary` | `#3c3c43` | Secondary/muted label ink (`secondaryLabel` opaque) | `9.80:1` (`10.94` on `#fff`, `10.21` on `#f6f7f9`, `9.80` on `#f2f2f7`) |
| `--hig-separator` | `rgba(60, 60, 67, 0.16)` | Hairline divider (`separator`) | Hairline |
| `--hig-separator-opaque` | `#d1d1d6` | Opaque hairline divider (`opaqueSeparator`) | Hairline |
| `--hig-blue` | `#007aff` | Apple systemBlue (non-focus accents, tab pill indicator, icons) | `3.60:1` graphical |
| `--hig-blue-text` | `#004494` | Deep accessible Apple Blue for AAA text & focus rings | **`8.35:1`** (`9.31` on `#fff`, `8.69` on `#f6f7f9`, `8.35` on `#f2f2f7`) |
| `--hig-orange` | `#c96a00` | Apple accessible systemOrange (Transform accent borders/bars) | `3.60:1` graphical |
| `--hig-orange-text` | `#7a3b00` | Deep accessible Apple Orange/Amber for AAA text & transform focus ring | **`7.67:1`** (`8.56` on `#fff`, `7.99` on `#f6f7f9`, `7.67` on `#f2f2f7`) |
| `--hig-green` | `#1e824c` | Apple accessible systemGreen | `4.19:1` graphical |
| `--hig-green-text` | `#0b5b2c` | Deep accessible Apple Green for AAA status text | **`7.39:1`** (`8.24` on `#fff`, `7.69` on `#f6f7f9`, `7.39` on `#f2f2f7`) |
| `--hig-red` | `#d70015` | Apple accessible systemRed (destructive borders/alerts) | `4.77:1` graphical |
| `--hig-red-text` | `#9b111e` | Deep accessible Apple Red for AAA error/destructive text | **`7.55:1`** (`8.42` on `#fff`, `7.86` on `#f6f7f9`, `7.55` on `#f2f2f7`) |
| `--hig-gray` | `#6e6e73` | Apple systemGray for non-text control borders | **`4.54:1`** (`5.07` on `#fff`, `4.73` on `#f6f7f9`, `4.54` on `#f2f2f7`) |
| `--hig-gray-text` | `#2c2c2e` | Deep Apple Gray for AAA system text | **`12.49:1`** (`13.94` on `#fff`, `13.00` on `#f6f7f9`, `12.49` on `#f2f2f7`) |

### 2.2 Dark Mode Tokens (`.bp4-dark, .toad-dark`)

| Token Name | Resolved Value | Role / Mapping | Tested Contrast (Min across `#1c1c1e`, `#25262c`, `#2c2c2e`, `#2d2f36`, `#3a3a3c`) |
|---|---|---|---|
| `--hig-bg-primary` | `#1c1c1e` | Primary grid/dark canvas (`systemBackground` Dark) | Surface |
| `--hig-bg-secondary` | `#25262c` | Ergonomic slate secondary chrome (`#25262c` modal header/footer compat) | Surface |
| `--hig-bg-grouped` | `#1c1c1e` | Inset-grouped sidebar canvas (`systemGroupedBackground` Dark) | Surface |
| `--hig-bg-elevated` | `#2c2c2e` | Elevated grouped card surface (`secondarySystemGroupedBackground` Dark) | Surface |
| `--hig-bg-elevated-high` | `#2d2f36` | High-elevation opaque modal/dialog/popover surface | Surface |
| `--hig-bg-tertiary` | `#3a3a3c` | Tertiary interactive fill & segmented active thumb (`tertiarySystemBackground` Dark) | Surface |
| `--hig-bg-chrome` | `#25262c` | Activity rail, TabBar track, BottomHintsBar chrome | Surface |
| `--hig-label` | `#f5f5f7` | Primary label ink Dark | `10.42:1` (`15.63` on `#1c1c1e`, `13.85` on `#25262c`, `12.80` on `#2c2c2e`, `12.27` on `#2d2f36`, `10.42` on `#3a3a3c`) |
| `--hig-label-secondary` | `#d1d1d6` | Secondary/muted label ink Dark | **`7.46:1`** (`11.18` on `#1c1c1e`, `9.91` on `#25262c`, `9.16` on `#2c2c2e`, `8.78` on `#2d2f36`, `7.46` on `#3a3a3c`) |
| `--hig-separator` | `rgba(255, 255, 255, 0.12)` | Hairline divider Dark | Hairline |
| `--hig-separator-opaque` | `#38383a` | Opaque hairline divider Dark | Hairline |
| `--hig-blue` | `#66b8ff` | Apple Dark Blue accent (`8.33:1` with `#0a1929` on-solid) | Graphical / solid badge |
| `--hig-blue-text` | `#99d5ff` | Ice Apple Blue for AAA text & focus ring Dark | **`7.20:1`** (`10.79` on `#1c1c1e`, `9.56` on `#25262c`, `8.84` on `#2c2c2e`, `8.47` on `#2d2f36`, `7.20` on `#3a3a3c`) |
| `--hig-orange` | `#ff9f0a` | Apple systemOrange Dark | Graphical |
| `--hig-orange-text` | `#ffd452` | Warm Apple Gold for AAA text & transform focus ring Dark | **`7.99:1`** (`11.98` on `#1c1c1e`, `10.62` on `#25262c`, `9.82` on `#2c2c2e`, `9.41` on `#2d2f36`, `7.99` on `#3a3a3c`) |
| `--hig-green` | `#30d158` | Apple systemGreen Dark | Graphical |
| `--hig-green-text` | `#6ce89c` | Mint Apple Green for AAA status text Dark | **`7.38:1`** (`11.07` on `#1c1c1e`, `9.81` on `#25262c`, `9.07` on `#2c2c2e`, `8.69` on `#2d2f36`, `7.38` on `#3a3a3c`) |
| `--hig-red` | `#ff453a` | Apple systemRed Dark | Graphical |
| `--hig-red-text` | `#ffbfb8` | Coral Apple Red for AAA danger/error text Dark | **`7.24:1`** (`10.85` on `#1c1c1e`, `9.62` on `#25262c`, `8.89` on `#2c2c2e`, `8.52` on `#2d2f36`, `7.24` on `#3a3a3c`) |
| `--hig-gray` | `#8e8e93` | Apple systemGray for Dark non-text control borders | **`3.48:1`** (`5.22` on `#1c1c1e`, `4.63` on `#25262c`, `4.27` on `#2c2c2e`, `4.10` on `#2d2f36`, `3.48` on `#3a3a3c`) |
| `--hig-gray-text` | `#e5e5ea` | Apple systemGray5 for AAA Dark system text | **`9.04:1`** (`13.55` on `#1c1c1e`, `12.01` on `#25262c`, `11.10` on `#2c2c2e`, `10.64` on `#2d2f36`, `9.04` on `#3a3a3c`) |

### 2.3 Shared Typography, Shape & Motion Tokens (`:root`)

```css
--hig-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
--hig-font-mono: "SF Mono", "JetBrains Mono", Consolas, ui-monospace, monospace;
--hig-ease-spring: cubic-bezier(0.22, 1, 0.36, 1);
--hig-ease-decelerate: cubic-bezier(0.16, 1, 0.3, 1);
--hig-duration-fast: 150ms;
--hig-duration-normal: 220ms;
--hig-radius-squircle-sm: 8px;
--hig-radius-squircle-md: 10px;
--hig-radius-squircle-lg: 12px;
--hig-radius-pill: 999px;
--hig-shadow-card: 0 1px 3px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04);
--hig-shadow-sheet: 0 20px 48px rgba(15, 23, 42, 0.24), 0 4px 12px rgba(15, 23, 42, 0.10);
--hig-shadow-menu: 0 10px 28px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
```

Dark Mode shadow overrides:
```css
--hig-shadow-card: 0 1px 4px rgba(0, 0, 0, 0.32);
--hig-shadow-sheet: 0 24px 56px rgba(0, 0, 0, 0.64), 0 6px 16px rgba(0, 0, 0, 0.36);
--hig-shadow-menu: 0 12px 32px rgba(0, 0, 0, 0.50), 0 2px 8px rgba(0, 0, 0, 0.28);
```

### 2.4 Compatibility Bridges (`--pulex-*` & `--md-sys-color-*`)

| Legacy / Bridge Token | Light Value | Dark Value | Notes |
|---|---|---|---|
| `--pulex-group-data` | `var(--hig-blue)` (`#007aff`) | `var(--hig-blue)` (`#66b8ff`) | Non-text data accent |
| `--pulex-group-data-text` | `var(--hig-blue-text)` (`#004494`) | `var(--hig-blue-text)` (`#99d5ff`) | >= 7.0:1 AAA on all tested Light & Dark surfaces |
| `--pulex-group-data-soft` | `rgba(0, 122, 255, 0.08)` | `rgba(102, 184, 255, 0.08)` | Strictly capped at `0.08` alpha |
| `--pulex-group-data-border` | `rgba(0, 122, 255, 0.34)` | `rgba(102, 184, 255, 0.38)` | Subtle group border |
| `--pulex-group-data-on-solid` | `#ffffff` | `#0a1929` | `9.31:1` Light on `#004494`, `8.33:1` Dark on `#66b8ff` |
| `--pulex-group-transform` | `var(--hig-orange)` (`#c96a00`) | `var(--hig-orange)` (`#ff9f0a`) | Transform/Filter accent |
| `--pulex-group-transform-text` | `var(--hig-orange-text)` (`#7a3b00`) | `var(--hig-orange-text)` (`#ffd452`) | >= 7.0:1 AAA on all tested Light & Dark surfaces |
| `--pulex-group-transform-solid` | `#f5a623` | `#f5a623` | Solid amber pill background |
| `--pulex-group-transform-soft` | `rgba(201, 106, 0, 0.08)` | `rgba(255, 159, 10, 0.08)` | Strictly capped at `0.08` alpha |
| `--pulex-group-transform-border` | `rgba(201, 106, 0, 0.36)` | `rgba(255, 159, 10, 0.40)` | Subtle transform border |
| `--pulex-group-transform-on-solid` | `#1c1c1e` | `#1c1c1e` | `8.39:1` AAA on `#f5a623` |
| `--pulex-group-system` | `var(--hig-gray)` (`#6e6e73`) | `#aeaeb2` | System chrome accent |
| `--pulex-group-system-text` | `var(--hig-gray-text)` (`#2c2c2e`) | `var(--hig-gray-text)` (`#e5e5ea`) | >= 7.0:1 AAA on all tested Light & Dark surfaces |
| `--pulex-group-system-soft` | `rgba(110, 110, 115, 0.08)` | `rgba(174, 174, 178, 0.08)` | Strictly capped at `0.08` alpha |
| `--pulex-group-system-border` | `rgba(110, 110, 115, 0.32)` | `rgba(174, 174, 178, 0.34)` | Subtle system border |
| `--pulex-group-system-on-solid` | `#ffffff` | `#1c1c1e` | `13.94:1` Light on `#2c2c2e`, `8.29:1` Dark on `#aeaeb2` |
| `--pulex-status-ok` | `var(--hig-green)` (`#1e824c`) | `var(--hig-green)` (`#30d158`) | Status OK icon/border |
| `--pulex-status-ok-text` | `var(--hig-green-text)` (`#0b5b2c`) | `var(--hig-green-text)` (`#6ce89c`) | >= 7.0:1 AAA on all tested Light & Dark surfaces |
| `--pulex-status-ok-soft` | `rgba(30, 130, 76, 0.08)` | `rgba(48, 209, 88, 0.08)` | Strictly capped at `0.08` alpha |
| `--pulex-status-ok-border` | `rgba(30, 130, 76, 0.34)` | `rgba(48, 209, 88, 0.38)` | Status OK border |
| `--pulex-status-danger` | `var(--hig-red)` (`#d70015`) | `var(--hig-red)` (`#ff453a`) | Danger icon/border |
| `--pulex-status-danger-text` | `var(--hig-red-text)` (`#9b111e`) | `var(--hig-red-text)` (`#ffbfb8`) | >= 7.0:1 AAA on all tested Light & Dark surfaces |
| `--pulex-status-danger-soft` | `rgba(215, 0, 21, 0.08)` | `rgba(255, 69, 58, 0.08)` | Strictly capped at `0.08` alpha |
| `--pulex-status-danger-border` | `rgba(215, 0, 21, 0.34)` | `rgba(255, 69, 58, 0.38)` | Danger border |
| `--pulex-muted-text` | `var(--hig-label-secondary)` (`#3c3c43`) | `var(--hig-label-secondary)` (`#d1d1d6`) | >= 7.0:1 AAA (`9.80:1` Light min, `7.46:1` Dark min) |
| `--pulex-control-border` | `var(--hig-gray)` (`#6e6e73`) | `var(--hig-gray)` (`#8e8e93`) | >= 3.0:1 UI component (`4.54:1` Light min, `3.48:1` Dark min) |
| `--pulex-focus-ring` | `var(--pulex-group-data-text)` | `var(--pulex-group-data-text)` | `8.69:1` on `#f6f7f9`, `8.47:1` on `#2d2f36` |
| `--pulex-focus-ring-transform` | `var(--pulex-group-transform-text)` | `var(--pulex-group-transform-text)` | `7.99:1` on `#f6f7f9`, `9.41:1` on `#2d2f36` |
| `--pulex-zone-focus-line` | `#c7c7cc` | `#48484a` | 1px subtle zone divider |
| `--pulex-trigger-line` | `#c7c7cc` | `#48484a` | Splitter hover hairline |
| `--pulex-trigger-line-active` | `#aeaeb2` | `#636366` | Splitter active hairline |
| `--pulex-trigger-line-subtle` | `rgba(110, 110, 115, 0.24)` | `rgba(174, 174, 178, 0.22)` | Subtle handle |
| `--md-sys-color-surface` | `var(--hig-bg-primary)` (`#ffffff`) | `#1e1f24` | Preserves dark grid surface |
| `--md-sys-color-surface-dim` | `var(--hig-bg-secondary)` (`#f6f7f9`) | `#18181c` | Preserves gentle dark canvas |
| `--md-sys-color-surface-container-low` | `var(--hig-bg-grouped)` (`#f2f2f7`) | `#1b1c21` | Preserves `test_modal_popup_surface.js` `#1b1c21` |
| `--md-sys-color-surface-container` | `var(--hig-bg-chrome)` (`#f5f5f7`) | `#25262c` | Preserves `test_modal_popup_surface.js` `#25262c` |
| `--md-sys-color-surface-container-high` | `var(--hig-bg-elevated)` (`#ffffff`) | `#2d2f36` | Preserves `test_modal_popup_surface.js` `#ffffff` / `#2d2f36` |
| `--md-sys-color-on-surface` | `var(--hig-label)` (`#1c1c1e`) | `var(--hig-label)` (`#f5f5f7`) | Primary text bridge |
| `--md-sys-color-on-surface-variant` | `var(--hig-label-secondary)` (`#3c3c43`) | `var(--hig-label-secondary)` (`#d1d1d6`) | Secondary text bridge |
| `--md-sys-color-outline` | `var(--hig-gray)` (`#6e6e73`) | `var(--hig-gray)` (`#8e8e93`) | Outline bridge |
| `--md-sys-color-outline-variant` | `var(--hig-separator-opaque)` (`#d1d1d6`) | `var(--hig-separator-opaque)` (`#38383a`) | Hairline border bridge |

---

## 3. Mandatory Regression & Accessibility Guardrails (Do Not Break!)

Stage 2 implementation workers MUST strictly adhere to these invariant contracts verified by Suites 1-21:

1. **Zero `pt` Units**: Use `px`, `rem`, or `ch` only across every `.less` and `.scss` file. Never emit `pt` font sizes.
2. **Zero Legacy Blue Hexes in `:focus*` Rules**: Never place `#0284c7`, `#38bdf8`, `#2b95d6`, `#8ab4f8`, `#1a73e8`, `#137cbd`, or `--md-sys-color-primary` inside any `:focus`, `:focus-visible`, `:focus-within`, or `.is-focused` block. Always use `var(--pulex-focus-ring)` or `var(--pulex-focus-ring-transform)`.
3. **Opaque Modal & Popup Surfaces (`test_modal_popup_surface.js`)**:
   - Preserve exact fallback hexes inside `tuiTokens.less` modal/palette rules:
     - `.pulex-tui-modal-dialog` Light: `background-color: var(--md-sys-color-surface-container-high, #ffffff);` and `border-radius: 10px;`
     - `.bp4-dark .pulex-tui-modal-dialog` & `.pulex-tui-modal-body` Dark: `var(--md-sys-color-surface-container-high, #2d2f36)`
     - `.bp4-dark .pulex-tui-modal-header` & `.pulex-tui-modal-footer` Dark: `var(--md-sys-color-surface-container, #25262c)`
     - `.bp4-dark .pulex-confirm-danger-input` Dark: `var(--md-sys-color-surface-container-low, #1b1c21)`
   - Preserve backdrop scrims: `rgba(15, 23, 42, 0.56)` + `backdrop-filter: blur(2px)` (Light), `rgba(0, 0, 0, 0.68)` (Dark).
   - Preserve explicit widths: `820px` (`.pulex-keymap-dialog`), `640px` (`.pulex-command-palette-dialog`), `440px` (`.pulex-about-dialog`).
   - `.pulex-palette-search-wrap`, `.pulex-palette-input`, `.pulex-palette-listbox`, `.pulex-context-menu` MUST keep opaque backgrounds (`alpha >= 1`).
4. **Structural & Density Gates (`test_design_audit_fixes.js` & `test_multi_tab.js`)**:
   - `activityBar.less`: `width: 52px`, buttons `44px x 44px`.
   - `tabBar.less`: `.pulex-tab-bar` keeps `min-height: 32px; height: auto;` (NEVER `max-height: 32px`), `.pulex-tab-close-btn::after` keeps `24px` minimum hit target, `.pulex-tab-wrapper.is-active::before` keeps `bottom: 0` so top `1px` zone focus line stays unobstructed, and compiled CSS references `--pulex-group-data`, `.bp4-dark .pulex-tab-bar`, `.toad-dark .pulex-tab-bar`.
   - `footer.less`: Never add `transition: height` or `height: 32px; max-height: 32px; overflow: hidden`. `.pager-btn` >= `24px`, `.pulex-hints-right` keeps `margin-left: auto`, `@media (max-width: 1279px)` hides `.pulex-footer-pagesize-wrapper` with `display: none`.
   - `tadviewer.less`: Keep `"Segoe UI Variable Text"`, `"JetBrains Mono"`, and `tabular-nums` in the stack alongside `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display"`.
   - `columnSelector.less`: `.col-type-badge` keeps `border: none; background-color: transparent; padding: 0;`.
   - `eventDetailSidebar.less`: `.btn-event-expand-pill` keeps `width: 18px; height: 18px;` with zero drop-shadow on `.btn-event-expand.active`, and `.slick-cell.slick-cell-expand-col.active` + `:has(.btn-event-expand.active)` preserved.
   - `SettingsMenu` (`activityBar.less`): `.pulex-settings-content` keeps `flex: 1 1 auto` & `justify-content: safe flex-end`; `.pulex-settings-menu` & `.pulex-settings-bottom` keep `margin-top: auto`.
5. **Reduced Motion & Forced Colors**:
   - All `var(--hig-ease-spring)` transitions MUST collapse under `@media (prefers-reduced-motion: reduce)` and `html.pulex-reduced-motion` / `body.pulex-reduce-motion`.
   - `@media (forced-colors: active)` MUST preserve `Canvas`/`CanvasText`/`Highlight` overrides.
6. **Existing Legacy Hex Gate Notice (`tests/test_tui_keyboard_theme.js` Test 1.1)**:
   - `tests/test_tui_keyboard_theme.js` Section 1.1 currently asserts legacy Tailwind hex literals (`#0284c7`, `#075985`, `#065f46`, `#3f4f61`, `#38bdf8`, `#7dd3fc`, `#fbbf24`, `#6ee7b7`, `#fca5a5`, `#c4c8d4`). Mathematical verification proves `#065f46` (`6.89:1` on `#f2f2f7`) and `#7dd3fc`/`#fbbf24`/`#fca5a5` (`6.81`/`6.80`/`5.98:1` on `#3a3a3c`) CANNOT satisfy WCAG 2.2 AAA `>= 7.0:1` on Apple HIG grouped/tertiary surfaces. Therefore, updating `--pulex-*` to the Apple HIG AAA tokens in Stage 2 requires coordinating a matching test update in `tests/test_tui_keyboard_theme.js` Section 1.1 in Stage 2/3.

---

## 4. Component Specifications by Ownership Group

### Group 1: Core Tokens, Shell & Chrome
**Files:** `less/tuiTokens.less`, `less/tadviewer.less`, `less/activityBar.less`, `less/tabBar.less`, `less/footer.less`

1. **`less/tuiTokens.less`**:
   - Define full Light & Dark `--hig-*` palette, font, radius, shadow, and spring motion tokens at top of file, bridging to `--pulex-*` and `--md-sys-color-*`.
   - **Spotlight Command Palette** (`.pulex-command-palette-overlay`, `.pulex-command-palette`, `.pulex-palette-search-wrap`, `.pulex-palette-option`):
     - Elevated search input bar with clean Spotlight spacing (`padding: 12px 16px`), crisp `16px` search icon, subtle pill mode badge (`border-radius: var(--hig-radius-pill)`), rounded `8px` option rows (`margin: 2px 8px; border-radius: 8px; min-height: 38px;`), `var(--hig-ease-spring)` hover/selection transition, and opaque `--md-sys-color-surface-container-high` (`#ffffff` / `#2d2f36`) surface.
   - **HIG Context Menu** (`.pulex-context-menu`, `.pulex-context-menu-header`, `.pulex-context-menu-item`):
     - Rounded `10px` menu shell (`border-radius: var(--hig-radius-squircle-md)`), `padding: 6px`, inset `6px` rounded menu items (`margin: 1px 4px; border-radius: 6px;`), hairline dividers (`--hig-separator`), `var(--hig-shadow-menu)`.
   - **HIG Quick Start & Keymap Cards**:
     - Inset-grouped steps and 3-group cards using `--hig-bg-elevated`, `border-radius: var(--hig-radius-squircle-md)` (`10px`), `1px solid var(--hig-separator-opaque)`, `--hig-shadow-card`.
   - **Comfortable Density (`html.pulex-density-comfortable`)**:
     - Maintain `14px` base font size and `min-width: 44px !important; min-height: 44px !important;` on all interactive chrome buttons, close buttons, pager buttons, and tabs.

2. **`less/tadviewer.less`**:
   - Update `html, body, .toad-app-pane, .tad-app-pane` to `font-family: var(--hig-font-sans, -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif);` and `-webkit-font-smoothing: antialiased;`.
   - Set canvas backgrounds to `var(--hig-bg-grouped)` (`#f2f2f7` Light / `#18181c` Dark) for center empty/loading/error panes, with elevated `16px` squircle center cards (`--hig-bg-elevated`, `--hig-shadow-card`) and pill-shaped primary/secondary CTAs (`border-radius: var(--hig-radius-pill)`).
   - Bridge `--md-sys-color-*` Light/Dark tokens to `--hig-*` consistently while preserving `--toad-grid-row-even/odd/header`.

3. **`less/activityBar.less`**:
   - Rail `.activityBar`: `width: 52px; min-width: 52px; background-color: var(--hig-bg-chrome); border-right: 1px solid var(--hig-separator-opaque);`.
   - Tool buttons `.activityBar .bp4-button`: `44px x 44px` squircle (`border-radius: var(--hig-radius-squircle-md)` = `10px`), subtle `var(--hig-ease-spring)` press scale (`&:active:not(:disabled) { transform: scale(0.95); }`), tinted squircle active pill (`--pulex-group-*-soft` + crisp `--pulex-group-*-text`).
   - Settings Sidebar (`.pulex-settings-sidebar-shell`):
     - Inset-grouped menu container (`--hig-bg-elevated` card with `border-radius: 10px`, `1px solid var(--hig-separator)`), `UISegmentedControl`-style `.pulex-settings-tabs` (recessed `--hig-bg-tertiary` track, `border-radius: 8px`, elevated active tab pill `--hig-bg-elevated` with `--hig-shadow-card`), bottom action bar with hairline separator.
   - About Pulex Dialog: `440px` width preserved, `10px` squircle badge, inset-grouped `.pulex-about-meta` card (`border-radius: 10px`).

4. **`less/tabBar.less`**:
   - Safari-style pill tabs:
     - `.pulex-tab-bar`: `min-height: 32px; height: auto; background-color: var(--hig-bg-chrome); border-bottom: 1px solid var(--hig-separator-opaque);`.
     - `.pulex-tab-list`: `padding: 4px 6px; gap: 4px;`.
     - `.pulex-tab-wrapper`: `border-radius: var(--hig-radius-squircle-sm)` (`8px`), `border-right: none;` (separated by `4px` gap + subtle pseudo-hairline between inactive tabs), smooth `var(--hig-ease-spring)` transition.
     - Active tab `.pulex-tab-wrapper.is-active`: elevated `var(--hig-bg-elevated)` pill with `--hig-shadow-card` and crisp `2px` bottom pill indicator (`bottom: 0; left: 10px; right: 10px; border-radius: 999px; background-color: var(--pulex-group-data);`).
     - `.pulex-tab-close-btn` retains `::after` `24x24px` hit expansion (`44x44px` in `html.pulex-density-comfortable`).
     - `.pulex-tab-new-btn`: rounded `8px` pill/squircle button (`margin: 4px 6px 4px 2px; border-left: none;`).

5. **`less/footer.less`**:
   - `.pulex-bottom-hints-bar` & `.footer`: `background-color: var(--hig-bg-chrome); border-top: 1px solid var(--hig-separator-opaque);` with subtle `1px` vertical dividers (`--hig-separator`).
   - Filter toggle, filter summary chip, omni-search chip, and command palette trigger styled as clean Apple pills (`border-radius: 8px` / `999px`) with `var(--hig-ease-spring)` hover transitions.
   - Compact `tabular-nums` pagination input and `appearance: none` page-size selector (`--hig-bg-elevated` surface, `--hig-separator-opaque` border, `border-radius: 6px`), preserving `<1280px` page-size hiding and `forced-colors` `appearance: auto`.

### Group 2: Inset-Grouped Sidebars, Filter, Inspector & Parse
**Files:** `less/sidebar.less`, `less/savedQuerySidebar.less`, `less/filterEditor.less`, `less/eventDetailSidebar.less`, `less/nested-dialog.less`, `less/columnSelector.less`, `less/columnList.less`, `less/singleColumnSelect.less`, `less/delayedCalcFooter.less`, `less/modal.less`

1. **`less/sidebar.less`**:
   - `.sidebar` uses `--hig-bg-grouped` (`#f2f2f7` Light / `#1c1c1e` Dark) with `1px solid var(--hig-separator-opaque)` border.
   - `.project-accordion-section` styled as inset-grouped cards (`margin: 6px 8px; border-radius: var(--hig-radius-squircle-md); background-color: var(--hig-bg-elevated); border: 1px solid var(--hig-separator); overflow: hidden;`).
   - `.project-files-table` uses clean sticky headers (`--hig-bg-chrome`), hairline row dividers, and `tabular-nums` file size column. Preserve `:focus-within` on `.project-hover-actions` and `scroll-margin-top`/`bottom: 84px`.

2. **`less/savedQuerySidebar.less`**:
   - `.pulex-sq-scope-tabs` styled as Apple `UISegmentedControl` (`background-color: var(--hig-bg-tertiary); border-radius: 8px; padding: 2px;`) with elevated `--hig-bg-elevated` active pill and `--hig-shadow-card`.
   - `.pulex-sq-card` & `.pulex-sq-composer` styled as inset-grouped cards (`border-radius: 10px; background-color: var(--hig-bg-elevated); border: 1px solid var(--hig-separator-opaque); box-shadow: var(--hig-shadow-card);`) with `var(--hig-ease-spring)` hover transition and pill `+ Add` button.

3. **`less/filterEditor.less`**:
   - `.filter-view-mode-group` styled as Apple `UISegmentedControl` (`--hig-bg-tertiary` track, `border-radius: 8px`, elevated `--hig-bg-elevated` active segment).
   - `.filter-editor-scroll-pane` and `.filter-raw-sql-pane` use `--hig-bg-elevated` (`border-radius: 10px; border: 1px solid var(--hig-separator-opaque);`).
   - `.filter-editor-nested-group` uses `border-radius: 10px` with `3px` semantic leading accent, and `.filter-editor-row` uses `border-radius: 8px`.
   - `.filter-pill-tag` uses pill geometry (`border-radius: 6px`), crisp monospace `tabular-nums`.

4. **`less/eventDetailSidebar.less`**:
   - `.event-detail-sidebar` uses `--hig-bg-grouped` canvas with `--hig-bg-elevated` card surface for `.event-detail-table` (`border-radius: 10px` wrapper or clean hairline rows).
   - `.btn-event-expand-pill` keeps exact `18px x 18px` dimensions, `border-radius: 6px` squircle, zero drop-shadow on `.active`, and `var(--hig-ease-spring)` chevron rotation.
   - `.event-detail-header` uses `--hig-bg-chrome` with `1px solid var(--hig-separator-opaque)` bottom hairline.

5. **`less/nested-dialog.less` & `less/columnSelector.less` & Secondary LESS**:
   - `nested-dialog.less`: `.pulex-parse-mode-switcher` uses Apple segmented pill styling (`--hig-bg-tertiary` track, `--hig-bg-elevated` active thumb, `--hig-shadow-card`), `.sample-scan-controller` and `.nested-table-scroll-wrap` use `10px` inset-grouped card radius.
   - `columnSelector.less`: `.column-selector-toolbar` and `.column-selector` adopt `--hig-bg-grouped` / `--hig-bg-elevated` surface hierarchy; `.colSel-sort-btn` styled as rounded `6px` pill; `.col-type-badge` strictly preserves `border: none; background-color: transparent; padding: 0;`.
   - `columnList.less`, `singleColumnSelect.less`, `modal.less`, `delayedCalcFooter.less`: Bridge borders and backgrounds to `--hig-*` / `--md-sys-color-*` with zero `pt` units and `6px`/`8px`/`10px` Apple radii.

### Group 3: SlickGrid DataGrid & TSX Micro-Polish
**Files:** `src/slickgrid.scss`, `src/components/DataGrid.less`, and non-breaking micro-polish in `src/components/*.tsx` (only if needed)

1. **`src/slickgrid.scss`**:
   - `.slick-header`: `background: var(--hig-bg-chrome, var(--toad-grid-header, #f5f5f7)); border-bottom: 1px solid var(--hig-separator-opaque, #d1d1d6);` and `transition: box-shadow var(--hig-duration-fast, 150ms) var(--hig-ease-spring, ease);`.
   - `.slickgrid-container.is-scrolled .slick-header`: elevated sticky header shadow (`0 2px 8px rgba(15, 23, 42, 0.12)` Light / `0 2px 10px rgba(0, 0, 0, 0.45)` Dark).
   - `.slick-header-column`: SF Pro / Segoe UI Variable `600` weight header labels, subtle vertical hairline divider (`--hig-separator`), and 3-state sort pill `.toad-header-sort-btn` (`border-radius: 5px; font-variant-numeric: tabular-nums;`) using `--pulex-group-data-text` / `--pulex-group-data-soft` / `--pulex-group-data-border` when sorted (`asc`/`desc`) and `--hig-ease-spring` hover transition.
   - Preserve `.slick-header-column.slick-header-sortable .slick-column-name` `margin-right: 24px` clipping gate (`test_3state_sort_autofit.js`).

2. **`src/components/DataGrid.less`**:
   - Active row/cell highlight keeps `--pulex-group-data-soft` (`0.08` alpha) and crisp AAA text (`--hig-label`).
   - Expanded active cell `.slick-cell.slick-cell-active-expanded` and `.slick-cell.slick-cell-expanded-content` use a flat, flush in-place style with `border: 1px solid var(--pulex-control-border)`, `border-radius: 0`, `box-shadow: none`, `padding: 3px 6px`, and flat `--pulex-group-data-soft` tint (no floating card or drop shadow); `.slick-cell.slick-cell-highlighted` shares the flat `1px solid var(--pulex-control-border)` border.
   - Reduced-motion media query & `html.pulex-reduced-motion` suppress all row/cell transitions.

3. **TSX Micro-Polish (Optional & Non-Breaking)**:
   - Preserve 100% of existing WAI-ARIA APG 1.2 attributes (`role`, `aria-*`, `data-zone`, `data-pulex-zone`, `data-tool-id`, `data-tab-id`), keyboard handlers, and class hooks tested by Suites 1-21.
