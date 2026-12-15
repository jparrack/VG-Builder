# VG Builder

A Windows desktop app that tracks the **assets** and the **tools** used in your video game projects.

## Features

- **Projects**: point the app at a game project folder. Files are indexed in place and never moved, modified or uploaded.
- **Design Doc tab**: write the game design document (GDD) section by section.
  - Start from a full GDD template, a one-page template or a blank document.
  - Sections can be added, renamed, reordered and deleted.
  - Write in plain text or Markdown and switch to a rendered preview.
  - The "Insert" menu adds the project's tools list, third-party assets, checklists or tables.
  - Saves automatically to `.vgbuilder/gdd.json`. Copy it, or export it as a `.md` file.
- **Asset browser**: grid and list views, image thumbnails, audio and video previews, search, and filters (type, status, source, tag, issues). Ctrl/Shift-click selects several items for batch edits.
- **Asset metadata**:
  - status (WIP, review, approved, final, placeholder, deprecated) and tags
  - source (original, purchased, free, licensed, commissioned, AI-generated), author, license and source URL, plus an attribution flag
  - "made with" links to the project's tools, and notes
- **External assets**: track things that aren't files in the folder, such as marketplace packs or separately licensed music.
- **Tool tracker**: name, category, version, license, cost, what it was used for, and how many assets were made with it. A shared tool library autocompletes across projects.
- **Tool detection**:
  - engines and versions: Unreal (`.uproject`), Unity (`ProjectVersion.txt` and package manifest), Godot (`project.godot` and addons), GameMaker, Defold, Bevy, LÖVE
  - DCC, art and audio apps, from file types (`.blend`, `.psd`, `.spp`, `.kra`, `.aseprite`, `.flp`, …)
  - Unreal plugins, npm libraries, Git, Git LFS, Perforce and Plastic SCM
- **Health checks**: flags missing files (renamed or moved files can be relinked), third-party assets with no license, and tools with no license.
- **Credits and licenses export**: Markdown credits, plus CSV files for assets and tools.
- **Installed engines and tools on this PC** (sidebar, under "This PC"): finds the following.
  - Unreal Engine: Epic Games Launcher installs and source builds, with the exact version read from `Build.version`
  - Unity editors: from Unity Hub and installed programs
  - Godot: portable exes in common folders and editor settings, plus Steam and Scoop installs
  - GameMaker and other engines, plus DCC, art, audio, IDE and VCS apps from installed programs and Steam libraries

  Anything in a custom location can be added by hand: **Add manually** takes a program (.exe) or a folder and recognises Godot, Unreal, Unity, Blender and other known tools with their versions. A folder holding several versions adds them all. **Extra folders to search** makes every scan also look in your own folders (for example `D:\Engines\Godot`), so new versions put there are found automatically.

  Each tool in a project's Tools tab shows whether that exact version is installed on this PC, and the Overview flags a project engine version the PC doesn't have.
- **Live updates**: the project folder is watched and rescanned when files change.
- **App settings** (cog at the bottom of the sidebar): theme (System, Dark or Light) and interface size (90–125%). They apply immediately and are saved in `config.json`.

## Where data lives

- `<project>/.vgbuilder/project.json` holds the notes, tags, licenses, tools and activity for that project. Commit it to share them with your team. Adding the same folder on another PC picks it up again.
- `%APPDATA%/VG Builder/config.json` holds the list of projects and the shared tool library.

### Shared folder and backups (App settings, cog in the sidebar)

Any folder works: a network (Samba) share or mapped drive, or a Dropbox, OneDrive or Google Drive folder.

- **Project data: Shared folder.** Notes, tags, licenses and design docs are kept in `<folder>/VG Builder/projects/<id>/`, and so is the tool library. Several PCs can use the same folder:
  - On each PC, choose the folder in App settings.
  - Add each project's local folder. If the project is already in the shared folder, choose it under "Use a project from the shared folder?".

  How it stays safe:
  - Every change re-reads the shared copy first, so edits from different PCs add up.
  - Each project's `.vgbuilder` keeps a local copy. While the shared folder can't be reached, changes are saved there and uploaded when it's back.
  - If the shared copy changed in the meantime, the shared version is kept and this PC's version is saved beside it as a `*.conflict-<PC>-<time>.json` file. Nothing is overwritten silently.
- **Backups.** Dated snapshots of app settings, the tool library and every project's notes and design doc go to `<folder>/VG Builder Backups/<PC>/<date>/`. Project files themselves aren't copied.
  - Backups run automatically after changes (at most every 15 minutes), or with "Back up now". The last 50 per PC are kept.
  - "Restore…" brings back chosen projects, and optionally app settings, from any snapshot, including one from another PC. A safety backup is taken first.

## Install on another PC (e.g. a laptop)

1. On this PC, run `npm run package`. It writes `dist/VG-Builder-<version>-win-x64.zip`. For an ARM laptop (Snapdragon), run `npm run package:arm64` instead.
2. Copy the zip to the laptop. On the laptop, right-click it, choose **Extract All**, and open the extracted folder.
3. Double-click **VG Builder.exe** and choose **Install**. It installs per-user to `%LOCALAPPDATA%\Programs\VG Builder` and adds Start menu and desktop shortcuts and an entry in Settings > Apps. No admin rights are needed.
4. To update later, do the same with a newer zip and choose **Update**. To uninstall, use Settings > Apps > VG Builder.

**Why it's built this way:** `VG Builder.exe` is the official Electron executable, renamed but byte-for-byte unchanged (the package script verifies the hash). Windows Smart App Control trusts that file by reputation. Installers that edit the exe (such as electron-builder's NSIS) produce an unknown, unsigned file, which Smart App Control blocks. The trade-off is that the exe shows Electron's icon and file details. Code-signing would remove that limit.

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
2. Run `npm run package`. It writes `dist/VG-Builder-<version>-win-x64.zip` and `…zip.sha256`.
3. On GitHub, go to **Releases > Draft a new release** and create the tag `v<version>`, e.g. `v0.4.0`. Write the notes, which the app shows under "What's new".
4. Attach the `.zip` and the `.zip.sha256`, then publish. Don't mark it as a pre-release, because the app only sees the latest full release.

The app installs an update only if it can verify the checksum: GitHub's own digest of the asset, the `.sha256` file, or a line in the notes containing the hash. Otherwise it only offers the release page. For ARM PCs, also attach the zip from `npm run package:arm64` and its `.sha256`.

## Develop

```powershell
npm install
npm start          # run from source
npm test           # store/scanner + installed-software detection tests
npm run package    # installable zip into dist/
```

To take a self-check screenshot, set `VGB_USER_DATA` (an isolated data folder) and `VGB_SNAPSHOT` (an output `.png`) before starting the app.
