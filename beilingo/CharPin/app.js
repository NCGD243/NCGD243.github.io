async function loadOfflineData(encoded) {
    const raw = atob(encoded), bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const packed = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const length = new DataView(packed.buffer).getUint32(0, true);
    const decoder = new TextDecoder();
    const records = JSON.parse(decoder.decode(packed.subarray(4, length + 4)));
    let pos = length + 4;

    function readVar() {
        let x = 0, shift = 0, b;
        do {
            if (pos >= packed.length || shift > 28) throw Error('Invalid character data');
            b = packed[pos++];
            x += (b & 127) * 2 ** shift;
            shift += 7
        } while (b & 128);
        return x
    }

    const commands = ['M', 'L', 'Q', 'C', 'Z'], arity = [2, 2, 4, 6, 0];
    for (const row of Object.values(records)) {
        const paths = [];
        for (let n = 0; n < row[2]; n++) {
            let x = 0, y = 0;
            const tokens = [];
            if (packed[pos] === 5) {
                pos++;
                const size = readVar();
                paths.push(decoder.decode(packed.subarray(pos, pos + size)));
                pos += size;
                continue
            }
            for (; ;) {
                if (pos >= packed.length) throw Error('Truncated character data');
                const cmd = packed[pos++];
                if (cmd === 6) break;
                if (cmd > 4) throw Error('Invalid stroke command');
                tokens.push(commands[cmd]);
                for (let i = 0; i < arity[cmd]; i++) {
                    const z = readVar(), delta = z % 2 ? -(z + 1) / 2 : z / 2;
                    if (i % 2) tokens.push(y += delta); else tokens.push(x += delta)
                }
            }
            paths.push(tokens.join(' '));
        }
        row[2] = paths;
    }
    if (pos !== packed.length) throw Error('Unexpected trailing character data');
    return records;
}

