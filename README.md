# Profile Switcher

[English](README.md) | [中文](README.zh-CN.md)

Save, edit, and switch between **unlimited custom community plugin enable-state profiles** in Obsidian—with direct offline editing, 1-hotkey toggle, status-bar quick menu, live drift detection, and undo/snapshot recovery. Only toggles enable/disable state—never touches any plugin's configuration or vault files.

## What's New in v2.0

- **Unlimited Named Profiles**: Give each profile a name, emoji icon, accent color, and note (seamless lossless migration from v1 A/B slots and hotkeys).
- **Direct Offline Plugin Editor**: Search, filter (`All / Enabled in Profile / Currently Running / Different / Locked / Untracked`), toggle individual plugins, or click **Keep Locked Only** to build a minimal profile without leaving your current live setup—with one-click **Save & Switch**.
- **Instant Switching**:
  - **Single-Hotkey Toggle**: `Toggle between current and previous profile` flips back and forth with one shortcut.
  - **Status Bar Quick Menu**: Displays active profile name/icon and `*` drift indicator; right-click for 1-click switching.
  - **Fuzzy Quick Switcher**: Keyboard-first search and switch via command palette.
- **Zero-Regret Safety**:
  - Overwriting a profile is moved into the `⋯` menu with a diff preview modal and automatic **Restore Previous Snapshot** backup.
  - Keeps up to 12 switch history entries for step-by-step rollback.
- **Untracked New Plugin Triage & Stale Cleanup**: Detects newly installed plugins not yet tracked by profiles and lets you batch-incorporate them (or leave them untouched); cleans up uninstalled plugin entries in one click.
- **Profile Comparison & JSON Transfer**: Compare any two profiles side-by-side and export/import profiles as plain JSON text.
- **Switches Only, Never Touches Plugin Data**: Calls Obsidian's plugin enable/disable APIs only; never reads or modifies other plugins' `data.json` or vault files.

## Installation

```bash
git clone git@github.com:Jeff-clouds/obsidian-plugin-profiles.git
cd obsidian-plugin-profiles
./install.sh /path/to/your-vault
```

Or copy `manifest.json`, `main.js`, and `styles.css` into `<your-vault>/.obsidian/plugins/plugin-profiles/` and reload plugins in Obsidian.

## Testing

Zero build step—plain JavaScript loaded directly by Obsidian.

```bash
./test/run.sh
```

Runs 20 automated regression tests covering v1→v2 migration, profile CRUD, offline editing + snapshot restore, previous-profile toggle, drift detection, incremental plugins, comparison, undo history, JSON import/export, concurrency guard, and a static audit verifying zero file-write APIs.

## License

MIT
