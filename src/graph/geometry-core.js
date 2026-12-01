/*
 * Math Board graph geometry primitives.
 * Pure functions only: no DOM, application state, timers, or browser storage.
 * This file is loaded before the application bundle and can also be required
 * directly by Node.js tests.
 */
(function attachMathBoardGeometry(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MathBoardGeometry = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createMathBoardGeometry() {
  'use strict';

  function finiteNumber(value, name) {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new TypeError(`${name} must be a finite number`);
    return number;
  }

  function assertPoint(point, name = 'point') {
    if (!point || typeof point !== 'object') throw new TypeError(`${name} must be an object`);
    finiteNumber(point.x, `${name}.x`);
    finiteNumber(point.y, `${name}.y`);
  }

  function assertRect(rect) {
    if (!rect || typeof rect !== 'object') throw new TypeError('rect must be an object');
    finiteNumber(rect.x, 'rect.x');
    finiteNumber(rect.y, 'rect.y');
    const width = finiteNumber(rect.w, 'rect.w');
    const height = finiteNumber(rect.h, 'rect.h');
    if (width < 0 || height < 0) throw new RangeError('rect dimensions must not be negative');
  }

  function clamp(value, min, max) {
    const number = finiteNumber(value, 'value');
    const lower = finiteNumber(min, 'min');
    const upper = finiteNumber(max, 'max');
    if (lower > upper) throw new RangeError('min must not be greater than max');
    return Math.max(lower, Math.min(upper, number));
  }

  function pointInRect(point, rect, padding = 0) {
    assertPoint(point);
    assertRect(rect);
    const pad = finiteNumber(padding, 'padding');
    return point.x > rect.x - pad
      && point.x < rect.x + rect.w + pad
      && point.y > rect.y - pad
      && point.y < rect.y + rect.h + pad;
  }

  function bezierPoint(a, c1, c2, b, t) {
    assertPoint(a, 'a');
    assertPoint(c1, 'c1');
    assertPoint(c2, 'c2');
    assertPoint(b, 'b');
    const ratio = finiteNumber(t, 't');
    const u = 1 - ratio;
    return {
      x: u * u * u * a.x + 3 * u * u * ratio * c1.x + 3 * u * ratio * ratio * c2.x + ratio * ratio * ratio * b.x,
      y: u * u * u * a.y + 3 * u * u * ratio * c1.y + 3 * u * ratio * ratio * c2.y + ratio * ratio * ratio * b.y,
    };
  }

  function bezierLength(a, c1, c2, b, segments = 28) {
    const count = Math.floor(finiteNumber(segments, 'segments'));
    if (count < 1 || count > 10000) throw new RangeError('segments must be between 1 and 10000');
    let length = 0;
    let previous = a;
    for (let index = 1; index <= count; index += 1) {
      const point = bezierPoint(a, c1, c2, b, index / count);
      length += Math.hypot(point.x - previous.x, point.y - previous.y);
      previous = point;
    }
    return length;
  }

  // Liang-Barsky segment/rectangle intersection. The rectangle is inset by
  // 1.5 units to preserve the original graph router's edge clearance.
  function segmentCrossesRect(a, b, rect) {
    assertPoint(a, 'a');
    assertPoint(b, 'b');
    assertRect(rect);

    const inset = 1.5;
    const left = rect.x + inset;
    const right = rect.x + rect.w - inset;
    const top = rect.y + inset;
    const bottom = rect.y + rect.h - inset;
    let t0 = 0;
    let t1 = 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;

    const clip = (p, q) => {
      if (Math.abs(p) < 1e-9) return q >= 0;
      const ratio = q / p;
      if (p < 0) {
        if (ratio > t1) return false;
        if (ratio > t0) t0 = ratio;
      } else {
        if (ratio < t0) return false;
        if (ratio < t1) t1 = ratio;
      }
      return true;
    };

    if (!clip(-dx, a.x - left)) return false;
    if (!clip(dx, right - a.x)) return false;
    if (!clip(-dy, a.y - top)) return false;
    if (!clip(dy, bottom - a.y)) return false;
    return t1 - t0 > 1e-4 && t1 > 1e-4 && t0 < 0.9999;
  }

  function roundedPolyline(points, radius = 24) {
    if (!Array.isArray(points)) throw new TypeError('points must be an array');
    if (points.length < 2) return '';
    points.forEach((point, index) => assertPoint(point, `points[${index}]`));
    const requestedRadius = Math.max(0, finiteNumber(radius, 'radius'));
    let path = `M ${points[0].x} ${points[0].y}`;

    for (let index = 1; index < points.length - 1; index += 1) {
      const previous = points[index - 1];
      const current = points[index];
      const next = points[index + 1];
      const firstLength = Math.hypot(current.x - previous.x, current.y - previous.y);
      const secondLength = Math.hypot(next.x - current.x, next.y - current.y);
      if (firstLength < 1 || secondLength < 1) continue;

      const cornerRadius = Math.min(requestedRadius, firstLength * 0.42, secondLength * 0.42);
      const before = {
        x: current.x + (previous.x - current.x) * cornerRadius / firstLength,
        y: current.y + (previous.y - current.y) * cornerRadius / firstLength,
      };
      const after = {
        x: current.x + (next.x - current.x) * cornerRadius / secondLength,
        y: current.y + (next.y - current.y) * cornerRadius / secondLength,
      };
      path += ` L ${before.x} ${before.y} Q ${current.x} ${current.y} ${after.x} ${after.y}`;
    }

    const last = points[points.length - 1];
    path += ` L ${last.x} ${last.y}`;
    return path;
  }

  function polylineMidpoint(points) {
    if (!Array.isArray(points) || points.length === 0) throw new TypeError('points must contain at least one point');
    points.forEach((point, index) => assertPoint(point, `points[${index}]`));
    if (points.length === 1) return { x: points[0].x, y: points[0].y };

    let totalLength = 0;
    const lengths = [];
    for (let index = 1; index < points.length; index += 1) {
      const length = Math.hypot(
        points[index].x - points[index - 1].x,
        points[index].y - points[index - 1].y,
      );
      lengths.push(length);
      totalLength += length;
    }

    if (totalLength === 0) return { x: points[0].x, y: points[0].y };
    let target = totalLength / 2;
    for (let index = 1; index < points.length; index += 1) {
      const length = lengths[index - 1];
      if (target <= length) {
        const ratio = length ? target / length : 0;
        return {
          x: points[index - 1].x + (points[index].x - points[index - 1].x) * ratio,
          y: points[index - 1].y + (points[index].y - points[index - 1].y) * ratio,
        };
      }
      target -= length;
    }

    const last = points[points.length - 1];
    return { x: last.x, y: last.y };
  }

  return {
    clamp,
    pointInRect,
    bezierPoint,
    bezierLength,
    segmentCrossesRect,
    roundedPolyline,
    polylineMidpoint,
  };
});
