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

Done in 0.4.1–0.4.2: "Clear filters" with active filters outlined; batch
"Set author / license" apply on Enter or leaving the field; the multi-select
and double-click hints; a keyboard shortcut list (? key); Design Doc editor
fixes; "Show in folder" on save notices. Still open:

- Notices could carry an Undo action for single-asset edits too (batch edits
  have one).

## 4. Polish

Done: resizable details pane (drag its left edge, or arrow keys on it; double-click resets; remembered per PC); Grid/List two-option switch; status shown as a word, not colour alone;
"Origin" for assets and "How added" for tools; the visual review of every
screen in both themes (December 2026 UX pass after 0.7.1), which fixed:

- the asset toolbar wrapping to three rows with the detail pane open;
- List view Status/Origin wrapping (short labels, full text on hover);
- Activity layout (who over a short time, change text gets the width);
- raw Markdown on Credits (now formatted, with a Markdown switch);
- Installed engines columns not lining up between groups;
- the batch "Assign to" placeholder being cut off;
- a near-black "No status" bar in the light theme;
- "Your name" not saying that empty means the Windows name.

Still open:

- ~~List view with several custom fields scrolls sideways.~~ Done in 0.11.5:
  the Name column stays put.

## 5. Shared storage and backups: follow-ups

- Test against a real Samba/network share and a real Dropbox folder. Tests
  so far simulate "offline" by renaming the folder.
- Dropbox sync takes a few seconds. Two PCs editing the same project within
  that window can leave Dropbox "conflicted copy" files. Detect and surface
  them, or document that a network share is better for working at the same
  time.
- ~~Conflict copies are only announced in a notice.~~ Done in 0.11.5:
  Project settings > Conflict copies lists them with Compare, Restore (keeps
  the current version as a new copy) and Delete; the notice has "Review".
- ~~The design doc doesn't refresh when another PC saves it.~~ Done in 0.4.0.
  While the Design Doc tab is open, the app checks every 15 s and when its
  window regains focus. With no unsaved edits it reloads; otherwise a banner
  offers "Load newer version" or "Keep editing".
- ~~Edit the design doc on a PC without opening the whole app.~~ Done in 0.9.0:
  "Edit with VG Builder" in Explorer's right-click menu (project folders,
  gdd.json, .md notes) opens a one-doc window. Saves now notice a newer
  version in every project, not only shared ones, and "This file has been
  updated" offers Use newer version / Keep my version in both windows.
  Follow-ups: ~~an App settings switch to turn the Explorer entries off~~
  (done in 0.11.5, and updates keep the choice); a
  modern Windows 11 top-level menu entry needs a signed package, so it stays
  under "Show more options".
- An unreachable network share can take up to 5 s to time out per check.

## 6. New features

- ~~**Release check**~~ done. A panel at the top of Credits & Licenses lists
  what blocks a release (unlicensed third-party assets, attribution without
  an author, missing files, placeholders, tools without a license) and what
  is worth checking (WIP or in review, deprecated, no source link). Each row
  links to exactly those assets. "Copy report" copies a Markdown checklist.
- ~~**Story Builder**~~ done in 0.10.0: a Story tab with a story bible
  (characters, locations, factions, items, lore), an outline of acts,
  chapters and scenes, a world timeline with a player-order view, and
  branching dialogue and quest graphs with Play and JSON export.
  Follow-ups: zoom and "fit" for big graphs; select and move several boxes;
  variables list for conditions and effects; export to engine formats
  (Ink, Yarn Spinner, Dialogic); voice-line asset per dialogue line;
  portraits in the bible list.
- ~~**Script writer**~~ done in 0.12.0: a Script part in the Story tab, with a
  screenplay page per scene (src/renderer/script.js), story bible links and
  Fountain export. Follow-ups: PDF export; a voice recording sheet (CSV) and
  line counts per character; estimated runtime; reading and drafting scripts through the Claude
  integration; importing a Fountain file.
- ~~**Linked dialogue**~~ done in 0.13.0: Build dialogue on a scene's script
  page makes a dialogue that follows the script (syncGraph in
  src/renderer/script.js). The script owns the words, the graph the
  branching. Follow-up: parentheticals as delivery notes on the boxes.
- ~~**Outline and script on one page**~~ done in 0.14.0: a scene has Notes and Script
  tabs, and one list of its dialogues and quests (scene.graphs in
  story.json; scene.graph, the first of them, is still written for older
  versions). Follow-ups: live story lists in the design doc instead of
  pasted copies; import missions and characters from the design doc.
- ~~**Achievements**~~ done in 0.10.1: an Achievements tab with platform
  fields (API name, icons, points, trophy grade, hidden), progress and
  unlock rules, missable notes, story links, status, checks, and CSV/JSON
  export. Follow-ups: export in the exact formats Steamworks, Xbox Partner
  Center and PlayStation trophy tools accept; icon size checks per platform;
  localized titles and descriptions.
- ~~**Design doc assignments**~~ done in 0.11.0: assignee, status and due date per
  section, in My work and in the "Edit with VG Builder" window.
