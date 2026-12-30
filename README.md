<img src="docs/logo/app-icon.svg" width="96" alt="">

# VG Builder

A Windows desktop app that tracks the **assets** and the **tools** used in your video game projects.

## Features

- **Projects**: point the app at a game project folder. Files are indexed in place and never moved, modified or uploaded.
- **Moved project folders**: if you move or rename a project's folder, or its drive letter changes (E: to G:), the project shows **Project folder not found**. VG Builder looks for it (the same path on another drive, a folder of the same name near the old one or at the top of a drive, and in Documents and Desktop) and offers **Use this folder**. Otherwise, **Choose new location…** relinks it. The project keeps its notes, tags and history. Adding the moved folder again through **+** also relinks it rather than making a copy. **Project settings > Change folder…** does the same on purpose.
- **Design Doc page**: write the game design document (GDD) section by section.
  - Start from a full GDD template, a one-page template or a blank document.
  - Sections can be added, renamed, reordered and deleted.
  - Write in plain text or Markdown and switch to a rendered preview.
  - The "Insert" menu adds the project's tools list, third-party assets, checklists or tables.
  - Keyboard: Ctrl+] / Ctrl+[ indent and outdent lines, and Ctrl+Z / Ctrl+Y undo and redo per section. Tab moves to the next control.
  - **Import from Obsidian** (Import… on the Design Doc page, or the card when there's no doc yet): one note is split into sections at its headings; several notes, or a vault folder, become one section per note, in the order of the index/MOC note's links. `[[links]]` become plain text, callouts become quotes, `==highlights==` bold; `%%comments%%` and note properties are left out; images and embedded notes become placeholders. Add after the existing sections or replace the doc; the notice has Undo. Obsidian files are only read.
  - Saves automatically to `.vgbuilder/gdd.json`.
  - **Always-up-to-date Markdown copy** (Project settings > Design doc): pick a file, such as `docs/GDD.md` or a note in your Obsidian vault, and VG Builder rewrites it after every save. A file inside the project is remembered with the project, so teammates keep it updated too; one outside is remembered on this PC only. It works one way. If the file is edited elsewhere, updates pause, with Overwrite or Stop copying, so edits are never lost. Copy it, or export it as a `.md` file.
  - If the doc is saved somewhere else while it's open (another PC, or an "Edit with VG Builder" window), it picks up the newer version. If you have unsaved edits, it says **This file has been updated** and you choose: **Use newer version**, or **Keep my version** to save yours over it. Closing or switching tabs before choosing keeps the newer version and saves yours as a `gdd.conflict-<PC>-<time>.json` copy.
  - **Assign sections:** give each section a person, a status (Draft, In review, Done) and a due date. The section list shows them, and your own sections are in **My work**, with overdue ones flagged. The "Edit with VG Builder" window has the same controls for design docs (a Markdown note has nowhere to store them).
  - **Edit with VG Builder** from Explorer: right-click a project folder (or the empty space inside one) or a `gdd.json` and choose **Edit design doc with VG Builder**, or right-click a Markdown note (`.md`) and choose **Edit with VG Builder**. On Windows 11 these are under **Show more options** (or Shift+right-click). To remove them, turn off **App settings > Windows > Show "Edit with VG Builder"…**; updates keep that choice. It opens just that doc in its own window, with sections, Write/Preview and the same keys, and saves back to that file as you type.
    - A project VG Builder knows is saved the same way as in the app, including to the shared folder. A folder that isn't a project gets `.vgbuilder\gdd.json` on the first save, after you pick a template.
    - A Markdown note is edited in place: it's split into sections at its top-level headings, and everything else (properties, text before the first heading, sub-headings, `[[links]]`, code) is written back exactly as it was.
    - If the file changes while it's open (the app, another PC, Obsidian), saving stops and the window says **This file has been updated**, with **Use newer version** or **Keep my version**. Closing before choosing asks first.
    - VG Builder's own Markdown copy offers to edit the design doc it was made from instead, since edits to the copy aren't copied back.
    - The entries are added when VG Builder is installed (or updated) and removed when it's uninstalled. A copy run without installing doesn't add them.
- **Story Builder** (the Story page), for story-based games. Saved as you type to `.vgbuilder/story.json`, and handled like the design doc: shared folder, backups, and **This file has been updated** when another PC saves it. **Export** at the top saves the bible, outline and timeline as one Markdown file, the script for screenwriting apps, or the open dialogue or quest for your engine.
  - **Story bible:** characters, locations, factions, items and lore. Each entry has a one-line summary, notes, tags, linked assets (a character's sprites, model or voice lines), and related entries. It shows where the entry appears: scenes, timeline events and dialogue lines. Deleting an entry also removes it from those.
  - **Outline & script:** acts, chapters and scenes in play order, numbered (Act 2, Chapter 2.1, Scene 2.1.3). Each scene has a status (Idea, Draft, Done), with a progress bar for the whole story, and two tabs: **Notes** and **Script**. Notes holds what happens, who and where, the assets it needs, and one list of the scene's dialogues and quests. **Add…** there makes a new one, builds a dialogue from the script, or picks one you already have. Drag a row to move it with everything inside it, or use Alt+↑/↓.
  - **A scene's script:** a page for each scene, laid out like a screenplay: scene headings, action, characters, parentheticals, dialogue and transitions. Enter starts the next line and Tab changes what kind of line it is. Characters and locations are suggested from the story bible as you type, new ones can be added on the spot, and both go in the scene's Who and where. Renaming one in the bible renames it in the scripts, and a character's page lists everything they say. **Read the whole script**, above the list, shows it in play order. **Export > Script** saves it as a [Fountain](https://fountain.io) file, which screenwriting apps can open. Copying several lines copies Fountain too, and pasted Fountain keeps its line types. **Build dialogue** (once per scene) makes a dialogue from the scene's spoken lines.
  - **Timeline:** world history in the order things happened. Link each event to the scene that reveals it, then switch to **Player order** to see what the player learns, and when.
  - **Dialogue & quests:** branching conversations and quests as boxes and arrows. Box types are Line (with a speaker from the bible), Choice (each arrow out is an option), Check (a condition on each arrow, or "else"), Set (effects like `met_mira = true`) and End. Drag boxes to move them, and drag from a box's right-hand dot to connect it. Boxes that lead nowhere or can't be reached are flagged. **Play** walks through it as the player would. A dialogue built from a scene follows its script: new, edited and removed lines update their boxes once you leave the line, and the choices, checks and arrows you add stay. Its lines are edited in the script. If a removed line has branches, its box stays and is flagged. **Unlink** makes it a normal dialogue. **Export > This dialogue** (or quest) saves each box with its arrows out as JSON, for your engine.
  - The design doc's **Insert…** menu adds the characters, locations or factions list, the plot outline or the timeline. An asset's details list where it's used **In the story**.
- **Achievements** (the Achievements page). Saved as you type to `.vgbuilder/achievements.json`, with the shared folder, backups and **This file has been updated** like the design doc.
  - Each achievement has a title and description, an **API name** that follows the title (ACH_FIRST_DELIVERY) until you edit it, a type, unlocked and locked icons picked from the project's images, points and a trophy grade. A preview shows it as players see it, including how a hidden one looks before it's unlocked.
  - **How it unlocks:** the exact unlock condition, an optional progress stat and target (like 0/100 drones), hidden until unlocked, and missable, with when it stops being available.
  - **Story links:** tie it to quests, dialogue, scenes or characters from the Story page. Those show their achievements too, and an asset used as an icon says so in its details.
  - **Status and checks:** Idea, Designed, Implemented or Tested, with a progress bar and point and trophy totals. Achievements missing a title, description, icon, unlock condition or valid API name, or sharing an API name, are flagged, as is more than one platinum trophy.
  - **Export** saves a spreadsheet (CSV, one row each) or JSON (for your engine or build scripts). The design doc's Insert… menu adds an achievements list.
- **Work with Claude** (App settings > Claude). VG Builder includes an MCP server, so Claude Code or the Claude desktop app can read your projects and help write them. The settings page has the command or config to copy.
  - Claude can read and edit the design doc, story bible, outline, timeline and achievements, read dialogue and quests, and search assets and update their notes. It can't delete anything or change your files.
  - Changes are saved straight away and listed in Activity as "Claude". If you have unsaved edits in the same document, you get the usual **This file has been updated** choice.
  - Turn off **Let Claude change projects** to make it read-only.
  - It works whether VG Builder is open or closed. It runs only on this PC, but what Claude reads is sent to Claude as part of your conversation.
- **Asset browser**: grid and list views, image thumbnails, audio and video previews, search, and filters (type, status, origin, tag, issues). Ctrl/Shift-click (or Ctrl+A) selects several items for batch edits. Each batch edit shows what it changed with an **Undo** button, and Ctrl+Z undoes batch edits newest first (the last 20 for the open project). Undo puts back only the fields that edit changed.
  - Art comes first: images, models, materials and audio lead the list, and code, config and docs are hidden until you click "Show code & doc files" (any search or filter shows them too). Sort by art first, folder, name or recently changed.
  - Source files the app can't draw (`.aseprite`, `.kra`, `.psd`, `.blend`…) show the image exported from them: same name (`sky_bg.kra` → `sky_bg.png`) or a name that starts with it (`hero.aseprite` → `hero_run.png`).
- **Asset metadata**:
  - status (WIP, review, approved, final, placeholder, deprecated) and tags
  - origin (original, purchased, free, licensed, commissioned, AI-generated), author, license and source URL, plus an attribution flag
  - "made with" links to the project's tools, and notes
- **External assets**: track things that aren't files in the folder, such as marketplace packs or separately licensed music.
- **Tool tracker**: name, category, version, license, cost, what it was used for, and how many assets were made with it. A shared tool library autocompletes across projects.
- **Tool detection**:
  - engines and versions: Unreal (`.uproject`), Unity (`ProjectVersion.txt` and package manifest), Godot (`project.godot` and addons), GameMaker, Defold, Bevy, LÖVE
  - DCC, art and audio apps, from file types (`.blend`, `.psd`, `.spp`, `.kra`, `.aseprite`, `.flp`, …)
  - Unreal plugins, npm libraries, Git, Git LFS, Perforce and Plastic SCM
- **Build Watch** (a page in Unreal projects): what is being built or tested right now, when it started and how long it has left, judged by earlier runs.
  - Finds the build, the game or the editor among the running programs. It only watches, never starts or stops anything, and only looks while the page is open.
  - When nothing is running, it says how many code files changed since the last build and how long a build usually takes.
  - If the last build failed, it says why: each error in plain words with its file and line, and a tip for the common ones. **Show details** adds the code each error is about. It's read from Unreal's own build logs, so it also works for a build that ran while VG Builder was closed, and it goes away once a build works.
  - A run of tests is listed with each one's start, result and time, when a script writes `Saved/BuildWatch/queue.json`. If the script doesn't write its results, or miscounts, each game's own log decides. A failed test says why: the checks that failed, a crash's message, or the last check before it ran out of time. **Show details** adds the game's own log lines around it, with buttons to open or copy them. Names for the tests come from `Tools/BuildWatch/tests.json`; both formats are described at the top of `src/buildwatch.js`.
- **Build Watch in Godot projects**: looks into the game's exported builds, newest first. It finds `.pck` files, and programs with the pack inside, in the project folder and in any folder you add with **Add builds folder…** (remembered on this PC). While the page is open, new builds show up by themselves. Builds are only read, never run or changed; zips need extracting first, and a build with an encrypted file list can't be read.
  - **What's inside:** the Godot version, addons, and what takes up the space. It points out sounds that look downloaded (from Pixabay, Freesound or ZapSplat, going by their file names) with no source recorded, addons missing from Tools, test or placeholder content, and no credits file. **Add to credits…** fills in the titles and artists it can guess for you to check; the license stays empty, and on the Release check, until you fill it in.
  - **Changes:** what was added, removed, renamed and changed since the build before it, or any other build.
  - **Save check:** finds the game's saves on this PC, or takes one you choose, and checks that the file and its backup are whole, that positions are valid, that no two things are in one spot, and that the build still has every file and item the save uses. Choose a newer build to see whether an old save survives the update. It reads Godot's own data format (also compressed) and JSON; encrypted saves and Godot resource files can't be checked. **Overstocks** saves are supported natively: they also show progress (items on shelves and in the right place, bays finished, points, rubbish binned) and are checked for anything that fell through the floor. Support for one game lives in `PROFILES` in `src/savecheck.js`.
  - **Game logs:** errors and warnings from the last 10 logs, with repeats grouped.
- **Health checks**: flags missing files (renamed or moved files can be relinked), third-party assets with no license, and tools with no license.
- **Who did what:** set **Your name** in App settings (it defaults to your Windows user name). Every change records who made it. Activity shows the person and the details, for example "Status: WIP → Needs review", and each asset's details end with its **History**. Quick successive edits to one asset merge into one entry, and notes text isn't copied into the log. With a shared folder, everyone's changes land in the same log with their own names.
- **Assigned to and My work:** each asset has an **Assigned to** field, with a **Me** button and the team's names as suggestions. It can be batch-set with undo, and is shown as a badge on grid tiles, a List view column and in the assets CSV. The **Assigned to** filter shows assets assigned to you, to someone else, or to nobody. The **My work** tab lists your open assignments (sorted by a date field called "Due", if you have one, with overdue ones marked), what you're working on, and who on the team is working on what. If you made your own "Assigned to", "Assignee" or "Owner" custom field before, VG Builder offers to move it into the built-in field.
- **"I'm working on this":** mark assets as yours for 1 hour to 1 week. Others see who is working on what, on tiles and in My work. Before you edit an asset someone else is working on, VG Builder warns you once. Files are never locked, and the mark ends by itself. With a shared folder, everyone's marks are visible within 30 seconds.
- **Custom fields** (Project settings): add your own asset fields, such as "Platform", "Due date" or "Rights expire". The types are Text (with suggestions from values already used), Choice, Date, Number and Yes/No. Fields appear in the asset details and the batch panel (with undo), as List view columns, in search and in the assets CSV. A field's type is locked once assets have values; removing a field removes its values.
- **Release check** (top of Credits & Licenses): answers "can we ship?". Things to fix before release: third-party assets with no license, assets needing attribution with no author, missing tracked files, placeholder assets, and tools with no license. Things worth checking: assets in progress or in review, deprecated assets, and third-party assets with no source link. Each row's **Show** opens exactly those assets, and **Copy report** copies the result as a Markdown checklist.
- **Credits and licenses export**: Markdown credits, plus CSV files for assets and tools.
- **Installed engines and tools on this PC** (at the bottom of the sidebar): finds the following.
  - Unreal Engine: Epic Games Launcher installs and source builds, with the exact version read from `Build.version`
  - Unity editors: from Unity Hub and installed programs
  - Godot: portable exes in common folders and editor settings, plus Steam and Scoop installs
  - GameMaker and other engines, plus DCC, art, audio, IDE and VCS apps from installed programs and Steam libraries

  Anything in a custom location can be added by hand: **Add manually** takes a program (.exe) or a folder and recognises Godot, Unreal, Unity, Blender and other known tools with their versions. A folder holding several versions adds them all. **Extra folders to search** makes every scan also look in your own folders (for example `D:\Engines\Godot`), so new versions put there are found automatically.

  Each tool in a project's Tools page shows whether that exact version is installed on this PC, and the Overview flags a project engine version the PC doesn't have.
- **Engine check**: the Overview shows which engine and version the project uses (from its `.uproject`, `project.godot` or `ProjectVersion.txt`), whether that version is installed, and an **Open in …** button that opens the project in it.
- **GOLEM (GodotHub) integration**: if [GOLEM](https://github.com/Rykode/Golem) is installed, VG Builder reads (never changes) its engine list, projects and scan folders.
  - Its Godot versions appear on Installed engines & tools ("via GOLEM", with exact program paths; .NET builds kept apart as `-mono`), and its engine scan folders are searched too.
  - A Godot project that GOLEM lists uses the version GOLEM assigned to it in the engine check ("set in GOLEM"), and opens with that exact Godot.
  - **Open in GOLEM** on the Overview runs `godothub open <project>` (adding the project to GOLEM first if it isn't listed).
  - **Add project** offers GOLEM's projects that aren't in VG Builder yet, one click each.
- **Drag and drop**: drop a game folder onto the window to add it as a project. A folder that is already a project just opens.
- **Filters**: active filters are outlined, and **Clear filters** shows everything again. Batch **Set author / Set license** apply on Enter or when you leave the field.
- **Status in words**: asset tiles show the status as a word (WIP, Approved…) as well as a colour. Grid / List is a two-way switch.
- **Saved files**: notices for exported credits, CSV and design docs have **Show in folder**.
- **Sidebar**: the project's name at the top opens the list of projects, each with how many issues it has to resolve. Below it are the project's pages, grouped into Plan, Build and Release. Overview shows the open project's issues, and My work your open items.
- **Menu bar**: **File** has Add project, Open project folder, Rescan project folder (F5), Project settings and App settings (Ctrl+,). **Help** has Keyboard shortcuts (or press **?**) and Check for updates. Alt or F10 goes to it from the keyboard.
- **Live updates**: the project folder is watched and rescanned when files change.
- **App settings** (File menu): theme (System, Dark or Light) and interface size (90–125%). They apply immediately and are saved in `config.json`.

## Where data lives

- `<project>/.vgbuilder/project.json` holds the notes, tags, licenses, tools and activity for that project. Commit it to share them with your team. Adding the same folder on another PC picks it up again.
- `<project>/.vgbuilder/claims/<PC>-<user>.json` holds that PC's "I'm working on this" marks. Each PC writes only its own file, so marks never overwrite each other, on a share or in Git. In shared mode the file is also copied to `<folder>/VG Builder/projects/<id>/claims/`.
- `%APPDATA%/VG Builder/config.json` holds the list of projects and the shared tool library.

### Shared folder and backups (File > App settings)

Any folder works: a network (Samba) share or mapped drive, or a Dropbox, OneDrive or Google Drive folder.

- **Project data: Shared folder.** Notes, tags, licenses and design docs are kept in `<folder>/VG Builder/projects/<id>/`, and so is the tool library. Several PCs can use the same folder:
  - On each PC, choose the folder in App settings.
  - Add each project's local folder. If the project is already in the shared folder, choose it under "Use a project from the shared folder?".

  How it stays safe:
  - Every change re-reads the shared copy first, so edits from different PCs add up.
  - Each project's `.vgbuilder` keeps a local copy. While the shared folder can't be reached, changes are saved there and uploaded when it's back.
  - If the shared copy changed in the meantime, the shared version is kept and this PC's version is saved beside it as a `*.conflict-<PC>-<time>.json` file. Nothing is overwritten silently.
- **Conflict copies.** When a file is changed in two places at once (two PCs, or the app and an "Edit with VG Builder" window), the version that lost is kept beside it. **Project settings > Conflict copies** lists them: **Compare…** shows what differs from the current version, **Restore this copy** swaps them (the current version is kept as a new copy), and **Delete** removes one.
- **Backups.** Dated snapshots of app settings, the tool library and every project's notes and design doc go to `<folder>/VG Builder Backups/<PC>/<date>/`. Project files themselves aren't copied.
  - Backups run automatically after changes (at most every 15 minutes), or with "Back up now". The last 50 per PC are kept.
  - "Restore…" brings back chosen projects, and optionally app settings, from any snapshot, including one from another PC. A safety backup is taken first.

## Install on another PC (e.g. a laptop)

**Easiest: the setup exe.** Download `VG-Builder-Setup-<version>-win-x64.exe` from the GitHub release (or build it with `npm run package`). Double-click it and choose **Install**. It installs per-user to `%LOCALAPPDATA%\Programs\VG Builder`, adds Start menu and desktop shortcuts and an entry in Settings > Apps, and needs no admin rights. You can delete the setup file afterwards. Running a newer setup offers **Update**; to uninstall, use Settings > Apps > VG Builder.

**If Windows blocks the setup exe, use the zip:**
1. Get `VG-Builder-<version>-win-x64.zip` from the release. For an ARM laptop (Snapdragon), use the `win-arm64` zip, built with `npm run package:arm64`.
2. Right-click the zip, choose **Extract All** and open the extracted folder.
3. Double-click **VG Builder.exe** and choose **Install**.

**Why there are two downloads:** `VG Builder.exe` is the official Electron executable, renamed but byte-for-byte unchanged (the package script verifies the hash), and Windows Smart App Control always trusts it by reputation. The setup exe is a self-extractor made with Windows' built-in IExpress. It is a new, unsigned file for every release, so Smart App Control decides on it case by case. In testing it was allowed, but that isn't guaranteed. The setup only unpacks the zip to `%LOCALAPPDATA%\Temp` and starts `VG Builder.exe`; the installed app deletes that temporary copy later. Installers that edit the exe itself (such as electron-builder's NSIS) were blocked. Code-signing would remove all of this.

Command line: `"VG Builder.exe" --install --silent` and `--uninstall --silent`.

## Updates

Installed copies check the latest release of the public GitHub repo `jparrack/VG-Builder` once a day (switch this off in App settings > Updates). When a newer version exists, "Update to X" appears at the bottom of the sidebar. **Update now** does the following:
1. Downloads the zip for the PC's architecture.
2. Checks it against its SHA-256 checksum.
3. Unpacks it and starts the new `VG Builder.exe` with `--install --silent --relaunch --wait-pid <pid>`.
4. Quits. The new copy waits for the old one to close, installs over it and reopens.

Copies running from source (`npm start`) only link to the release page.

### Publishing a release

1. Bump `version` in `package.json`, commit and push.
2. Run `npm run package` (about 2 minutes). It writes three files to `dist/`: `VG-Builder-Setup-<version>-win-x64.exe`, `VG-Builder-<version>-win-x64.zip` and `…zip.sha256`.
3. On GitHub, go to **Releases > Draft a new release** and create the tag `v<version>`, e.g. `v0.4.0`. Write the notes in Markdown. The app shows them in the update window, without the title and the "Install or update" section.
4. Attach all three files, then publish. Don't mark it as a pre-release, because the app only sees the latest full release. The setup exe is for new installs; in-app updates use the zip.

The app installs an update only if it can verify the checksum: GitHub's own digest of the asset, the `.sha256` file, or a line in the notes containing the hash. Otherwise it only offers the release page. For ARM PCs, also attach the zip from `npm run package:arm64` and its `.sha256`.

## Develop

The logo is drawn in `scripts/build-icons.js`; `npm run icons` rebuilds the icon and the files in `docs/logo`. Shortcuts, windows and Explorer entries use it, but `VG Builder.exe` keeps Electron's icon, because changing the exe would make Smart App Control block it.

```powershell
npm install
npm start          # run from source
npm test           # store/scanner + installed-software detection tests
npm run package    # installable zip into dist/
```

To take a self-check screenshot, set `VGB_USER_DATA` (an isolated data folder) and `VGB_SNAPSHOT` (an output `.png`) before starting the app.
