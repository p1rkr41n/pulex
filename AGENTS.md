# Workspace Guidelines & Instructions: Pulex (Tauri v2 Edition)

## Version Control: Jujutsu (`jj`) as Default VCS
- Jujutsu (`jj`) is the default local version control system for this project.
- `jj` executable location:
  - System Cargo Bin: `%USERPROFILE%\.cargo\bin\jj.exe`
  - Workspace Tool: `tools/jj/jj.exe`
- Workflow conventions:
  - Repositories are initialized with `jj git init --colocate` to maintain seamless dual compatibility with Git.
  - Track changes using `jj status`, `jj diff`, `jj log`, `jj describe`, and `jj commit`.
  - Always exclude large intermediate artifacts (`target/`, `node_modules/`, `dist/`, binaries) in `.gitignore`.

## Packaging & Binary De-duplication Policy
- **Zero-Duplicate Binary Storage**: Scripts (`tools/package_pulex.ps1`) must NEVER copy or duplicate the newly built binary across historical version names.
- **Pulex Releases**:
  - Releases must ONLY be output into `releases/`.
  - Canonical outputs:
    - Root: `pulex.exe` (single local development/test executable).
    - Releases: `releases/Pulex-<version>-x64-portable.exe` and `releases/Pulex-<version>-x64-portable.zip`.
- All duplicate historical binaries must remain pruned.

## Rust Build Speed & Release Tag Policy
- **Fast Local/Test Builds by Default**: To maximize build speed during development and testing, always build Rust with `lto = false` and `codegen-units = 16` (e.g., via `CARGO_PROFILE_RELEASE_LTO=false` and `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16`, or `--config profile.release.lto=false --config profile.release.codegen-units=16`) instead of slow Fat LTO (`lto = true`, `codegen-units = 1`).
- **Mandatory Post-Edit Fast Build**: After every code or UI edit, ALWAYS run a fast build (`tools/package_pulex.ps1 -FastBuild`) so `pulex.exe` is immediately ready for testing. Only skip the fast build when another build or packaging process is already running (e.g., an active `cargo`/`rustc`/`package_pulex.ps1` process or `.cache/packager.lock.json` held by another packager with exit code `2`). Whenever the fast build is skipped for that reason, you MUST explicitly inform the user that fast build has not been run yet.
- **Release Tag Build Reminder**: Always suggest running a full optimized release-tag build (`lto = true`, `codegen-units = 1`) after testing is complete and before cutting a final release tag.

## Versioning Standard
- **Semantic Versioning 2.0.0**: Pulex follows standard SemVer (`MAJOR.MINOR.PATCH`, e.g., `3.0.0`, `3.0.1`) compatible with Cargo and Tauri.

## Release & Commit Identity Standard
- **Indie Release Branding**: The standard indie release author and publisher is strictly `HelloKittyXamKinLung`.
- **Commit & Release Identity**:
  - Author Name: `HelloKittyXamKinLung`
  - Author Email: `p1rkr41n@users.noreply.github.com`
- **Zero Enterprise/Org Leaks**: Never use enterprise, corporate, or organizational credentials/identities in git commits, jujutsu commits, release metadata, or packaging scripts.
- **English-Only Public Language Policy**: In all public-facing contexts (git commit messages, git tags, GitHub release titles, release notes, release assets, PRs, public issue templates, documentation, winget manifests, etc.), strictly use professional, concise English. Zero non-English text in public artifacts or releases.

## Multi-Thread & Sub-Agent Conflict Prevention
- **Mandatory Pre-Run Sync with Active Threads**: Before modifying files, running mutating commands, or starting a build/test run, every agent thread MUST first check and coordinate with active sub-threads, sibling conversations, and background tasks to prevent edit and VCS conflicts:
  - **Subagents & Swarm**: Check active subagents and background tasks (`manage_subagents` `list`, `manage_task` `list`, and `swarm` `status` if a swarm is active) and message relevant active sub-threads via `send_message` to confirm file ownership and current progress.
  - **Sibling / Child Conversations**: Inspect active project conversations via Antigravity `ConversationService` (`ListConversations` / `GetConversation`) when operating alongside parallel threads, and avoid touching files owned by another running thread.
  - **VCS State Check**: Run `jj status` (and `jj workspace list` when multiple workspaces exist) before editing to detect uncommitted or concurrent changes from other threads.
- **Conflict Avoidance & Isolation**: Never overwrite or revert uncommitted changes created by another active thread. If a scope overlap is detected, coordinate with the active sub-thread/parent thread or isolate work in a separate workspace (`share` / `branch`) before proceeding.

## Single-Packager Coordination Policy (Multi-Thread / Multi-Machine)
- **One Designated Packager Only**: During parallel multi-thread, multi-agent, or multi-machine work, exactly ONE designated packaging agent owns running `tools/package_pulex.ps1`, running full release builds, and updating `pulex.exe`, `releases/Pulex-<version>-x64-portable.exe`, `releases/Pulex-<version>-x64-portable.zip`, `releases/SHA256SUMS.txt`, and `releases/HelloKittyXamKinLung.Pulex.yaml`.
- **Worker Agents Must Defer Packaging**: Feature, bugfix, and design worker threads MUST check `.cache/packager.lock.json` via `powershell -ExecutionPolicy Bypass -File tools/packager_coord.ps1 -Action check` (and verify no `cargo`/`rustc` build processes are running) before attempting any build or packaging. If no other build or packager is active, run `tools/package_pulex.ps1 -FastBuild`. Only if another active build/packager holds the lock (exit code `2`) or another build process is already running MUST workers skip `tools/package_pulex.ps1`, full `cargo build --release`, and copying `pulex.exe`; in that case, limit verification to lightweight scope checks (`tsc --noEmit`, targeted JS tests, `cargo check` / `cargo test --lib`), explicitly inform the user that fast build has not been run yet, and report `READY_FOR_PACKAGING` with modified files.
- **Coordinator Lifecycle**: The single designated packager claims the lock (`tools/packager_coord.ps1 -Action claim -Status waiting_for_workers`), waits until all active worker threads finish editing and no active `cargo`/`rustc` build processes remain, runs full verification plus `tools/package_pulex.ps1` once (with `-FastBuild` for local/test packaging or full LTO for release tags), and lets `package_pulex.ps1` mark the lock `completed`.
- **Enforced Script Guard**: `tools/package_pulex.ps1` enforces `.cache/packager.lock.json` and an OS-level exclusive lock (`.cache/packager.lock.json.running`), exiting immediately with code `2` if a non-owner agent or concurrent process attempts to package.

# Agent Rules <!-- tessl-managed -->

@.tessl/RULES.md follow the [instructions](.tessl/RULES.md)
