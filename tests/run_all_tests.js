/**
 * run_all_tests.js
 *
 * Master Test Orchestrator for Toad Tauri v2
 * Executes all test suites in isolated child processes using the active Node runtime:
 * 1. test_tauri_arrow_ipc.js (Apache Arrow IPC stream binary & schema verification)
 * 2. test_grid_scroll_stress.js (100K rows virtual scroll concurrency & memory stress)
 * 3. test_e2e_features.js (Comprehensive Tier 1, Tier 2, Tier 3 feature verification)
 *
 * Returns exit code 0 when all tests pass; returns exit code 1 if any suite fails.
 */

const { spawnSync } = require("child_process");
const path = require("path");

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

const SUITES = [
  {
    name: "Arrow IPC Binary Protocol Suite",
    file: "test_tauri_arrow_ipc.js",
    description: "Verifies 0xFFFFFFFF continuation marker, type fidelity, metadata, and invokeBinary",
  },
  {
    name: "Adversarial Cross-Language Arrow IPC Stress Suite",
    file: "test_adversarial_arrow_ipc_stress.js",
    description: "Verifies Rust-to-JS binary dump bit-fidelity, BigInt > 2^53-1, and corruption guards",
  },
  {
    name: "100K Rows Grid Virtual Scroll & Stress Suite",
    file: "test_grid_scroll_stress.js",
    description: "Verifies O(1) row coordinates, 20-line Smart Expand, FPS benchmark, and memory stability",
  },
  {
    name: "End-to-End Features Suite (Tiers 1, 2, 3)",
    file: "test_e2e_features.js",
    description: "Verifies feature coverage across F01-F33, boundary edge cases, and cross-feature flows",
  },
  {
    name: "Pulex v3.0.0 Parity, Security & Branding Suite",
    file: "test_v30_pulex_upgrade.js",
    description: "Verifies XSS/CSP guards, 20-line ceiling, limit=0 guard, command aliases, and English-only policy",
  },
  {
    name: "Wide-Table & Laptop Peak Protection Suite",
    file: "test_wide_table_protection.js",
    description: "Verifies PagedDataView partial cache clamping, Rust view_planner buildViewRequest delegation, and MultipleLoadingManager LRU byte cap",
  },
  {
    name: "Optimization, Lazy Arrow & Bundle Gate Suite",
    file: "test_qa_optimization_gates.js",
    description: "Verifies Phase 1 pruning, Phase 5 lazy Arrow decoding & 256-row LRU, dist/ bundle & font gates, and English-only policy",
  },
  {
    name: "Settings Menu, Zoom & Shortcuts Gate Suite",
    file: "test_settings_menu.js",
    description: "Verifies native menubar removal, SettingsMenu & AboutDialog contracts, zoom/quit IPC aliases, appCommands controller, and English-only policy",
  },
  {
    name: "Stage 1 & Stage 2 Hardening Gate Suite",
    file: "test_stage1_stage2_hardening.js",
    description: "Verifies CellLineCalculator/ForensicDecoder bounds, 200-col hard cap & virtualization, FilterEditorRow/PivotSidebar/Footer guards, openExternal security, Stage 2 cleanup, and English-only policy",
  },
  {
    name: "Stage 3 Rust-Offload Gate Suite",
    file: "test_stage3_rust_offload.js",
    description: "Verifies R1 histograms 1-IPC & d3utils math, R2 VPivotTree retirement & full-row LRU, R3 open_table_view & event-driven MultipleLoadingManager, R4 knownFilterRowCount pagination, and R5 hygiene",
  },
  {
    name: "TUI Keyboard, Semantic Theme & Overlays Suite",
    file: "test_tui_keyboard_theme.js",
    description: "Verifies 3-group semantic tokens, 2px zone focus line, zero blue focus rings, Settings TUI guide, keyboardNav routing, prefix-free hints, KeyHintOverlay, KeymapOverlay, and Footer pill",
  },
  {
    name: "Multi-Tab Workspace Suite",
    file: "test_multi_tab.js",
    description: "Verifies Multi-Tab state model, TabBar UI, PivotRequester race isolation & LRU re-hydration, MultipleLoadingManager per-tab routing, AppPane/DataGrid/FilterEditor isolation, Projects cleanup, and tab shortcuts",
  },
  {
    name: "Stage 4 Hardening & v3.1.0 Release Gate Suite",
    file: "test_stage4_hardening_release.js",
    description: "Verifies v3.1.0 manifests, MSVC CFG/delayload/RES build.rs, portable window-state & SHA-256 DLL checks, 100MB log rotation, atomic derived_views, SQL/export watchdogs, cwd resolution, .txt/.gz ingestion, Clippy fixes, and English-only release hygiene",
  },
  {
    name: "Design Audit, WCAG 2.2 AAA & WAI-ARIA APG 1.2 Suite",
    file: "test_design_audit_fixes.js",
    description: "Verifies WCAG 2.2 AA/AAA contrast math, focus/reduced-motion/forced-colors/typography LESS gates, LoadingModal removal, 11 APG 1.2 widgets, single-key guard, BackgroundJobStack, CommandPalette, filterPresets, Applied Extractions, and English-only policy",
  },
];