- ~~**Claude integration**~~ done in 0.11.0: an MCP server (src/mcp.js) with 13 tools,
  run by the app's own exe as Node. While the app is open the tools run
  inside it over a private pipe (src/mcp-bridge.js). Follow-ups: writing
  dialogue graphs; editing tools and external assets; a one-click setup.
- ~~**Godot builds and save check**~~ done in 0.15.0: Build Watch in Godot
  projects inspects exported builds, compares them, and checks saves against
  them (src/godotbuild.js, src/savecheck.js). Follow-ups: builds inside zips;
  saves stored as Godot resources; the source suggestions for sounds on the
  Assets page too; the same through the Claude integration.
- **Overstocks support** (a friend's co-op store tidy-up game, made in Godot;
  they're happy for it to be named). The save check shows its progress since
  0.15.1. Next: read the store layout in the build (`homes` in
  `*_layout.tres`, `counts` in `*_manifest.tres`) to list what each unfinished
  bay still needs and which items are on the wrong shelf; name the game in the
  panel.
- **For games with lots of items** (from looking at a tidy-up game with hundreds of
  stock items): an item catalogue with colour variants grouped, imported from
  a spreadsheet or the Godot source; item checks (no home, no mesh,
  duplicates, colours that are hard to tell apart); a table comparing
  difficulty presets; a playtest log fed by the save check; a checklist of
  actions with no sound yet.
- Ideas not started:
  - Duplicate detection (identical files in several folders).
  - Per-asset change history from the Activity log.
  - Design doc export to PDF.
  - Undo for single-asset edits.

## 7. Ideas from comparing with Anchorpoint (December 2026)

Anchorpoint is a Git and file-pipeline tool. VG Builder stays a read-only
record-keeping and compliance tool, so it doesn't take on Git operations,
file locking, binary sync, drive mapping or batch rename. Ideas that fit,
in suggested order:

1. ~~**Custom fields**~~ done. Defined in Project settings, with the types
   Text, Choice, Date, Number and Yes/No. Fields appear in the asset details,
   the batch panel (with per-field undo), List view columns, search and the
   assets CSV.

   Follow-ups:
   - Filter by a field's value (for now, search finds values).
   - Sort by a field.
   - Show chosen fields on grid tiles.
2. **Tasks linked to assets,** such as "Needs rigging" on `hero.blend`. The
   design doc's scope checklists could link to the assets they cover.
3. **Import metadata from CSV:** bulk-set origin, license, source link and
   custom fields from a marketplace or purchase spreadsheet, matched by file
   name or path.
4. **Read-only Git status:** show which assets are changed, untracked or
   LFS-locked, and who last changed them. A viewer only, not a Git client.
5. **Real thumbnails for `.blend` files:** render them with the Blender
   install that VG Builder already detects.
6. **Release package zip:** credits, license texts and the release-check
   report in one archive for a publisher or storefront.


## 8. Team tools (serverless)

Build on the shared folder; no accounts or server. Team data should also work
when `.vgbuilder` is committed to Git. Rule: **each person writes only their
own files** (append-only, for example `events/<person>-<month>.jsonl`) for
comments, claims and presence. Then the share never has write conflicts and
Git merges cleanly. Asset metadata keeps the re-read-before-write approach.

1. ~~**Know who did what**~~ done.
   - "Your name" in App settings, defaulting to the Windows user name.
   - Activity entries record `by`, the asset refs they concern, and
     field-level changes for single-asset edits. Edits to the same asset by
     the same person within 2 minutes merge. The log keeps 2,000 entries.
   - Each asset's details end with a History section. Entries from before
     names were kept show "—".
2. ~~**Coordinate work.**~~ done, except tasks.
   - Built-in "Assigned to" asset field (history, batch with undo, tile
     badge, List column, CSV), an "Assigned to" filter, and a "My work" tab
     (open assignments sorted by a "Due" date field, your claims, the team's
     claims). A custom "Assigned to"/"Assignee"/"Owner" field can be moved
     into the built-in one.
   - "I'm working on this" claims, 1 hour to 1 week, in
     `.vgbuilder/claims/<PC>-<user>.json` (one writer per file; copied to the
     share). A one-time warning before editing someone else's claimed asset.
     The renderer refreshes claims every 30 seconds.
   - Still to do: tasks linked to assets (section 7), then make them
     assignable. Optional: show the claim's time left on tiles; a toolbar
     that stays on two rows with the detail pane open.
3. **Talk about assets.**
   - Comment threads on assets and design doc sections, with @mentions.
   - Review workflow: request review from a person, then Approve or Request
     changes, with the reviewer and date recorded.
   - Later: drawing notes on images.
4. **Stay aware.**
   - Presence ("Alex is in Lanternfall") from small heartbeat files.
   - In-app notifications for mentions, assignments and review requests,
     picked up by the existing 30-second shared-folder check.
   - Optional Discord/Slack webhook ("hero.psd approved by Alex").

Not planned for now: live co-editing of the design doc (keep the conflict-copy
approach), or accounts and logins (they only make sense with a hosted
backend).