(async function () {
    const status = document.getElementById('offlineLoading'), payload = document.getElementById('packed-data');
    try {
        let encoded = '';
        try {
            const res = await fetch('data.txt', {cache: 'no-store'});
            if (res.ok) encoded = (await res.text()).trim();
        } catch (_) {}
        if (!encoded && payload) encoded = payload.textContent.trim();
        if (!encoded) throw Error('Offline data not available');
        window.CHARPIN_DATA = await loadOfflineData(encoded);
        if (payload) payload.remove();
        (function () {
            'use strict';
            const NS = 'http://www.w3.org/2000/svg', $ = id => document.getElementById(id);
            const db = CharPinEngine.create(window.CHARPIN_DATA), data = db.data;
            const {shuffle, CONTEXT, REFERENCE} = CharPinEngine;
            const refs = [...new Set(Array.from(REFERENCE))].filter(ch => db.makePuzzle(ch, 'basic'));
            const contextRefs = Object.keys(CONTEXT).filter(ch => db.makePuzzle(ch, 'basic'));
            const state = {
                char: '林',
                mode: 'recognition',
                depth: 'adaptive',
                puzzle: null,
                selected: null,
                filled: new Map(),
                cards: [],
                solved: false,
                doneCount: 0,
                round: 0,
                timer: null,
                hideTimer: null,
                showing: false,
                mistakes: 0,
                mastery: {},
                cursor: 0,
                contextCursor: 0
            };
            try {
                state.mastery = JSON.parse(localStorage.getItem('charpin-mastery-v2') || '{}') || {}
            } catch {
            }

            function save() {
                try {
                    localStorage.setItem('charpin-mastery-v2', JSON.stringify(state.mastery))
                } catch {
                }
            }

            function svg(tag, attrs = {}, parent) {
                const e = document.createElementNS(NS, tag);
                for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
                if (parent) parent.append(e);
                return e
            }

            function textNode(tag, txt, parent, cls) {
                const e = document.createElement(tag);
                e.textContent = txt;
                if (cls) e.className = cls;
                if (parent) parent.append(e);
                return e
            }

            function pathsSvg(strokes, parent, compact = false) {
                let s = svg('svg', {viewBox: '0 0 1024 1024', 'aria-hidden': 'true'}, parent);
                const g = svg('g', {transform: 'translate(0 900) scale(1 -1)'}, s);
                for (const d of strokes) svg('path', {d, fill: 'currentColor'}, g);
                if (compact) {
                    try {
                        const b = g.getBBox(), pad = Math.max(b.width, b.height) * .1;
                        if (b.width && b.height) s.setAttribute('viewBox', `${b.x - pad} ${900 - b.y - b.height - pad} ${b.width + pad * 2} ${b.height + pad * 2}`)
                    } catch {
                    }
                }
                return s
            }

            function feedback(t, kind = '') {
                $('feedback').textContent = t;
                $('feedback').className = 'feedback ' + kind
            }

            function notice(t = '') {
                $('notice').textContent = t;
                $('notice').hidden = !t
            }

            function clearTimers() {
                clearTimeout(state.timer);
                clearTimeout(state.hideTimer);
                state.timer = null;
                state.hideTimer = null
            }

            function distractors(puzzle) {
                const chosen = new Set(puzzle.groups.map(g => g.label)), similar = {
                    '氵': ['忄', '冫', '讠', '扌'],
                    '忄': ['氵', '扌', '讠'],
                    '日': ['目', '月', '田'],
                    '月': ['日', '目', '冂'],
                    '木': ['禾', '本', '术'],
                    '口': ['囗', '日', '目'],
                    '囗': ['口', '门', '冂'],
                    '马': ['鸟', '乌', '与'],
                    '青': ['生', '主', '羊'],
                    '厂': ['广', '尸', '匚'],
                    '力': ['刀', '九', '又'],
                    '北': ['比', '化'],
                    '田': ['日', '由', '甲'],
                    '共': ['其', '具'],
                    '女': ['子', '又', '母'],
                    '子': ['了', '孑'],
                    '贝': ['见', '页'],
                    '心': ['必', '小'],
                    '讠': ['氵', '忄'],
                    '禾': ['木', '米'],
                    '艹': ['廾', '卄'],
                    '扌': ['氵', '忄'],
                    '目': ['日', '自'],
                    '王': ['玉', '主'],
                    '人': ['入', '八'],
                    '冖': ['宀', '冂'],
                    '辶': ['廴', '足'],
                    '门': ['冂', '囗'],
                    '辛': ['立', '幸'],
                    '凡': ['几', '丸'],
                    '几': ['九', '凡']
                };
                const pool = shuffle(puzzle.groups.flatMap(g => similar[g.label] || [])).concat(shuffle(Array.from('木日月口田氵忄扌讠山女子大力青心目禾王人土贝')));
                const out = [];
                for (const c of pool) if (!chosen.has(c) && data[c]) {
                    chosen.add(c);
                    out.push(c);
                    if (out.length === Math.min(3, Math.max(2, puzzle.groups.length - 1))) break
                }
                return out
            }

            function prompt() {
                const {mode, puzzle, solved, showing} = state;
                const box = $('target');
                box.replaceChildren();
                $('hintBtn').hidden = mode === 'recognition' || solved;
                const visible = mode === 'recognition' || showing || solved;
                $('instruction').textContent = mode === 'recognition' ? '看字拼出部件' : mode === 'recall' ? (visible ? '记住这个字' : '回忆刚才的汉字') : '根据语境填字';
                if (visible) {
                    pathsSvg(puzzle.strokes, box);
                    if (solved || mode === 'recognition') textNode('span', puzzle.ch, box)
                } else if (mode === 'context') textNode('span', CONTEXT[puzzle.ch] || '□', box, 'context-word');
                else textNode('span', '？', box);
                $('promptText').textContent = mode === 'recall' && !visible ? '请回忆汉字的构成。' : mode === 'context' ? (puzzle.pinyin.length ? '读音：' + puzzle.pinyin.join(' / ') : '根据词语选择部件。') : (puzzle.pinyin.join(' / '));
                if (mode === 'context' && solved && CONTEXT[puzzle.ch]) $('promptText').textContent = CONTEXT[puzzle.ch].replace('□', puzzle.ch) + ' · ' + puzzle.pinyin.join(' / ');
                $('hintBtn').textContent = showing ? '收起提示' : '看提示';
            }

            function temporaryHint() {
                clearTimeout(state.hideTimer);
                state.showing = true;
                prompt();
                const round = state.round;
                state.hideTimer = setTimeout(() => {
                    if (round === state.round && !state.solved) {
                        state.showing = false;
                        prompt()
                    }
                }, 2200)
            }

// Rasterize each stroke group into a low resolution occupancy grid. Assign cells to nearest ink.
// The visible boundaries are deliberately coarse: they describe placement regions, not stroke outlines.
            const GRID = 48, RES = 96, CELL = 1024 / GRID;

// Exact squared Euclidean distance transform on a binary raster.
            function distanceField(mask, n) {
                const f = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n),
                    z = new Float64Array(n + 1), temp = new Float64Array(n * n), result = new Float64Array(n * n),
                    INF = 1e8;

                function pass() {
                    let k = 0;
                    v[0] = 0;
                    z[0] = -Infinity;
                    z[1] = Infinity;
                    for (let q = 1; q < n; q++) {
                        let s;
                        do {
                            const p = v[k];
                            s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * (q - p));
                            if (s <= z[k]) k--; else break
                        } while (k >= 0);
                        k++;
                        v[k] = q;
                        z[k] = s;
                        z[k + 1] = Infinity;
                    }
                    k = 0;
                    for (let q = 0; q < n; q++) {
                        while (z[k + 1] < q) k++;
                        out[q] = (q - v[k]) ** 2 + f[v[k]]
                    }
                }

                for (let y = 0; y < n; y++) {
                    for (let x = 0; x < n; x++) f[x] = mask[y * n + x] ? 0 : INF;
                    pass();
                    for (let x = 0; x < n; x++) temp[y * n + x] = out[x]
                }
                for (let x = 0; x < n; x++) {
                    for (let y = 0; y < n; y++) f[y] = temp[y * n + x];
                    pass();
                    for (let y = 0; y < n; y++) result[y * n + x] = out[y]
                }
                return result
            }

            function geometry(puzzle) {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = RES;
                const ctx = canvas.getContext('2d', {willReadFrequently: true});
                const fields = puzzle.groups.map(group => {
                    ctx.resetTransform();
                    ctx.clearRect(0, 0, RES, RES);
                    ctx.setTransform(RES / 1024, 0, 0, -RES / 1024, 0, 900 * RES / 1024);
                    ctx.fillStyle = '#000';
                    for (const i of group.indices) ctx.fill(new Path2D(puzzle.strokes[i]));
                    const pix = ctx.getImageData(0, 0, RES, RES).data, mask = new Uint8Array(RES * RES);
                    for (let j = 0; j < mask.length; j++) mask[j] = pix[j * 4 + 3] > 35 ? 1 : 0;
                    return distanceField(mask, RES)
                });
                const owners = new Int16Array(GRID * GRID), costs = [], counts = new Int32Array(fields.length);
                for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
                    const px = Math.floor((x + .5) * RES / GRID), py = Math.floor((y + .5) * RES / GRID);
                    const ds = fields.map(f => (f[py * RES + px] + f[py * RES + px - 1] + f[(py - 1) * RES + px] + f[(py - 1) * RES + px - 1]) / 4);
                    const j = y * GRID + x, i = ds.indexOf(Math.min(...ds));
                    costs.push(ds);
                    owners[j] = i;
                    counts[i]++;
                }
                // Preserve a selectable region for even the smallest overlapping component.
                for (let i = 0; i < counts.length; i++) {
                    if (counts[i]) continue;
                    let best = -1, bestCost = Infinity;
                    for (let j = 0; j < owners.length; j++) {
                        if (counts[owners[j]] <= 1) continue;
                        const cost = costs[j][i];
                        if (cost < bestCost) {
                            bestCost = cost;
                            best = j
                        }
                    }
                    if (best < 0) best = owners.findIndex(o => counts[o] > 1);
                    if (best >= 0) {
                        counts[owners[best]]--;
                        owners[best] = i;
                        counts[i]++
                    }
                }
                // Build a shared boundary graph so neighboring pieces receive identical smoothed edges.
                const stride = GRID + 1, vid = (x, y) => y * stride + x,
                    origin = id => [id % stride, Math.floor(id / stride)], neighbors = new Map(),
                    edges = puzzle.groups.map(() => new Map()), cells = puzzle.groups.map(() => []);

                function addNeighbor(a, b) {
                    if (!neighbors.has(a)) neighbors.set(a, new Set());
                    neighbors.get(a).add(b)
                }

                function addEdge(i, a, b) {
                    const m = edges[i];
                    if (!m.has(a)) m.set(a, new Set());
                    m.get(a).add(b);
                    addNeighbor(a, b);
                    addNeighbor(b, a)
                }

                for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
                    const j = y * GRID + x, i = owners[j];
                    cells[i].push(j);
                    const a = vid(x, y), b = vid(x + 1, y), c = vid(x + 1, y + 1), d = vid(x, y + 1);
                    if (y === 0 || owners[j - GRID] !== i) addEdge(i, a, b);
                    if (x === GRID - 1 || owners[j + 1] !== i) addEdge(i, b, c);
                    if (y === GRID - 1 || owners[j + GRID] !== i) addEdge(i, c, d);
                    if (x === 0 || owners[j - 1] !== i) addEdge(i, d, a)
                }
                const fixed = id => {
                    const [x, y] = origin(id);
                    return x === 0 || x === GRID || y === 0 || y === GRID || neighbors.get(id).size !== 2
                };
                let points = new Map([...neighbors.keys()].map(id => [id, origin(id)]));
                // Relax interior vertices along the boundary while limiting displacement to keep narrow regions intact.
                for (let pass = 0; pass < 5; pass++) {
                    const next = new Map();
                    for (const [id, p] of points) {
                        if (fixed(id)) {
                            next.set(id, p);
                            continue
                        }
                        const [a, b] = [...neighbors.get(id)].map(k => points.get(k)), o = origin(id);
                        const q = [p[0] * .35 + (a[0] + b[0]) * .325, p[1] * .35 + (a[1] + b[1]) * .325];
                        const dx = q[0] - o[0], dy = q[1] - o[1], length = Math.hypot(dx, dy),
                            scale = length > .62 ? .62 / length : 1;
                        next.set(id, [o[0] + dx * scale, o[1] + dy * scale])
                    }
                    points = next;
                }
                const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
                    fmt = p => p.map(x => (x * CELL).toFixed(2)).join(' ');

                // At a four-way corner, follow the clockwise boundary of the current cell.
                function direction(a, b) {
                    const delta = b - a;
                    return delta === 1 ? 0 : delta === stride ? 1 : delta === -1 ? 2 : 3
                }

                function take(m, a, b) {
                    const out = m.get(a);
                    out.delete(b);
                    if (!out.size) m.delete(a)
                }

                function contour(m) {
                    let d = '';
                    while (m.size) {
                        const [start, targets] = m.entries().next().value, first = targets.values().next().value,
                            ids = [start];
                        take(m, start, first);
                        let prev = start, at = first;
                        while (at !== start) {
                            ids.push(at);
                            const opts = m.get(at);
                            if (!opts || !opts.size) throw Error('Open placement boundary');
                            const incoming = direction(prev, at);
                            let next;
                            for (const turn of [1, 0, 3, 2]) {
                                next = [...opts].find(k => direction(at, k) === (incoming + turn) % 4);
                                if (next !== undefined) break
                            }
                            take(m, at, next);
                            prev = at;
                            at = next
                        }
                        const n = ids.length;
                        if (n < 3) continue;
                        d += 'M' + fmt(midpoint(points.get(ids[n - 1]), points.get(ids[0]))) + ' ';
                        for (let j = 0; j < n; j++) {
                            const id = ids[j], p = points.get(id), mid = midpoint(p, points.get(ids[(j + 1) % n]));
                            d += fixed(id) ? 'L' + fmt(p) + ' L' + fmt(mid) + ' ' : 'Q' + fmt(p) + ' ' + fmt(mid) + ' '
                        }
                        d += 'Z '
                    }
                    return d
                }

                return puzzle.groups.map((g, i) => {
                    const area = cells[i], dist = distanceField(Uint8Array.from(owners, v => v !== i ? 1 : 0), GRID);
                    let center = area[0] ?? 0, best = -Infinity;
                    for (const j of area) {
                        const x = j % GRID, y = Math.floor(j / GRID),
                            near = Math.min(dist[j], (x + 1) ** 2, (y + 1) ** 2, (GRID - x) ** 2, (GRID - y) ** 2),
                            score = near * 3 - costs[j][i] / 30;
                        if (score > best) {
                            best = score;
                            center = j
                        }
                    }
                    return {
                        d: contour(edges[i]),
                        x: (center % GRID + .5) * CELL,
                        y: (Math.floor(center / GRID) + .5) * CELL
                    }
                })
            }

            function paintBoard() {
                const board = $('board');
                board.replaceChildren();
                board.classList.remove('done');
                $('complete').hidden = true;
                const shapes = geometry(state.puzzle);
                state.regionEls = [];
                state.anchorEls = [];
                for (const [i, s] of shapes.entries()) {
                    const reg = svg('path', {
                        d: s.d,
                        class: 'region',
                        'data-group': i,
                        role: 'button',
                        tabindex: '0',
                        'aria-label': '位置 ' + (i + 1),
                        'fill-rule': 'evenodd'
                    }, board);
                    reg.addEventListener('click', () => place(i));
                    reg.addEventListener('keydown', e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            place(i)
                        }
                    });
                    state.regionEls.push(reg);
                }
                const strokes = svg('g', {transform: 'translate(0 900) scale(1 -1)'}, board);
                state.strokeEls = state.puzzle.strokes.map((d, i) => svg('path', {
                    d,
                    class: 'stroke',
                    'data-stroke': i,
                    visibility: 'hidden'
                }, strokes));
                for (const [i, s] of shapes.entries()) {
                    const bg = svg('circle', {cx: s.x, cy: s.y, r: 27, class: 'anchor-bg'}, board);
                    const txt = svg('text', {x: s.x, y: s.y, class: 'anchor'}, board);
                    txt.textContent = i + 1;
                    state.anchorEls.push([bg, txt]);
                }
            }

            function drawCards() {
                $('parts').replaceChildren();
                state.cards.forEach(card => {
                    const btn = textNode('button', '', $('parts'), 'part');
                    btn.type = 'button';
                    btn.dataset.card = card.id;
                    btn.setAttribute('aria-label', '部件 ' + card.label);
                    btn.setAttribute('aria-pressed', 'false');
                    const g = state.puzzle.groups.find(g => g.label === card.label);
                    const own = data[card.label]?.[2], strokes = own || g?.indices.map(i => state.puzzle.strokes[i]);
                    if (strokes) pathsSvg(strokes, btn, true);
                    textNode('span', card.label, btn, 'part-label');
                    btn.addEventListener('click', () => pick(card.id));
                    card.el = btn
                });
            }

            function refresh() {
                const n = state.filled.size, total = state.puzzle.groups.length;
                $('counter').textContent = n + ' / ' + total;
                $('inventoryHint').textContent = state.solved ? '全部拼对了！' : state.selected === null ? '先选择部件' : '已选择部件，请选择位置';
                for (const card of state.cards) {
                    const used = [...state.filled.values()].includes(card.id);
                    card.el.disabled = used || state.solved;
                    card.el.classList.toggle('used', used);
                    card.el.classList.toggle('picked', state.selected === card.id);
                    card.el.setAttribute('aria-pressed', String(state.selected === card.id))
                }
                state.regionEls.forEach((reg, i) => {
                    const done = state.filled.has(i);
                    reg.classList.toggle('filled', done);
                    reg.setAttribute('aria-label', '位置 ' + (i + 1) + (done ? '（已放置，点击取回）' : ''));
                    reg.setAttribute('tabindex', state.solved ? '-1' : '0');
                    for (const e of state.anchorEls[i]) e.style.opacity = done ? '0' : '1'
                });
                const visible = new Set([...state.filled.keys()].flatMap(i => state.puzzle.groups[i].indices));
                state.strokeEls.forEach((el, i) => el.setAttribute('visibility', visible.has(i) ? 'visible' : 'hidden'));
                $('board').classList.toggle('done', state.solved);
                $('complete').hidden = !state.solved;
                $('progress').textContent = '本次完成 ' + state.doneCount + ' 字';
            }

            function pick(id) {
                if (state.solved) return;
                const card = state.cards.find(c => c.id === id);
                if (!card || card.el.disabled) return;
                state.selected = state.selected === id ? null : id;
                state.regionEls.forEach(r => r.classList.remove('error'));
                feedback(state.selected === null ? '选择一个部件，再点对应的位置。' : '已选择 ' + card.label + '，请选择对应区域。');
                refresh()
            }

            function place(i) {
                if (state.solved || !state.puzzle.groups[i]) return;
                const reg = state.regionEls[i];
                state.regionEls.forEach(r => r.classList.remove('error'));
                if (state.filled.has(i)) {
                    state.filled.delete(i);
                    feedback('已取回部件。');
                    refresh();
                    return
                }
                if (state.selected === null) {
                    feedback('请先选择一个可用部件。');
                    return
                }
                const card = state.cards.find(c => c.id === state.selected), group = state.puzzle.groups[i];
                if (!card || card.label !== group.label) {
                    reg.classList.add('error');
                    state.mistakes++;
                    feedback('这个位置不合适，再试一个位置或部件。', 'bad');
                    return
                }
                state.filled.set(i, card.id);
                state.selected = null;
                feedback('放对了！', 'good');
                if (state.filled.size === state.puzzle.groups.length) {
                    state.solved = true;
                    state.doneCount++;
                    clearTimers();
                    state.showing = false;
                    $('structure').textContent = '正确部件：' + state.puzzle.groups.map(g => g.label).join(' · ');
                    for (const label of new Set(state.puzzle.groups.map(g => g.label))) state.mastery[label] = Math.min(10, (Number(state.mastery[label]) || 0) + (state.mistakes === 0 ? 1 : 0));
                    save();
                    feedback('拼字成功！你可以继续下一个字。', 'good');
                    prompt();
                }
                refresh()
            }

            function start(ch, {keepNotice = false} = {}) {
                let p = db.makePuzzle(ch, state.depth, state.mastery);
                if (!p) {
                    notice(data[ch] ? '这个字没有可靠的部件标注，暂不生成拼字题。请选择其他汉字。' : '未收录这个汉字，请试试其他字。');
                    return false
                }
                if (state.mode === 'context' && !CONTEXT[ch]) {
                    notice('这个字暂无人工校对的语境题，请改用识字或记忆模式。');
                    return false
                }
                clearTimers();
                state.round++;
                state.char = ch;
                state.puzzle = p;
                state.selected = null;
                state.filled = new Map();
                state.solved = false;
                state.mistakes = 0;
                state.showing = false;
                if (!keepNotice) notice();
                $('query').value = '';
                const labels = p.groups.map(g => g.label).concat(state.mode === 'context' ? distractors(p) : []);
                state.cards = shuffle(labels).map((label, id) => ({label, id}));
                paintBoard();
                drawCards();
                refresh();
                prompt();
                if (state.mode === 'recall') temporaryHint();
                feedback('');
                const mastered = Object.values(state.mastery).filter(n => n >= 2).length;
                $('learning').replaceChildren();
                textNode('h3', '自适应练习', $('learning'));
                textNode('p', `已熟悉 ${mastered} 个部件。累计两次无错误拼对后，在自适应模式中优先保留该熟悉部件。`, $('learning'));
                $('structure').textContent = '完成后显示正确部件。';

                return true
            }

            function next() {
                const list = state.mode === 'context' ? contextRefs : refs;
                let i = list.indexOf(state.char);
                if (i < 0) i = -1;
                for (let k = 1; k <= list.length; k++) {
                    if (start(list[(i + k) % list.length])) return
                }
            }

            $('mode').addEventListener('change', () => {
                state.mode = $('mode').value;
                if (state.mode === 'context' && !CONTEXT[state.char]) start(contextRefs[0]); else start(state.char)
            });
            $('depth').addEventListener('change', () => {
                state.depth = $('depth').value;
                start(state.char)
            });
            $('search').addEventListener('submit', e => {
                e.preventDefault();
                const ch = Array.from($('query').value.trim());
                if (ch.length !== 1) {
                    notice('请输入一个汉字。');
                    return
                }
                start(ch[0])
            });
            $('hintBtn').addEventListener('click', () => {
                if (state.showing) {
                    clearTimeout(state.hideTimer);
                    state.showing = false;
                    prompt()
                } else temporaryHint()
            });
            $('next').addEventListener('click', next);
            start('林');
// Diagnostic interface for automated local regression tests; not needed by players.
            window.CharPin = {db, state, start, place, pick, geometry, next};

        })();
        status.remove();
    } catch (error) {
        console.error(error);
        status.textContent = '无法加载离线数据。请使用新版 Chrome、Edge、Firefox 或 Safari 打开此文件。';
    }
})();
