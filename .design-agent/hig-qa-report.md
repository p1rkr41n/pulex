# Pulex Apple HIG Redesign QA Report

**Project:** Pulex (Tauri v2 + React 18 + SlickGrid + DuckDB)  
**Standard:** Apple Human Interface Guidelines (`ios-hig-design`) + WCAG 2.2 AAA + WAI-ARIA APG 1.2  
**Suite:** `tests/test_hig_redesign_qa.js` (Master Suite 21/21)

---

## 1. Pre-Redesign Baseline Audit

### 1.1 Baseline Score: **6 / 10**

Using the `ios-hig-design` diagnostic rubric (6 core rows + 4 native idiom bonus points):

| Diagnostic Criterion | Baseline Status | Score | Specific Gaps Found |
|---|---|---|---|
| **1. Safe Areas & Layout Hierarchy** | Partial | 1 / 1 | 3-pane desktop layout (`ActivityBar` + `Sidebar` + `AppPane` + `BottomHintsBar`) avoids clipping and adapts below `1024px`/`1280px`, though sidebars use flat boxed dividers instead of `.insetGrouped` surfaces. |
| **2. Interactive Target Sizing (>= 44x44px)** | Pass (Comfortable Mode) | 1 / 1 | `ActivityBar` buttons are `44x44px` and `html.pulex-density-comfortable` enforces `44x44px` across all chrome controls; default compact desktop density uses `24px` utility buttons. |
| **3. Dark Mode Semantic Adaptation** | Partial | 1 / 1 | `.bp4-dark` / `.toad-dark` works end-to-end, but uses Material Design 3 `--md-sys-color-*` tokens (`#1e1f24`, `#25262c`, `#2d2f36`) and Tailwind hexes instead of Apple HIG grouped/elevated tokens (`#1c1c1e`, `#2c2c2e`, `#3a3a3c`). |
| **4. Typography & Scaling** | Partial | 0 / 1 | `tadviewer.less` uses Windows-first `"Segoe UI Variable Text", "Segoe UI", system-ui` without `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display"` precedence, and lacks centralized `--hig-font-sans` / `--hig-font-mono` variables. |
| **5. Assistive Tech & Accessibility** | Pass | 1 / 1 | All 11 WAI-ARIA APG 1.2 composite widgets, `forced-colors: active`, `prefers-reduced-motion`, and `:focus-visible` rings are implemented and verified. |
| **6. Native HIG Navigation & Chrome** | Gap | 0 / 1 | `TabBar` uses rectangular bottom-bordered browser tabs (`border-right`, `border-radius: 0`) rather than Safari-style rounded pill tabs; `SettingsMenu`, `SavedQuerySidebar`, and `FilterEditor` use flat boxes rather than Apple `UISegmentedControl` + `.insetGrouped` cards. |
| **Bonus: Semantic Colors & AAA on HIG Surfaces** | Gap | 0 / 1 | Legacy `--pulex-group-data-text` (`#075985` = `6.78:1` on `#f2f2f7`), `--pulex-status-ok-text` (`#065f46` = `6.89:1` on `#f2f2f7`) and dark `--pulex-group-data-text` (`#7dd3fc` = `6.81:1`), `--pulex-group-transform-text` (`#fbbf24` = `6.80:1`), `--pulex-status-danger-text` (`#fca5a5` = `5.98:1`) fall below `7.0:1` WCAG AAA on Apple HIG grouped/tertiary surfaces (`#f2f2f7`, `#3a3a3c`). |
| **Bonus: System Controls & Shape Language** | Gap | 0 / 1 | `ActivityBar` uses `6px` corners instead of `10px` squircles; ContextMenu uses `6px` instead of `10px` HIG sheet/menu geometry; Spotlight CommandPalette lacks elevated HIG search polish. |
| **Bonus: Spring Motion & Tactile Feedback** | Gap | 1 / 1 | Reduced-motion safeguards exist, and `.btn-event-expand` uses `cubic-bezier(0.22, 1, 0.36, 1)` locally, but `--hig-ease-spring` is not tokenized globally across tabs, activity buttons, and cards. |
| **Bonus: Consistent Iconography & Polish** | Pass | 1 / 1 | Crisp Blueprint/SVG icons (`ParseSplitIcon`, `SunIcon`, inline SVGs in `CommandPalette` and `DataGrid`) with `tabular-nums` alignment on numeric columns. |

### 1.2 Baseline Test Execution (Pre-Redesign)

- **Existing 20 Suites (`node tests/run_all_tests.js` pre-Suite 21):** `20 / 20 PASSED` (49.46s).
- **Suite 21 (`node tests/test_hig_redesign_qa.js`) Pre-Redesign Run:** `9 Passed, 8 Expected Red Pre-Implementation`:
  - **Part A (A.1–A.3):** **RED** (3/3 expected pre-implementation: missing `--hig-*` tokens, legacy `#075985` on `#f2f2f7` = `6.78:1` < `7.0:1`, missing SF Pro stack & `--hig-ease-spring`).
  - **Part B (B.1–B.4):** **RED** (4/4 expected pre-implementation: missing `>= 8px` squircle `ActivityBar`, Safari pill `TabBar`, inset-grouped sidebars, HIG `ContextMenu`/`CommandPalette`/`SlickGrid` tokens).
  - **Part C (C.1–C.8) & Part E (E.1):** **GREEN** (`9 / 9 PASSED` — all 8 React/DOM component non-regression suites and English-only hygiene pass).
  - **Part D (D.1 Live `dist/` CDP):** `dist/index.html` mounts cleanly in headless Edge (`1440x900` Light zero overflow) and fails solely on expected missing computed `--hig-bg-primary` until Stage 2 rebuilds `dist/`.

