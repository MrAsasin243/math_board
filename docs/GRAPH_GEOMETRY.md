# Graph geometry core

`src/graph/geometry-core.js` contains deterministic geometry primitives used by the relationship router.

## Public API

- `clamp(value, min, max)` — clamp a finite number to a closed interval.
- `pointInRect(point, rect, padding)` — strict point-in-rectangle check with optional expansion.
- `bezierPoint(a, c1, c2, b, t)` — evaluate a cubic Bézier curve.
- `bezierLength(a, c1, c2, b, segments)` — approximate curve length by uniform parameter sampling (28 segments by default).
- `segmentCrossesRect(a, b, rect)` — Liang–Barsky line segment / rectangle intersection with the router's 1.5-unit inset.
- `roundedPolyline(points, radius)` — convert a polyline to a rounded SVG path.
- `polylineMidpoint(points)` — point at half of the polyline's arc length.

The module has no access to the DOM, board state, browser storage, or network. It is published as the frozen global `window.MathBoardGeometry` for the legacy classic-script application and as `module.exports` for Node.js tests.

## Loading order

The standalone builder embeds this script before the application bundle. Do not load it after `src/modules/30-graph-geometry.js`; that module delegates the six primitive operations to this global API.

## Router boundary

The higher-level router remains in `src/modules/30-graph-geometry.js` because it depends on board state, measured DOM node rectangles, and connection anchors. Those dependencies will be isolated in a later step.
