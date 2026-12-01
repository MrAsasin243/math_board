# Math Board client source modules

The single-file app is kept as a standalone distribution format. The editable implementation is now split into ordered source fragments under `src/modules/`.

These files are intentionally concatenated into one classic `<script>` by `scripts/build.py`. They are **not ES modules**: the fragments share the same application closure and can therefore keep using the current private state/functions without a risky rewrite of the entire runtime. This is what preserves direct `file://` execution and offline use.

## Module order

| File | Responsibility |
|---|---|
| `00-runtime.js` | IIFE wrapper, constants, shared state, HTML/LaTeX helpers |
| `10-data-model.js` | Legacy formula conversion, node/edge normalization, board loading |
| `20-board-view.js` | Local persistence, filters, status and node rendering |
| `30-graph-geometry.js` | Anchors, Bézier curves, obstacle routing and edge geometry |
| `40-graph-interactions.js` | Edge rendering, selection, node actions and pointer interactions |
| `50-editors.js` | Node and relationship editors |
| `60-templates-export.js` | Fit-to-view, templates, JSON and Markdown import/export |
| `70-events.js` | DOM event registration, initialization and IIFE closure |

## Development workflow

1. Edit the appropriate file under `src/modules/`.
2. Run `python scripts/check_client.py` to syntax-check the combined app and project manager using Node.js.
3. Run `python -m unittest discover -s tests -v`.
4. Run `python scripts/build.py` to regenerate the standalone `index.html`.

The ordered files in `src/modules/` are the canonical application source. Previous monolithic snapshots and one-time migration utilities are intentionally excluded from the release tree; Git history retains older versions.

The next refactoring phase can turn high-value areas (schema validation, graph geometry, persistence) into isolated factories with explicit dependencies. That work should be done incrementally with behavior tests, not by converting every fragment to ES modules at once.