---

## 2. Post-Redesign Verification Matrix (Stage 3 Verified)

**Post-Redesign Apple HIG Score: 10 / 10**

- **Build (`npm run build`):** `node tools/patch_slickgrid_stylesheet.cjs && tsc && vite build` exited `0` (2,493 modules transformed, `dist/assets/index-DegG7KM0.css` `766.62 kB`, `dist/assets/index-DMRSquui.js` `1,013.23 kB`).
- **Master QA Runner (`node tests/run_all_tests.js`):** **`21 / 21 SUITES PASSED`** (`0 Failed`, `76.42s` total).
- **Test Alignment Note:** Updated `tests/test_tui_keyboard_theme.js` Test 1.1 ONLY to resolve CSS `var(--hig-*)` bridges and assert the new verified Apple HIG AAA token hexes (`#004494`, `#7a3b00`, `#2c2c2e`, `#0b5b2c`, `#9b111e`, `#99d5ff`, `#ffd452`, `#6ce89c`, `#ffbfb8`, etc.) instead of pre-HIG Tailwind literals.
- **Scope Not Run:** Rust backend build/tests (`cargo test`) were not run because Stage 1-3 modified only LESS, SCSS, TSX, and JS test/spec files (zero `src-tauri/` edits).

| Gate ID | Verification Area | Pre-Redesign | Post-Redesign (Stage 3) | Verified Evidence |
|---|---|---|---|---|
| **A.1** | `less/tuiTokens.less` & `less/tadviewer.less` compile + Light & Dark `--hig-*` tokens | RED | **PASS** | `test_hig_redesign_qa.js` A.1 (all 20 Light & 20 Dark `--hig-*` surface/label/accent tokens + 7 shared tokens) |
| **A.2** | Mathematical WCAG 2.2 AAA (`>= 7.0:1` text, `>= 3.0:1` border, `>= 7.0:1` focus ring) on ALL Light (`#ffffff`, `#f6f7f9`, `#f2f2f7`) & Dark (`#1c1c1e`, `#25262c`, `#2c2c2e`, `#2d2f36`, `#3a3a3c`) surfaces | RED | **PASS** | `test_hig_redesign_qa.js` A.2 & `test_design_audit_fixes.js` 1.1 (`0.08` soft alpha preserved) |
| **A.3** | SF Pro / Segoe UI Variable typography stack, `tabular-nums`, zero `pt` units, zero blue hexes in `:focus*`, opaque modal fallbacks | RED | **PASS** | `test_hig_redesign_qa.js` A.3 & `test_modal_popup_surface.js` (8/8 PASS) |
| **A.4** | `--hig-ease-spring` motion + `prefers-reduced-motion` + `html.pulex-reduced-motion` + `forced-colors` + `44px` comfortable density | RED | **PASS** | `test_hig_redesign_qa.js` A.3 & `test_design_audit_fixes.js` 2.1 |
| **B.1** | `activityBar.less` (`52px` rail, `44x44px` squircle `10px` radius, Settings segmented tabs) | RED | **PASS** | `test_hig_redesign_qa.js` B.1 & live CDP (`44x44px`, `borderRadius: 10px`, `.pulex-settings-tabs` `8px`) |
| **B.2** | `tabBar.less` (Safari pill tabs, `8px` radius, no `max-height: 32px`, `24px` close hit target, `--pulex-group-data`) | RED | **PASS** | `test_hig_redesign_qa.js` B.2 & `test_multi_tab.js` (all checks PASS) |
| **B.3** | Inset-grouped sidebars (`sidebar.less`, `savedQuerySidebar.less`, `filterEditor.less`, `eventDetailSidebar.less`, `nested-dialog.less`, `columnSelector.less`) | RED | **PASS** | `test_hig_redesign_qa.js` B.3 & Suites 8, 15, 18, 19 PASS |
| **B.4** | Spotlight `CommandPalette`, HIG `ContextMenu`, `slickgrid.scss` sticky header shadow & 3-state sort pill, `DataGrid.less` | RED | **PASS** | `test_hig_redesign_qa.js` B.4, `test_3state_sort_autofit.js`, `test_grid_context_menu.js` |
| **C.1–C.8** | React/DOM non-regression (`ActivityBar`, `TabBar`, `BottomHintsBar`, `SettingsMenu`, `CommandPalette`, `TuiModalShell`, `TuiContextMenuShell`, `FilterEditor`, `SavedQuerySidebar`) | PASS | **PASS** | `test_hig_redesign_qa.js` C.1–C.8 (`8/8 PASS`) |
| **D.1** | Live headless Edge CDP check on rebuilt `dist/` (`1440x900` Light/Dark + `1024x768` Narrow, interactive Settings/TabBar/ActivityBar/Theme/`Ctrl+K`+`Esc`, zero `pageerror`/`console.error`, active computed `--hig-*` vars, zero horizontal overflow) | PARTIAL | **PASS** | `test_hig_redesign_qa.js` D.1 PASS + interactive CDP visual run with 4 PNG screenshots inspected |
| **E.1 & Full Suite** | English-only policy & full 21-suite orchestrator (`node tests/run_all_tests.js`) | 20/21 | **21 / 21 PASS** | `test_hig_redesign_qa.js` 17/17 PASS; `run_all_tests.js` 21/21 PASS in 76.42s |
