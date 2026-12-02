/*
 * Math Board data model.
 * Pure normalization and validation: no DOM, application state or storage.
 * The browser build exposes MathBoardDataModel; Node.js tests use CommonJS.
 */
(function attachMathBoardDataModel(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.MathBoardDataModel = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function createMathBoardDataModel() {
  'use strict';

  const STATUS_VALUES = new Set(['draft', 'active', 'done', 'blocked']);
  const ANCHOR_SIDES = new Set(['top', 'right', 'bottom', 'left']);
  const MAX_COORDINATE = 10_000_000;
  const MAX_TITLE_LENGTH = 2_000;
  const MAX_CONTENT_LENGTH = 500_000;
  const MAX_TAGS = 100;
  const MAX_URL_LENGTH = 4_096;

  function legacyMathToLatex(source) {
    const aliases = {
      alpha: '\\alpha', beta: '\\beta', gamma: '\\gamma', delta: '\\delta', epsilon: '\\epsilon',
      varepsilon: '\\varepsilon', theta: '\\theta', lambda: '\\lambda', mu: '\\mu', nu: '\\nu',
      xi: '\\xi', pi: '\\pi', rho: '\\rho', sigma: '\\sigma', tau: '\\tau', phi: '\\phi',
      varphi: '\\varphi', psi: '\\psi', omega: '\\omega', Gamma: '\\Gamma', Delta: '\\Delta',
      Sigma: '\\Sigma', Omega: '\\Omega', infty: '\\infty',
    };

    function readGroup(text, start) {
      if (text[start] !== '{') return null;
      let depth = 0;
      for (let index = start; index < text.length; index += 1) {
        if (text[index] === '{') depth += 1;
        else if (text[index] === '}' && --depth === 0) {
          return { value: text.slice(start + 1, index), end: index + 1 };
        }
      }
      return null;
    }

    function convert(input, depth = 0) {
      let text = String(input ?? '').trim();
      if (!text || depth > 12) return text;
      text = text.replace(/mat\[((?:\s*\[[^\]]*\]\s*,?)+)\]/g, (_, rawRows) => {
        const rows = [...rawRows.matchAll(/\[([^\]]*)\]/g)]
          .map(match => match[1].split(',').map(value => value.trim()).join(' & '));
        return rows.length ? `\\begin{pmatrix}${rows.join('\\\\')}\\end{pmatrix}` : _;
      });
      text = text.replace(/([A-Za-z][A-Za-z0-9]*):mat\(([^,()]+),\s*([^,()]+)\)/g, '$1_{$2\\times$3}');

      const commands = new Set([
        'frac', 'sqrt', 'root', 'deriv', 'pderiv', 'abs', 'norm', 'floor', 'ceil',
        'vec', 'hat', 'bar', 'overline', 'underline',
      ]);
      let output = '';
      let index = 0;
      while (index < text.length) {
        const command = text.slice(index).match(/^([A-Za-z]+)\{/)?.[1];
        if (command && commands.has(command) && text[index - 1] !== '\\') {
          const first = readGroup(text, index + command.length);
          if (first) {
            let second = null;
            const twoArgument = ['frac', 'root', 'deriv', 'pderiv'].includes(command);
            if (twoArgument) second = readGroup(text, first.end);
            if (second || !twoArgument) {
              const a = convert(first.value, depth + 1);
              const b = second ? convert(second.value, depth + 1) : '';
              const rendered = {
                frac: `\\frac{${a}}{${b}}`,
                sqrt: `\\sqrt{${a}}`,
                root: `\\sqrt[${a}]{${b}}`,
                deriv: `\\frac{d${a}}{d${b}}`,
                pderiv: `\\frac{\\partial ${a}}{\\partial ${b}}`,
                abs: `\\left|${a}\\right|`,
                norm: `\\left\\lVert ${a}\\right\\rVert`,
                floor: `\\left\\lfloor ${a}\\right\\rfloor`,
                ceil: `\\left\\lceil ${a}\\right\\rceil`,
                vec: `\\vec{${a}}`,
                hat: `\\hat{${a}}`,
                bar: `\\overline{${a}}`,
                overline: `\\overline{${a}}`,
                underline: `\\underline{${a}}`,
              }[command];
              output += rendered;
              index = second ? second.end : first.end;
              continue;
            }
          }
        }
        output += text[index];
        index += 1;
      }

      text = output;
      const operators = {
        lim: '\\lim', sum: '\\sum', prod: '\\prod', int: '\\int', oint: '\\oint',
        bigcup: '\\bigcup', bigcap: '\\bigcap',
      };
      for (const [from, to] of Object.entries(operators)) {
        const pattern = new RegExp(`(^|[^\\\\])\\b${from}(?=[_^])`, 'g');
        text = text.replace(pattern, (_, prefix) => prefix + to);
      }
      text = text.replace(
        /(^|[^\\])\b(alpha|beta|gamma|delta|epsilon|varepsilon|theta|lambda|mu|nu|xi|pi|rho|sigma|tau|phi|varphi|psi|omega|Gamma|Delta|Sigma|Omega|infty)\b/g,
        (_, prefix, word) => prefix + aliases[word],
      );
      const words = {
        approx: '\\approx', equiv: '\\equiv', neq: '\\ne', leq: '\\leq', le: '\\le', geq: '\\geq',
        ge: '\\ge', subseteq: '\\subseteq', supseteq: '\\supseteq', subset: '\\subset', superset: '\\supset',
        notin: '\\notin', in: '\\in', to: '\\to', union: '\\cup', intersect: '\\cap', forall: '\\forall',
        exists: '\\exists', and: '\\land', or: '\\lor', implies: '\\Rightarrow', iff: '\\Leftrightarrow',
        cdot: '\\cdot', times: '\\times',
      };
      for (const [from, to] of Object.entries(words)) {
        const pattern = new RegExp(`(^|[^\\\\])\\b${from}\\b`, 'g');
        text = text.replace(pattern, (_, prefix) => prefix + to);
      }
      const symbols = [
        ['<=>', '\\Leftrightarrow'], ['=>', '\\Rightarrow'], ['->', '\\to'], ['<-', '\\leftarrow'],
        ['<=', '\\le'], ['>=', '\\ge'], ['!=', '\\ne'], ['+-', '\\pm'],
      ];
      for (const [from, to] of symbols) text = text.split(from).join(to);
      return text.replace(/ref\{(\d+)\}/g, '\\text{[$1]}');
    }

    return convert(source);
  }

  function createBoardModel(config = {}) {
    const kindInfo = config.kindInfo;
    const relations = config.relations;
    if (!kindInfo || typeof kindInfo !== 'object' || Array.isArray(kindInfo)) {
      throw new TypeError('kindInfo must be an object');
    }
    if (!Array.isArray(relations)) throw new TypeError('relations must be an array');

    const relationKeys = new Set(relations.map(item => item?.[0]).filter(value => typeof value === 'string'));
    const relationLabel = typeof config.relationLabel === 'function'
      ? config.relationLabel
      : key => relations.find(item => item?.[0] === key)?.[1] ?? 'связано с';
    const clamp = typeof config.clamp === 'function'
      ? config.clamp
      : (value, min, max) => Math.max(min, Math.min(max, value));

    function normalizeNode(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Некорректный блок');
      const id = Number(raw.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('Некорректный идентификатор блока');
      const x = raw.x === undefined ? 0 : Number(raw.x);
      const y = raw.y === undefined ? 0 : Number(raw.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > MAX_COORDINATE || Math.abs(y) > MAX_COORDINATE) {
        throw new Error(`Некорректные координаты блока ${id}`);
      }

      const isLegacyMath = raw.content === undefined && (raw.expr !== undefined || Array.isArray(raw.parts));
      const legacyParts = Array.isArray(raw.parts) && raw.parts.length
        ? raw.parts.map(String)
        : [String(raw.expr ?? '')];
      const legacyText = raw.content !== undefined
        ? String(raw.content)
        : (isLegacyMath
          ? legacyParts.map(part => `\\[\n${legacyMathToLatex(part)}\n\\]`).join('\n')
          : String(raw.expr ?? ''));
      const tags = Array.isArray(raw.tags)
        ? raw.tags.map(value => String(value).trim()).filter(Boolean)
        : String(raw.tags ?? '').split(',').map(value => value.trim()).filter(Boolean);
      const kind = Object.prototype.hasOwnProperty.call(kindInfo, raw.kind) ? raw.kind : 'concept';
      const widthValue = raw.width !== undefined && raw.width !== null && raw.width !== '' ? Number(raw.width) : null;
      const heightValue = raw.height !== undefined && raw.height !== null && raw.height !== '' ? Number(raw.height) : null;

      return {
        id,
        x,
        y,
        title: String(raw.title ?? `Блок ${id}`).trim().slice(0, MAX_TITLE_LENGTH) || `Блок ${id}`,
        kind,
        content: legacyText.slice(0, MAX_CONTENT_LENGTH),
        tags: [...new Set(tags)].slice(0, MAX_TAGS),
        status: STATUS_VALUES.has(raw.status) ? raw.status : 'draft',
        url: String(raw.url ?? '').slice(0, MAX_URL_LENGTH),
        aliases: Array.isArray(raw.aliases)
          ? [...new Set(raw.aliases.map(Number).filter(value => Number.isSafeInteger(value) && value > 0 && value !== id))]
          : [],
        width: Number.isFinite(widthValue) ? Math.min(820, Math.max(250, widthValue)) : null,
        height: Number.isFinite(heightValue) ? Math.min(760, Math.max(132, heightValue)) : null,
      };
    }

    function normalizeEdge(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Некорректная связь');
      const id = Number(raw.id);
      const from = Number(raw.from);
      const to = Number(raw.to);
      if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(from) || from < 1
          || !Number.isSafeInteger(to) || to < 1 || from === to) {
        throw new Error('Некорректная связь');
      }

      let relation = raw.relation;
      if (!relation) {
        relation = raw.type === 'necessary' ? 'depends'
          : raw.type === 'iff' ? 'equivalent'
            : raw.type === 'sufficient' ? 'supports' : 'related';
      }
      if (relation === 'iff' || (relation === 'related' && String(raw.label ?? '').trim() === 'эквивалентно')) {
        relation = 'equivalent';
      }
      if (!relationKeys.has(relation)) relation = 'related';
      const label = String(raw.label ?? '').trim() || (raw.type
        ? ({ necessary: 'необходимо для', iff: 'равносильно', sufficient: 'подтверждает' }[raw.type] || relationLabel(relation))
        : relationLabel(relation));

      const normalizeAnchor = value => {
        if (!value || typeof value !== 'object' || !ANCHOR_SIDES.has(value.side)) return null;
        const offset = Number(value.offset);
        return { side: value.side, offset: Number.isFinite(offset) ? clamp(offset, 0.08, 0.92) : 0.5 };
      };

      return {
        id,
        from,
        to,
        relation,
        label,
        note: String(raw.note ?? ''),
        fromAnchor: normalizeAnchor(raw.fromAnchor),
        toAnchor: normalizeAnchor(raw.toAnchor),
      };
    }

    function normalizeBoard(data) {
      if (!data || typeof data !== 'object' || Array.isArray(data)
          || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
        throw new Error('Файл не похож на карту связей');
      }

      const nodeIds = new Set();
      const nodes = data.nodes.map(raw => {
        const node = normalizeNode(raw);
        if (nodeIds.has(node.id)) throw new Error('Повторяющийся идентификатор блока');
        nodeIds.add(node.id);
        return node;
      });

      const edgeIds = new Set();
      const edges = data.edges.map(raw => {
        const edge = normalizeEdge(raw);
        if (edgeIds.has(edge.id)) throw new Error('Повторяющийся идентификатор связи');
        edgeIds.add(edge.id);
        if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) throw new Error('Связь указывает на отсутствующий блок');
        return edge;
      });

      const aliasIds = new Set();
      for (const node of nodes) {
        for (const alias of node.aliases) {
          if (nodeIds.has(alias) || aliasIds.has(alias)) throw new Error('Конфликт ссылок старых блоков');
          aliasIds.add(alias);
        }
      }

      const requestedNextId = data.nextId === undefined ? 1 : Number(data.nextId);
      const requestedNextEdgeId = data.nextEdgeId === undefined ? 1 : Number(data.nextEdgeId);
      if (!Number.isSafeInteger(requestedNextId) || requestedNextId < 1) throw new Error('Некорректный nextId');
      if (!Number.isSafeInteger(requestedNextEdgeId) || requestedNextEdgeId < 1) throw new Error('Некорректный nextEdgeId');

      const view = data.view && typeof data.view === 'object' && !Array.isArray(data.view) ? data.view : {};
      const panX = view.panX === undefined ? 0 : Number(view.panX);
      const panY = view.panY === undefined ? 0 : Number(view.panY);
      const zoom = view.zoom === undefined ? 1 : Number(view.zoom);
      if (!Number.isFinite(panX) || !Number.isFinite(panY)
          || Math.abs(panX) > MAX_COORDINATE || Math.abs(panY) > MAX_COORDINATE || !Number.isFinite(zoom)) {
        throw new Error('Некорректное состояние отображения доски');
      }

      const nextNodeId = nodes.reduce((next, node) => {
        if (node.id === Number.MAX_SAFE_INTEGER) throw new Error('Исчерпан диапазон идентификаторов блоков');
        return Math.max(next, node.id + 1);
      }, requestedNextId);
      const nextEdgeId = edges.reduce((next, edge) => {
        if (edge.id === Number.MAX_SAFE_INTEGER) throw new Error('Исчерпан диапазон идентификаторов связей');
        return Math.max(next, edge.id + 1);
      }, requestedNextEdgeId);

      return {
        nodes,
        edges,
        nextId: nextNodeId,
        nextEdgeId,
        view: { panX, panY, zoom: clamp(zoom, 0.2, 2.5) },
      };
    }

    return Object.freeze({ normalizeNode, normalizeEdge, normalizeBoard });
  }

  return Object.freeze({ createBoardModel, legacyMathToLatex });
});
