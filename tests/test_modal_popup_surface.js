/**
 * test_modal_popup_surface.js
 *
 * Regression & acceptance gate for opaque modal, dialog, command palette,
 * and context menu surfaces across Light, Dark, Comfortable Density,
 * and Windows Forced-Colors modes.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const less = require("less");

const WORKSPACE_ROOT = path.resolve(__dirname, "..");

const BOLD = "\x1b[1m";
const GREEN = "\x1b[32m";
const RED = "\x1b[31m";
const CYAN = "\x1b[36m";
const RESET = "\x1b[0m";

let passCount = 0;
let failCount = 0;

function readRel(relPath) {
  return fs.readFileSync(path.resolve(WORKSPACE_ROOT, relPath), "utf8");
}

function test(name, fn) {
  try {
    fn();
    console.log(`  ${GREEN}\u2714 [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}\u2716 [FAIL]${RESET} ${name}`);
    console.error(`    ${err && err.stack ? err.stack : err}`);
    failCount++;
  }
}

async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  ${GREEN}\u2714 [PASS]${RESET} ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ${RED}\u2716 [FAIL]${RESET} ${name}`);
    console.error(`    ${err && err.stack ? err.stack : err}`);
    failCount++;
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findCssRuleBodies(css, selectorLiteral) {
  const escaped = escapeRegExp(selectorLiteral);
  const re = new RegExp(`(?:^|[},\\n]\\s*)${escaped}(?:\\s*,[^{]*)?\\s*\\{([^}]*)\\}`, "gm");
  const bodies = [];
  let m;
  while ((m = re.exec(css)) !== null) {
    bodies.push(m[1]);
  }
  return bodies;
}

function assertNotTransparentBg(ruleBody, label) {
  assert.ok(
    /background(?:-color)?\s*:/i.test(ruleBody),
    `${label} must declare an explicit background-color`
  );
  assert.strictEqual(
    /background(?:-color)?\s*:\s*transparent\b/i.test(ruleBody),
    false,
    `${label} must NOT use transparent background`
  );
  const rgbaMatch = ruleBody.match(
    /background(?:-color)?\s*:[^;]*rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/i
  );
  if (rgbaMatch) {
    const alpha = parseFloat(rgbaMatch[1]);
    assert.ok(
      alpha >= 1,
      `${label} surface alpha must be opaque (got ${alpha})`
    );
  }
}

async function main() {
  console.log(`\n${BOLD}${CYAN}=== Modal & Popup Opaque Surface Test Suite ===${RESET}`);

  const tokensLess = readRel("less/tuiTokens.less");
  const activityLess = readRel("less/activityBar.less");
  const lessOpts = { paths: [path.resolve(WORKSPACE_ROOT, "less")] };

  const tokensCss = (await less.render(tokensLess, lessOpts)).css;
  const activityCss = (await less.render(activityLess, lessOpts)).css;
  const combinedCss = tokensCss + "\n" + activityCss;

  await asyncTest("1. TuiModalShell shell, backdrop scrim, and opaque Light card surface compile cleanly", async () => {
    const shellRules = findCssRuleBodies(tokensCss, ".pulex-tui-modal-shell");
    assert.ok(shellRules.length > 0, ".pulex-tui-modal-shell rule must exist");
    const shellBody = shellRules.join("\n");
    assert.ok(/position:\s*fixed/i.test(shellBody), ".pulex-tui-modal-shell must be position: fixed");
    assert.ok(/inset:\s*0/i.test(shellBody), ".pulex-tui-modal-shell must use inset: 0");
    assert.ok(/z-index:\s*2600/i.test(shellBody), ".pulex-tui-modal-shell must set z-index: 2600");
    assert.strictEqual(
      /background(?:-color)?\s*:/i.test(shellBody),
      false,
      ".pulex-tui-modal-shell must NOT apply background-color (scrim belongs on .pulex-tui-modal-backdrop)"
    );

    const backdropRules = findCssRuleBodies(tokensCss, ".pulex-tui-modal-backdrop");
    assert.ok(backdropRules.length > 0, ".pulex-tui-modal-backdrop rule must exist");
    const backdropBody = backdropRules[0];
    assert.ok(/position:\s*fixed/i.test(backdropBody), ".pulex-tui-modal-backdrop must be position: fixed");
    assert.ok(/inset:\s*0/i.test(backdropBody), ".pulex-tui-modal-backdrop must cover viewport with inset: 0");
    assert.ok(/rgba\(\s*15\s*,\s*23\s*,\s*42\s*,\s*0\.56\s*\)/i.test(backdropBody), ".pulex-tui-modal-backdrop must use rgba(15, 23, 42, 0.56) scrim");
    assert.ok(/backdrop-filter:\s*blur\(2px\)/i.test(backdropBody), ".pulex-tui-modal-backdrop must apply subtle blur(2px)");

    const keymapBackdropRules = findCssRuleBodies(tokensCss, ".pulex-keymap-backdrop");
    assert.ok(keymapBackdropRules.length > 0, ".pulex-keymap-backdrop rule must exist");
    assert.ok(
      /rgba\(\s*15\s*,\s*23\s*,\s*42\s*,\s*0\.56\s*\)/i.test(keymapBackdropRules[0]),
      ".pulex-keymap-backdrop must match .pulex-tui-modal-backdrop scrim opacity"
    );

    const dialogRules = findCssRuleBodies(tokensCss, ".pulex-tui-modal-dialog");
    const lightDialog = dialogRules.find((b) => /position:\s*relative/i.test(b));
    assert.ok(lightDialog, "Primary .pulex-tui-modal-dialog rule must exist with position: relative");
    assert.ok(/position:\s*relative/i.test(lightDialog));
    assert.ok(/z-index:\s*1/i.test(lightDialog));
    assert.ok(/--md-sys-color-surface-container-high,\s*#ffffff/i.test(lightDialog));
    assertNotTransparentBg(lightDialog, "Light .pulex-tui-modal-dialog");
    assert.ok(/border:\s*1px\s+solid/i.test(lightDialog));
    assert.ok(/border-radius:\s*10px/i.test(lightDialog));
    assert.ok(/box-shadow:/i.test(lightDialog));
  });

  test("2. TuiModalShell header, title, close button, body, and footer rules are complete and opaque", () => {
    for (const sel of [
      ".pulex-tui-modal-header",
      ".pulex-tui-modal-title",
      ".pulex-tui-modal-close",
      ".pulex-tui-modal-body",
      ".pulex-tui-modal-body > .bp4-dialog-body",
      ".pulex-tui-modal-body > .bp4-dialog-footer",
      ".pulex-tui-modal-footer",
    ]) {
      const rules = findCssRuleBodies(tokensCss, sel);
      assert.ok(rules.length > 0, `${sel} must be defined in compiled CSS`);
    }

    assertNotTransparentBg(
      findCssRuleBodies(tokensCss, ".pulex-tui-modal-header")[0],
      "Light .pulex-tui-modal-header"
    );
    assertNotTransparentBg(
      findCssRuleBodies(tokensCss, ".pulex-tui-modal-body")[0],
      "Light .pulex-tui-modal-body"
    );
    assertNotTransparentBg(
      findCssRuleBodies(tokensCss, ".pulex-tui-modal-body > .bp4-dialog-footer")[0],
      "Light .pulex-tui-modal-body > .bp4-dialog-footer"
    );
    assertNotTransparentBg(
      findCssRuleBodies(tokensCss, ".pulex-tui-modal-footer")[0],
      "Light .pulex-tui-modal-footer"
    );
  });

  test("3. Dark mode modal scrim and surfaces use opaque dark Material 3 tokens", () => {
    assert.ok(
      /\.bp4-dark\s+\.pulex-tui-modal-backdrop[\s\S]*?rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\.68\s*\)/i.test(
        tokensCss
      ),
      "Dark mode .pulex-tui-modal-backdrop must darken scrim to rgba(0, 0, 0, 0.68)"
    );
    assert.ok(
      /\.bp4-dark\s+\.pulex-tui-modal-dialog[\s\S]*?--md-sys-color-surface-container-high,\s*#2d2f36/i.test(
        tokensCss
      ),
      "Dark mode .pulex-tui-modal-dialog must use opaque #2d2f36 fallback"
    );
    assert.ok(
      /\.bp4-dark\s+\.pulex-tui-modal-header[\s\S]*?--md-sys-color-surface-container,\s*#25262c/i.test(
        tokensCss
      ),
      "Dark mode .pulex-tui-modal-header must use opaque #25262c fallback"
    );
    assert.ok(
      /\.bp4-dark\s+\.pulex-tui-modal-body[\s\S]*?--md-sys-color-surface-container-high,\s*#2d2f36/i.test(
        tokensCss
      ),
      "Dark mode .pulex-tui-modal-body must use opaque #2d2f36 fallback"
    );
    assert.ok(
      /\.bp4-dark\s+\.pulex-tui-modal-footer[\s\S]*?--md-sys-color-surface-container,\s*#25262c/i.test(
        tokensCss
      ),
      "Dark mode .pulex-tui-modal-footer must use opaque #25262c fallback"
    );
    assert.ok(
      /\.bp4-dark\s+\.pulex-confirm-danger-input[\s\S]*?--md-sys-color-surface-container-low,\s*#1b1c21/i.test(
        tokensCss
      ),
      "Dark mode .pulex-confirm-danger-input must have explicit opaque background"
    );
  });

  test("4. Specialized dialog widths and AboutDialog header dark theme are preserved", () => {
    const keymapOverride = findCssRuleBodies(tokensCss, ".pulex-tui-modal-dialog.pulex-keymap-dialog");
    assert.ok(keymapOverride.length > 0 && /width:\s*820px/i.test(keymapOverride[0]), "KeymapOverlay dialog must keep 820px width override");

    const paletteOverride = findCssRuleBodies(tokensCss, ".pulex-tui-modal-dialog.pulex-command-palette-dialog");
    assert.ok(paletteOverride.length > 0 && /width:\s*640px/i.test(paletteOverride[0]), "CommandPalette dialog must keep 640px width override");

    const aboutOverride = findCssRuleBodies(activityCss, ".pulex-tui-modal-dialog.pulex-about-dialog");
    assert.ok(aboutOverride.length > 0 && /width:\s*440px/i.test(aboutOverride[0]), "AboutDialog must preserve 440px width override");

    assert.ok(
      /\.bp4-dark\s+\.pulex-about-dialog\s+\.pulex-tui-modal-header/i.test(activityCss),
      "activityBar.less must style .pulex-tui-modal-header inside dark .pulex-about-dialog"
    );
  });

  test("5. CommandPalette and TuiContextMenuShell sub-elements are styled in Light and Dark modes", () => {
    for (const sel of [
      ".pulex-command-palette-overlay",
      ".pulex-palette-search-wrap",
      ".pulex-palette-input",
      ".pulex-palette-listbox",
      ".pulex-palette-empty",
      ".pulex-palette-group-title",
      ".pulex-palette-option-main",
      ".pulex-palette-option-label",
      ".pulex-palette-option-detail",
      ".pulex-palette-option-shortcut",
      ".pulex-context-menu",
      ".pulex-context-menu-header",
      ".pulex-context-menu-item",
      ".pulex-context-menu-icon",
      ".pulex-context-menu-label",
      ".pulex-context-menu-reason",
    ]) {
      assert.ok(
        findCssRuleBodies(tokensCss, sel).length > 0,
        `${sel} must be present in compiled tuiTokens CSS`
      );
    }

    assertNotTransparentBg(findCssRuleBodies(tokensCss, ".pulex-palette-search-wrap")[0], ".pulex-palette-search-wrap");
    assertNotTransparentBg(findCssRuleBodies(tokensCss, ".pulex-palette-input")[0], ".pulex-palette-input");
    assertNotTransparentBg(findCssRuleBodies(tokensCss, ".pulex-palette-listbox")[0], ".pulex-palette-listbox");
    const primaryContextMenu = findCssRuleBodies(tokensCss, ".pulex-context-menu").find((b) =>
      /position:\s*fixed/i.test(b)
    );
    assert.ok(primaryContextMenu, "Primary .pulex-context-menu rule must exist");
    assertNotTransparentBg(primaryContextMenu, ".pulex-context-menu");

    assert.ok(/\.bp4-dark\s+\.pulex-palette-listbox/i.test(tokensCss));
    assert.ok(/\.bp4-dark\s+\.pulex-context-menu-item/i.test(tokensCss));
  });

  test("6. Forced-colors, comfortable density, WCAG focus safety, and English-only hygiene", () => {
    assert.ok(
      /@media\s*\(\s*forced-colors:\s*active\s*\)[\s\S]*?\.pulex-tui-modal-dialog[\s\S]*?Canvas/i.test(
        tokensCss
      ),
      "forced-colors mode must enforce Canvas/CanvasText on modal and popup containers"
    );
    assert.ok(
      /@media\s*\(\s*forced-colors:\s*active\s*\)[\s\S]*?\.pulex-tui-modal-close:focus-visible/i.test(
        tokensCss
      ),
      "forced-colors mode must cover .pulex-tui-modal-close:focus-visible"
    );
    assert.ok(
      /html\.pulex-density-comfortable[\s\S]*?\.pulex-tui-modal-close/i.test(tokensCss),
      "html.pulex-density-comfortable must size .pulex-tui-modal-close to 44x44px"
    );
    assert.strictEqual(
      /\b\d+(?:\.\d+)?pt\b/i.test(combinedCss),
      false,
      "Modal and popup styles must not contain pt units"
    );

    const selfSrc = fs.readFileSync(__filename, "utf8");
    const nonAsciiViet = /[\u00C0-\u024F\u1E00-\u1EFF]/;
    assert.strictEqual(
      nonAsciiViet.test(selfSrc),
      false,
      "Test file must follow English-only public text policy"
    );
  });

  test("7. Production dist CSS bundle (when built) includes modal backdrop and opaque dialog rules", () => {
    const assetsDir = path.resolve(WORKSPACE_ROOT, "dist/assets");
    if (!fs.existsSync(assetsDir)) {
      console.log("    (Skipped dist bundle check: dist/assets not present yet)");
      return;
    }
    const cssFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".css"));
    assert.ok(cssFiles.length > 0, "dist/assets must contain at least one .css file");
    const bundleCss = cssFiles
      .map((f) => fs.readFileSync(path.join(assetsDir, f), "utf8"))
      .join("\n");

    for (const cls of [
      ".pulex-tui-modal-backdrop",
      ".pulex-tui-modal-dialog",
      ".pulex-tui-modal-header",
      ".pulex-tui-modal-body",
      ".pulex-tui-modal-footer",
      ".pulex-palette-search-wrap",
      ".pulex-context-menu-item",
    ]) {
      assert.ok(
        bundleCss.includes(cls),
        `Built dist CSS bundle must include ${cls}`
      );
    }
  });

  test("8. CommandPalette typography cascade fix, disabled styling, new chrome classes, and source contracts", () => {
    const groupBodies = findCssRuleBodies(tokensCss, ".pulex-palette-group");
    assert.ok(groupBodies.length > 0, ".pulex-palette-group must exist in compiled CSS");
    for (const body of groupBodies) {
      assert.strictEqual(
        /text-transform\s*:\s*uppercase/i.test(body),
        false,
        ".pulex-palette-group must NOT declare text-transform: uppercase (prevents ALL-CAPS inheritance by options)"
      );
    }

    const groupTitleBodies = findCssRuleBodies(tokensCss, ".pulex-palette-group-title");
    assert.ok(
      groupTitleBodies.some((b) => /text-transform\s*:\s*uppercase/i.test(b)),
      ".pulex-palette-group-title must retain uppercase section-heading styling"
    );

    const optionBodies = findCssRuleBodies(tokensCss, ".pulex-palette-option");
    assert.ok(optionBodies.length > 0, ".pulex-palette-option must exist");
    const primaryOptionBody = optionBodies.find((b) => /cursor\s*:\s*pointer/i.test(b)) || optionBodies[0];
    assert.ok(
      /text-transform\s*:\s*none/i.test(primaryOptionBody),
      ".pulex-palette-option must explicitly set text-transform: none"
    );
    assert.ok(
      /overflow\s*:\s*hidden/i.test(primaryOptionBody),
      ".pulex-palette-option must declare overflow: hidden"
    );

    assert.ok(
      /\.pulex-palette-option\.(?:is-disabled|\[aria-disabled="true"\])[\s\S]*?cursor\s*:\s*not-allowed/i.test(
        tokensCss
      ) ||
        /\.pulex-palette-option\[aria-disabled="true"\][^}]*cursor\s*:\s*not-allowed/i.test(tokensCss),
      ".pulex-palette-option disabled selector must style cursor: not-allowed"
    );

    for (const sel of [
      ".pulex-palette-footer",
      ".pulex-palette-badge",
      ".pulex-palette-option-icon",
      ".pulex-palette-clear-btn",
      ".pulex-palette-match",
    ]) {
      assert.ok(
        findCssRuleBodies(tokensCss, sel).length > 0,
        `${sel} must compile cleanly into CSS`
      );
    }

    const paletteSrc = readRel("src/components/CommandPalette.tsx");
    for (const attr of [
      'role="combobox"',
      "aria-expanded={true}",
      'aria-autocomplete="list"',
      "aria-activedescendant",
      'role="listbox"',
      'role="group"',
      'role="option"',
      'role="status"',
      "scrollIntoView",
      "deferredPresetsGroup",
    ]) {
      assert.ok(
        paletteSrc.includes(attr),
        `CommandPalette.tsx must preserve/implement ${attr}`
      );
    }
  });

  console.log(`\nSummary: ${passCount} passed, ${failCount} failed.`);
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
