# Architecture

The plugin is a **Host-only DSH bundle**. It has no Client entry and no web page. Its bundle patch declares only an opt-in Agent preset (`petitmaker`, shown as “谷地设计师”); it does not register the tool plugin globally. The preset owns the persona, the scoped guidance, the 13 `pm_*` tools, `ask_user_question` and compaction, and uses a native registry allow-list so standard sessions never see these tools.

## Layers

| Layer | Files | Responsibility |
|---|---|---|
| DSH surface | `index.js` | Registers `pm_*` tools, the short workflow guidance and the attachment-backed 3D preview. |
| Workflow engine | `lib/workflow-engine.mjs` | Persistent project state, plan parser/gates, tile replay, whole-map gate, official preflight, review evidence and final report. |
| Map library / work sessions | `lib/map-library.mjs`, `lib/library-workflow.mjs` | Visible library of official v3 `.json` maps, atomic write + backup, start choices (saved/new/import/resume) and the end-of-work overwrite/save-as/discard decision. |
| Preview adapter | `lib/preview-browser.mjs`, `lib/cdp.mjs` | Owns an isolated headless Edge, drives the official site's real import dialog, enters 3D and captures a PNG. |
| Pure engine | `engine/kit.mjs`, `engine/core.cjs`, `engine/data/` | The 0.9.8 design-kit core and data (maps, 870-item catalog, footprints, rules) plus the official v2.5.882 preflight snapshot. No DOM. |

## Why no frontend

The human-facing web UI was only a way to paste prompts, click checks and view a 2D preview. In the plugin, the agent calls tools and gets structured results. The only visual output that matters is the genuine official-site 3D screenshot from `pm_preview_3d`, attached to the tool result through DSH's attachment service.

## Persistent state

Everything that must survive context compaction or restart is in `<dataDir>/projects/<id>/state.json`:

- base map, area, tile size and phase;
- accepted total plan and each tile's reply, status, issues and terrain-change count;
- the current `workBase` built by replaying accepted tiles;
- final candidate path and SHA-256, preflight version, review evidence and final report path.
- `library` link (kind, entry id, name, source hash at start) and the final `libraryDecision` (overwrite / save_as / discard), plus `phase: "closed"` once closed.

The tool responses repeat a compact state digest and the next required action. Hard constraints live in validators, not only in the prompt.

## Map library and start/end lifecycle

- `MapLibrary` owns a visible directory of ordinary `petitmaker.map` v3 files and a tiny `.library-index.json` cache. Unknown valid JSON files in the directory are adopted during `sync()`; nothing is written to a library file until an explicit save decision.
- `pm_library_list` returns the saved maps, three built-in new-map choices (`blank-hexia`, `original-hexia`, `original-tafa`) and unfinished internal drafts, with each map's width, height, fullArea and tileCountAt32 in v0.2.1. Unless the user already specified them, the preset guidance requires an `ask_user_question` round for the source, design area and tileSize before `pm_start_work`.
- `pm_start_work` creates a separate work project/state snapshot from a library file, a built-in map, an imported file, or resumes an existing draft. For library/new/import it rejects a missing area or tileSize instead of defaulting to the whole map. A project opened from the library records the source entry id and hash; a new map has no library entry.
- `pm_finalize` only writes the internal final report and candidate. `pm_save_work` is the only library-writing operation:
  - `overwrite` checks the recorded source hash against the current library file, stores a timestamped backup, then atomically replaces the file;
  - `save_as` creates a new file/entry with a unique name;
  - `discard` leaves the library untouched.
- After any decision the project is marked `closed`, its active pointer is cleared, and it disappears from `drafts`; a new task must start from the library chooser again.

The official flat map `engine/data/blank-hexia.json` was captured from the real site's “从平地开始” export and is loaded through the same `Core.baseFromSave` path. Its save has only the template's base terrain under landmarks (588 `t1:1` cells); ordinary land is flat (23072 cells) and the fixed template landmarks remain.

## Review evidence chain

1. `pm_final_check` writes a stable candidate save and returns `saveHash` (SHA-256 of the file bytes).
2. `pm_preview_3d` captures a real 3D PNG and appends `{shotPath, savePath, saveHash, shotSha256, ...}` to `preview-ledger.json`.
3. `pm_record_review` only accepts a captured screenshot whose recorded `saveHash` equals the current final candidate and whose file hash still equals `shotSha256`.
4. If the verdict is `changes_required`, the same unchanged candidate cannot be directly changed to `accepted`; a new tile revision must create a new candidate hash.
5. `pm_finalize` requires an `accepted` review for the current hash and re-verifies the candidate file hash before writing the report.

## Preview browser

`PreviewBrowser` launches Edge with:

- `--headless=new`
- a dedicated `--user-data-dir=<dataDir>/edge-profile`
- `--remote-debugging-port=<loopback free port>`
- `--remote-allow-origins=*`
- window size 1440×1000

It navigates to the official Chinese site, waits for `#petit-boot` to finish, dismisses onboarding, opens the real import menu, sets the hidden file input via CDP `DOM.setFileInputFiles`, confirms import, toggles to 3D, fits, closes transient speech bubbles and captures `Page.captureScreenshot`.

The browser is reused across previews and closed by the plugin's `ctx.effect` cleanup. It does not use the user's browser profile.

## Ported workflow details

`lib/workflow-engine.mjs` ports the big-map flow from design-kit 0.9.8:

- plan prompt and parser (`title/theme/style/tiles/terrain_goals/routes/focal/requirements`);
- terrain-goal action detection, editable-land counting, minimum 8-cell change and blank-tile 1/5 limit;
- per-tile `Core.parseReply` + `Core.applyDesign` with repeated id avoidance;
- replay from the base and rollback on failed overwrite;
- whole-map load, duplicate id, cross-tile, 8×8 coverage, focus and route checks;
- global quota, region and water-connectivity requirements;
- footprint output and the official preflight.

Differences from the web UI, intentional for the first plugin version:

- no warehouse filtering: all 870 catalog items are available;
- no 2D tile illustration attachments: tasks carry the full coordinate text crop and prompt instead;
- no visual revision helper UI; the agent reads the actual 3D attachment and uses `pm_record_review` / tile tools directly.

## Compatibility and maintenance

The official preflight snapshot is pinned to v2.5.882 (`b334d026...`). The live site may be newer; `pm_preview_3d` uses the current site to render, so the in-browser result is the authority for visual review. The import selectors currently rely on:

- button `aria-label="打开菜单"`
- menuitem text `导入地图`
- hidden `input[type=file][data-testid="import-file"]`
- confirmation button text `导入` or `替换`

If the site changes these, the preview tool reports a diagnostic screenshot under `<dataDir>/shots/error-*.png`.

The bundled official preflight code is FSL-1.1-ALv2 and its license/NOTICE are included in `licenses/`.