function main() {
  console.log(`\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}   PULEX TAURI v2 - MASTER TEST ORCHESTRATOR & QUALITY SUITE RUNNER   ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`Node Runtime: ${process.execPath}`);
  console.log(`Platform:     ${process.platform} (${process.arch})`);
  console.log(`Date / Time:  ${new Date().toISOString()}\n`);

  const results = [];
  let totalStartTime = process.hrtime.bigint();

  for (let i = 0; i < SUITES.length; i++) {
    const suite = SUITES[i];
    const scriptPath = path.resolve(__dirname, suite.file);

    console.log(`\n${BOLD}${YELLOW}[Suite ${i + 1}/${SUITES.length}] Running ${suite.name} (${suite.file})...${RESET}`);
    console.log(`Scope: ${suite.description}`);
    console.log(`${CYAN}----------------------------------------------------------------------${RESET}`);

    const suiteStart = process.hrtime.bigint();
    const child = spawnSync(process.execPath, [scriptPath], {
      stdio: "inherit",
      cwd: __dirname,
      env: { ...process.env },
    });
    const suiteEnd = process.hrtime.bigint();
    const durationMs = Number(suiteEnd - suiteStart) / 1e6;

    const passed = child.status === 0;
    results.push({
      name: suite.name,
      file: suite.file,
      passed,
      exitCode: child.status,
      durationMs,
    });

    if (passed) {
      console.log(`${GREEN}✔ Suite ${suite.file} PASSED in ${durationMs.toFixed(2)}ms${RESET}`);
    } else {
      console.error(`${RED}✖ Suite ${suite.file} FAILED with exit code ${child.status} (${durationMs.toFixed(2)}ms)${RESET}`);
    }
  }

  const totalEndTime = process.hrtime.bigint();
  const totalDurationMs = Number(totalEndTime - totalStartTime) / 1e6;

  // Print Summary Table
  console.log(`\n\n${BOLD}${CYAN}======================================================================${RESET}`);
  console.log(`${BOLD}${CYAN}                      MASTER TEST EXECUTION SUMMARY                   ${RESET}`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}`);

  let allPassed = true;
  for (const r of results) {
    const statusStr = r.passed
      ? `${GREEN}PASS${RESET}`
      : `${RED}FAIL (code ${r.exitCode})${RESET}`;
    console.log(` • [${statusStr}] ${r.name.padEnd(46)} ${r.durationMs.toFixed(1).padStart(8)} ms`);
    if (!r.passed) {
      allPassed = false;
    }
  }

  console.log(`${CYAN}----------------------------------------------------------------------${RESET}`);
  console.log(`Total Suites Run:      ${results.length}`);
  console.log(`Suites Passed:         ${GREEN}${results.filter((r) => r.passed).length}${RESET}`);
  console.log(`Suites Failed:         ${allPassed ? GREEN + "0" : RED + results.filter((r) => !r.passed).length}${RESET}`);
  console.log(`Total Execution Time:  ${totalDurationMs.toFixed(2)} ms`);
  console.log(`${BOLD}${CYAN}======================================================================${RESET}\n`);

  if (!allPassed) {
    console.error(`${BOLD}${RED}OVERALL STATUS: FAILURE - One or more test suites failed.${RESET}\n`);
    process.exit(1);
  } else {
    console.log(`${BOLD}${GREEN}OVERALL STATUS: SUCCESS - 100% of test suites passed cleanly.${RESET}\n`);
    process.exit(0);
  }
}

main();
