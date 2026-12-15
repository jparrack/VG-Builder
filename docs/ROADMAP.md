# VG Builder roadmap

Open work from the UX review (December 2026) and from building v0.3.x.
Already done and released in 0.3.0 / 0.3.1: theme and interface size,
shared-folder storage, backups, the visual redesign, and the review's quick
wins (dialogs keep input, detected tools reviewed on add, issue count matches,
Ctrl+A selects all matches, inline form errors).

## 1. Check for updates (auto-update): built in 0.4.0

Built in `src/updater.js` against public releases of `jparrack/VG-Builder`
(decision: make the main repo public). Still to do: make the repo public,
publish the first release, and test a real download end to end. The
install-over-a-running-copy handoff has been tested locally. The original
plan follows.

Tell users when a newer version is on GitHub, and make updating one click.

- On startup (and at most once a day), compare `app.getVersion()` with the
  latest GitHub release. Show a quiet notice in the sidebar footer: "Version
  X is available", with "Update" and "What's new" (opens the release page).
- Add "Check for updates" and an on/off setting for automatic checks to
  App settings.
- "Update" downloads `VG-Builder-<version>-win-<arch>.zip` from the release,
  extracts it to a temp folder, runs `"VG Builder.exe" --install --silent`
  from there, then quits so the installed copy relaunches.
- Keep the Smart App Control approach: never modify or re-sign the exe, and
  don't use electron-updater (it relies on NSIS and a signed installer).
- Verify the download, for example against a SHA-256 published in the
  release notes or a `.sha256` asset.
- **Decision needed:** the repo is private, so an installed app can't read
  its releases without a login. Options:
  - Make the repo public.
  - Publish releases to a separate public repo.
  - Host a small `latest.json` (version, zip URL, sha256) somewhere public.

  Don't embed a GitHub token in the app.
- Match the asset to the PC's architecture (x64 or arm64).

## 2. High priority (from the UX review)

- ~~**Undo:**~~ done. Every batch edit shows a notice with what it changed
  ("Set status to Approved on 412 assets") and an Undo button. Ctrl+Z undoes
  batch edits newest first, keeping the last 20 for the open project. Only the
  fields that edit changed are put back, and each undo is recorded in
  Activity. The history is kept in memory, so it doesn't survive restarting
  the app. Single-asset edits have no undo yet.
- ~~**Keyboard navigation:**~~ done. One asset is in the Tab order. Arrow
  keys move and select (in the grid, Up/Down move a whole row), Home/End
  jump, Shift+arrows select a range, and Ctrl+arrows move without selecting.
  Space selects, Ctrl+Space adds or removes one, and Enter opens the file.
  Moving past the last loaded item loads more. In the tools table, Up/Down
  move and Enter edits.
- ~~**Media preview restarts on edit:**~~ done. When the detail pane is
  redrawn for the same asset, it keeps the existing preview element, so
  audio and video keep playing and images don't flicker.

## 3. Medium priority

- **Filters:** add a "Clear filters" button and show which filters are
  active, for example by highlighting changed dropdowns and showing a count.
  Arriving from an Overview link with a filter set currently looks like
  assets have vanished.
- **Batch "Set author" / "Set license":** these apply only on Enter, and
  typing then clicking away silently drops the value. Apply on change, or add
  an Apply button.
- **Discoverability:**
  - Show the multi-select hint before anything is selected.
  - Tell users that double-click opens the file.
  - Add a keyboard shortcut list (Ctrl+F, F5, Ctrl+A, Esc), for example a
    "?" button or a section in App settings.
- ~~**Design doc editor:**~~ done in 0.4.0. Tab moves focus normally and
  Ctrl+] / Ctrl+[ indent. Each section keeps its own undo/redo history
  across section switches. The preview no longer repeats the title.
- **Notices:**
  - "Saved C:\…\file.md" disappears after 2.5 s with no way to open it. Add
    "Show in folder" to save notices and keep them longer.
  - Notices could also carry an Undo action (see Undo above).

## 4. Polish

- Grid/List button is labelled with the other view. Make it a two-option
  switch like Write/Preview.
- Status in the grid is a coloured dot only, with the name on hover. Add a
  shape or text so it doesn't rely on colour alone.
- "Source" means three things: an asset's origin, a tool's
  "Auto-detected/Added manually", and "Source URL". Rename one or two, for
  example "Origin" for assets.
- Make the detail pane (348 px) resizable.
- Visually review the screens not yet checked since the redesign: Tools,
  Credits & Licenses, Activity, Project settings, Installed engines & tools,
  the welcome screen, and the manual-tool and external-asset dialogs. Check
  both themes.

## 5. Shared storage and backups: follow-ups

- Test against a real Samba/network share and a real Dropbox folder. Tests
  so far simulate "offline" by renaming the folder.
- Dropbox sync takes a few seconds. Two PCs editing the same project within
  that window can leave Dropbox "conflicted copy" files. Detect and surface
  them, or document that a network share is better for working at the same
  time.
- Conflict copies (`*.conflict-<PC>-<time>.json`) are only announced in a
  notice. Add a way to list them and compare or restore one.
- ~~The design doc doesn't refresh when another PC saves it.~~ Done in 0.4.0.
  While the Design Doc tab is open, the app checks every 15 s and when its
  window regains focus. With no unsaved edits it reloads; otherwise a banner
  offers "Load newer version" or "Keep editing".
- An unreachable network share can take up to 5 s to time out per check.

## 6. New features

- ~~**Release check**~~ done. A panel at the top of Credits & Licenses lists
  what blocks a release (unlicensed third-party assets, attribution without
  an author, missing files, placeholders, tools without a license) and what
  is worth checking (WIP or in review, deprecated, no source link). Each row
  links to exactly those assets. "Copy report" copies a Markdown checklist.
- Ideas not started:
  - Duplicate detection (identical files in several folders).
  - Per-asset change history from the Activity log.
  - Design doc export to PDF.
