const assert = require("assert");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const repoRoot = path.resolve(__dirname, "..");
const coordScript = path.join(repoRoot, "tools", "packager_coord.ps1");
const packageScript = path.join(repoRoot, "tools", "package_pulex.ps1");
const agentsPath = path.join(repoRoot, "AGENTS.md");

function runPsFile(scriptPath, args) {
  return spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
    { cwd: repoRoot, encoding: "utf8", windowsHide: true }
  );
}

function runPsInline(command) {
  return spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command],
    { cwd: repoRoot, encoding: "utf8", windowsHide: true }
  );
}

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pulex-coord-test-"));
  const lockFile = path.join(tmpDir, "packager.lock.json");
  const runningLockFile = `${lockFile}.running`;
  let lockHolderProc = null;

  try {
    console.log("1. Validating PowerShell AST syntax for packager_coord.ps1 and package_pulex.ps1...");
    for (const file of [coordScript, packageScript]) {
      const escaped = file.replace(/'/g, "''");
      const res = runPsInline(
        `$errors = $null; $tokens = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escaped}', [ref]$tokens, [ref]$errors); if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.ToString() }; exit 1 }; Write-Output 'AST_OK'`
      );
      assert.strictEqual(res.status, 0, `AST parse failed for ${file}: ${res.stderr}\n${res.stdout}`);
      assert.ok(res.stdout.includes("AST_OK"), `Expected AST_OK for ${file}`);
    }

    console.log("2. Testing unclaimed state check...");
    let res = runPsFile(coordScript, ["-Action", "check", "-Owner", "agent-A", "-LockFile", lockFile]);
    assert.strictEqual(res.status, 0, `Expected exit 0 on unclaimed check, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(res.stdout.includes("PACKAGING_ALLOWED"), `Unexpected stdout: ${res.stdout}`);

    console.log("3. Testing Agent A claim...");
    res = runPsFile(coordScript, [
      "-Action", "claim",
      "-Owner", "agent-A",
      "-Status", "waiting_for_workers",
      "-Notes", "Coordinator A waiting",
      "-LockFile", lockFile,
    ]);
    assert.strictEqual(res.status, 0, `Expected exit 0 on claim, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(res.stdout.includes("PACKAGER_CLAIMED_BY=agent-A"), `Unexpected stdout: ${res.stdout}`);
    let rec = readJson(lockFile);
    assert.strictEqual(rec.ownerConversationId, "agent-A");
    assert.strictEqual(rec.status, "waiting_for_workers");

    console.log("4. Testing Worker B defer on check...");
    res = runPsFile(coordScript, ["-Action", "check", "-Owner", "agent-B", "-LockFile", lockFile]);
    assert.strictEqual(res.status, 2, `Expected exit 2 on worker check, got ${res.status}: ${res.stdout}`);
    assert.ok(res.stdout.includes("DEFER_PACKAGING_TO=agent-A"), `Unexpected stdout: ${res.stdout}`);

    console.log("5. Testing Worker B blocked from claiming without -Force...");
    res = runPsFile(coordScript, ["-Action", "claim", "-Owner", "agent-B", "-LockFile", lockFile]);
    assert.strictEqual(res.status, 2, `Expected exit 2 on conflicting claim, got ${res.status}: ${res.stdout}`);
    assert.ok(res.stdout.includes("PACKAGER_LOCKED_BY=agent-A"), `Unexpected stdout: ${res.stdout}`);

    console.log("6. Testing package_pulex.ps1 Step 0 guard blocks Worker B...");
    res = runPsFile(packageScript, [
      "-OwnerId", "agent-B",
      "-LockFile", lockFile,
      "-SkipFrontendBuild",
      "-SkipBackendBuild",
    ]);
    assert.strictEqual(res.status, 2, `Expected exit 2 from package_pulex.ps1 guard, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(res.stdout.includes("SINGLE-PACKAGER GUARD"), `Unexpected stdout: ${res.stdout}`);

    console.log("7. Testing Agent A heartbeat and complete...");
    res = runPsFile(coordScript, [
      "-Action", "heartbeat",
      "-Owner", "agent-A",
      "-Status", "packaging",
      "-LockFile", lockFile,
    ]);
    assert.strictEqual(res.status, 0, `Expected exit 0 on heartbeat, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(res.stdout.includes("PACKAGER_HEARTBEAT_OK"), `Unexpected stdout: ${res.stdout}`);

    res = runPsFile(coordScript, [
      "-Action", "complete",
      "-Owner", "agent-A",
      "-Notes", "Done",
      "-LockFile", lockFile,
    ]);
    assert.strictEqual(res.status, 0, `Expected exit 0 on complete, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(res.stdout.includes("PACKAGER_COMPLETED"), `Unexpected stdout: ${res.stdout}`);
    rec = readJson(lockFile);
    assert.strictEqual(rec.status, "completed");
    assert.ok(rec.completedAt, "Expected completedAt timestamp");

    console.log("8. Testing Agent C check and claim after completion...");
    res = runPsFile(coordScript, ["-Action", "check", "-Owner", "agent-C", "-LockFile", lockFile]);
    assert.strictEqual(res.status, 0, `Expected exit 0 after completion, got ${res.status}: ${res.stdout}`);
    res = runPsFile(coordScript, [
      "-Action", "claim",
      "-Owner", "agent-C",
      "-Status", "waiting_for_workers",
      "-TtlMinutes", "-1",
      "-LockFile", lockFile,
    ]);
    assert.strictEqual(res.status, 0, `Expected exit 0 for Agent C claim, got ${res.status}: ${res.stdout} ${res.stderr}`);
    rec = readJson(lockFile);
    assert.strictEqual(rec.ownerConversationId, "agent-C");

    console.log("9. Testing expired TTL allows Agent D takeover without -Force...");
    res = runPsFile(coordScript, [
      "-Action", "claim",
      "-Owner", "agent-D",
      "-Status", "waiting_for_workers",
      "-LockFile", lockFile,
    ]);
    assert.strictEqual(res.status, 0, `Expected exit 0 on expired lock takeover, got ${res.status}: ${res.stdout} ${res.stderr}`);
    rec = readJson(lockFile);
    assert.strictEqual(rec.ownerConversationId, "agent-D");

    console.log("10. Testing OS-level exclusive .running lock blocks concurrent package_pulex.ps1...");
    const escapedRunning = runningLockFile.replace(/'/g, "''");
    lockHolderProc = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-Command",
        `$fs = [System.IO.File]::Open('${escapedRunning}', [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None); Write-Output 'LOCK_HELD'; Start-Sleep -Seconds 30`,
      ],
      { cwd: repoRoot, windowsHide: true }
    );

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for helper running lock")), 8000);
      lockHolderProc.stdout.on("data", (chunk) => {
        if (chunk.toString("utf8").includes("LOCK_HELD")) {
          clearTimeout(timer);
          resolve();
        }
      });
      lockHolderProc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    res = runPsFile(packageScript, [
      "-OwnerId", "agent-D",
      "-LockFile", lockFile,
      "-SkipFrontendBuild",
      "-SkipBackendBuild",
    ]);
    assert.strictEqual(res.status, 2, `Expected exit 2 when .running lock is held, got ${res.status}: ${res.stdout} ${res.stderr}`);
    assert.ok(
      res.stdout.includes("Another package_pulex.ps1 process is actively running"),
      `Unexpected stdout: ${res.stdout}`
    );

    if (lockHolderProc && !lockHolderProc.killed) {
      lockHolderProc.kill();
      lockHolderProc = null;
    }

    console.log("11. Verifying AGENTS.md policy references...");
    const agentsMd = fs.readFileSync(agentsPath, "utf8");
    assert.ok(agentsMd.includes("Single-Packager Coordination Policy"), "Missing Single-Packager Coordination Policy heading in AGENTS.md");
    assert.ok(agentsMd.includes("tools/packager_coord.ps1"), "Missing tools/packager_coord.ps1 reference in AGENTS.md");
    assert.ok(agentsMd.includes(".cache/packager.lock.json"), "Missing .cache/packager.lock.json reference in AGENTS.md");

    console.log("ALL_SINGLE_PACKAGER_COORD_TESTS_PASSED (11/11)");
  } finally {
    if (lockHolderProc && !lockHolderProc.killed) {
      try {
        lockHolderProc.kill();
      } catch {}
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

runTests().catch((err) => {
  console.error("TEST FAILURE:", err);
  process.exit(1);
});
