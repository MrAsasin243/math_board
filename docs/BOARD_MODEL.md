# Board data model

`src/data/board-model.js` contains pure validation and normalization for Math Board JSON. It is intentionally independent of the browser DOM and does not read or write local or server storage.

## API

```js
const api = require('./src/data/board-model.js');
const model = api.createBoardModel({
  kindInfo,
  relations,
  relationLabel,
  clamp,
});

const normalized = model.normalizeBoard(importedJson);
```

The browser build exposes the same factory through `window.MathBoardDataModel`. `10-data-model.js` supplies application-specific metadata and applies the returned normalized structure to the live board.

## Validation and compatibility

The model validates:

- positive safe integer node and edge IDs, including uniqueness;
- finite and bounded node coordinates and viewport offsets;
- existing endpoints and no self-referential edges;
- uniqueness and non-collision of legacy aliases;
- known node kinds, statuses and relationship types;
- anchor sides and bounded anchor offsets;
- next-ID counters and zoom range.

Unknown optional kinds/statuses/relations are normalized to the established defaults where the existing application expects a fallback. Legacy expression fields (`expr` and `parts`) are converted to LaTeX before storage. Current version-3 JSON remains supported.

The returned shape is `{ nodes, edges, nextId, nextEdgeId, view }`. Validation is completed before the application adapter replaces the current board state, so malformed imports do not partially modify the active map.
