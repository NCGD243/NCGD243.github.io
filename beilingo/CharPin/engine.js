/* Pure decomposition engine. Common coordinate system: SVG y-down, original paths y-up. */
(function (root) {
    'use strict';
    const OPS = {'⿰': 2, '⿱': 2, '⿲': 3, '⿳': 3, '⿴': 2, '⿵': 2, '⿶': 2, '⿷': 2, '⿸': 2, '⿹': 2, '⿺': 2, '⿻': 2};
    const SIMPLE = new Set(Array.from('一丨丿丶乀乙亅二三十人亻入八九儿几冫冖冂凵匚匸刀刂力勹匕卜卩厂厶又口囗土士夕大女子宀寸小山巾干工广廴廾弋弓彐彡彳心忄戈户手扌支攵文斗斤方日曰月木欠止歹殳毋比毛氏气水氵火灬爪父爻片牙牛牜犬犭王玉瓜瓦甘生用田疋疒癶白皿目矛矢石示礻禾穴立竹⺮米糸糹纟缶网羊羽老而耒耳聿肉⺼臣自至臼舌舟艮色艹虍虫血行衣衤西见角言讠谷豆豕豸贝赤走足身车車辶邑阝酉采里金钅长門门隹雨青非面革韦音页風风飞食饣首香马馬骨高髟鬼鱼鳥鸟鹿麦麻黄黍黑鼎鼓鼠鼻齿'));
    const CURATED = {
        '赢': ['⿱吂⿲⺼贝凡', [[0], [0], [0], [0], [0], [0], [1, 0], [1, 0], [1, 0], [1, 0], [1, 1], [1, 1], [1, 1], [1, 1], [1, 2], [1, 2], [1, 2]]],
        '司': ['⿻𠃌⿱一口', [[0], [1, 0], [1, 1], [1, 1], [1, 1]]],
        '骥': ['⿰马⿱北⿱田共', Array.from({length: 19}, (_, i) => i < 3 ? [0] : i < 8 ? [1, 0] : i < 13 ? [1, 1, 0] : [1, 1, 1])],
        '枥': ['⿰木⿸厂力', Array.from({length: 8}, (_, i) => i < 4 ? [0] : i < 6 ? [1, 0] : [1, 1])],
        '冀': ['⿱北⿱田共', Array.from({length: 16}, (_, i) => i < 5 ? [0] : i < 10 ? [1, 0] : [1, 1])],
        '想': ['⿱⿰木目心', Array.from({length: 13}, (_, i) => i < 4 ? [0, 0] : i < 9 ? [0, 1] : [1])],
        '意': ['⿱⿱立日心', Array.from({length: 13}, (_, i) => i < 5 ? [0, 0] : i < 9 ? [0, 1] : [1])]
    };
// Preserve semantic compounds at these explicitly known internal nodes.
    const NAMES = {
        '骥': {'1': '冀', '1.1': '異'},
        '枥': {'1': '历'},
        '冀': {'1': '異'},
        '想': {'0': '相'},
        '意': {'0': '音'}
    };
    const REFERENCE = '林明好清情晴请河国回问困园历枥骥冀想意森品晶器谢湖街幽爽衷衢凶医区句匠近延辩辨辫班乘坐里赢司休体信你们他她吃喝语话读写认让字学花草树桥猫狗妈姐妹如和秋春星时村村课校笔桌灯饭饭海洋游泳唱响跑跳';
    const CONTEXT = {
        '林': '森□',
        '明': '□天',
        '好': '很□',
        '清': '□水',
        '情': '心□',
        '晴': '□朗',
        '请': '□问',
        '河': '黄□',
        '国': '中□',
        '回': '□家',
        '问': '提□',
        '困': '□难',
        '园': '公□',
        '历': '日□',
        '枥': '老骥伏□',
        '骥': '老□伏枥',
        '冀': '希□',
        '想': '思□',
        '意': '意□',
        '森': '□林',
        '品': '物□',
        '晶': '水□',
        '器': '乐□',
        '谢': '感□',
        '湖': '□泊',
        '街': '□道',
        '幽': '□静',
        '爽': '凉□',
        '衷': '由□',
        '衢': '通□大道',
        '凶': '□猛',
        '医': '□生',
        '区': '□域',
        '句': '□子',
        '匠': '工□',
        '近': '附□',
        '延': '□长',
        '辩': '□论',
        '辨': '分□',
        '辫': '□子',
        '班': '上□',
        '乘': '□车',
        '坐': '□下',
        '里': '□面',
        '赢': '□得',
        '司': '公□',
        '休': '□息',
        '体': '身□',
        '信': '信□（信息）',
        '你': '□好',
        '们': '我□',
        '他': '□人',
        '她': '□是我的姐姐',
        '吃': '□饭',
        '喝': '□水',
        '语': '汉□',
        '话': '说□',
        '读': '□书',
        '写': '□字',
        '认': '□识',
        '让': '□步',
        '字': '汉□',
        '学': '□习',
        '花': '鲜□',
        '草': '□地',
        '树': '□木',
        '桥': '大□',
        '猫': '小□（喵喵叫）',
        '狗': '小□（汪汪叫）',
        '妈': '□妈',
        '姐': '□姐',
        '妹': '□妹',
        '如': '□果',
        '和': '□平',
        '秋': '□天',
        '春': '□季',
        '星': '□星',
        '时': '□间',
        '村': '乡□',
        '课': '上□',
        '校': '学□',
        '笔': '铅□',
        '桌': '□子',
        '灯': '电□',
        '饭': '米□',
        '海': '大□',
        '洋': '海□',
        '游': '□泳',
        '泳': '游□',
        '唱': '□歌',
        '响': '声□',
        '跑': '□步',
        '跳': '□舞'
    };
    CONTEXT['意'] = '满□';
    CONTEXT['信'] = '书□';
    CONTEXT['妈'] = '父母：爸和□';
    CONTEXT['姐'] = '□夫';
    CONTEXT['妹'] = '□夫（比自己小的女性同胞的丈夫）';
    CONTEXT['星'] = '□空';

    function parse(s) {
        let at = 0;
        const cs = Array.from(s || '');

        function walk(path) {
            const v = cs[at++];
            if (!v) throw Error('IDS incomplete');
            if (OPS[v]) return {op: v, path, kids: Array.from({length: OPS[v]}, (_, i) => walk(path.concat(i)))};
            return {label: v, path, kids: []}
        }

        const tree = walk([]);
        if (at !== cs.length) throw Error('IDS trailing');
        return tree
    }

    function prefix(p, q) {
        return p.length <= q.length && p.every((v, i) => v === q[i])
    }

    function atPath(n, p) {
        for (const i of p) {
            if (!n.kids[i]) return null;
            n = n.kids[i]
        }
        return n
    }

    function shuffle(items, random = Math.random) {
        const a = items.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]]
        }
        return a
    }

    function create(data) {
        const cache = new Map();
        const bcache = new Map();

        function bounds(ch, i) {
            const k = ch + '|' + i;
            if (bcache.has(k)) return bcache.get(k);
            const xy = data[ch][2][i].match(/-?\d+(?:\.\d+)?/g).map(Number);
            let l = Infinity, b = Infinity, r = -Infinity, t = -Infinity;
            for (let j = 0; j < xy.length; j += 2) {
                l = Math.min(l, xy[j]);
                r = Math.max(r, xy[j]);
                b = Math.min(b, xy[j + 1]);
                t = Math.max(t, xy[j + 1])
            }
            const v = [l, b, r, t];
            bcache.set(k, v);
            return v
        }

        function profile(ch, idx) {
            const xs = idx.map(i => bounds(ch, i)), l = Math.min(...xs.map(a => a[0])),
                b = Math.min(...xs.map(a => a[1])), r = Math.max(...xs.map(a => a[2])),
                t = Math.max(...xs.map(a => a[3]));
            return xs.map(a => [(a[0] + a[2] - 2 * l) / (2 * Math.max(1, r - l)), (a[1] + a[3] - 2 * b) / (2 * Math.max(1, t - b)), (a[2] - a[0]) / Math.max(1, r - l), (a[3] - a[1]) / Math.max(1, t - b)])
        }

        function compatible(ch, idx, part) {
            const a = profile(ch, idx), b = profile(part, idx.map((_, i) => i));
            return a.every((v, i) => Math.abs(v[0] - b[i][0]) < .28 && Math.abs(v[1] - b[i][1]) < .28) && a.reduce((s, v, i) => s + v.reduce((n, x, j) => n + Math.abs(x - b[i][j]), 0), 0) / (4 * a.length) < .19
        }

        function record(ch) {
            if (cache.has(ch)) return cache.get(ch);
            const a = data[ch];
            let out = null;
            try {
                if (!a || !a[2].length) throw Error();
                const [ids, matches] = CURATED[ch] || a;
                const tree = parse(ids);
                if (!tree.kids.length || matches.length !== a[2].length) throw Error();
                if (matches.some(p => !Array.isArray(p) || !p.length || !atPath(tree, p) || atPath(tree, p).kids.length || atPath(tree, p).label === '？')) throw Error();

                function annotate(n) {
                    n.indices = matches.flatMap((p, i) => prefix(n.path, p) ? [i] : []);
                    if (!n.indices.length) throw Error();
                    n.kids.forEach(annotate);
                    if (n.kids.length) {
                        n.label = NAMES[ch]?.[n.path.join('.')];
                        // Never infer identity from IDS alone: identical structural descriptions can denote variants.
                    }
                }

                annotate(tree);
                tree.label = ch;
                out = {ch, tree, strokes: a[2], pinyin: a[3], definition: a[4], curated: !!CURATED[ch]};
            } catch {
            }
            cache.set(ch, out);
            return out;
        }

        function makePuzzle(ch, depth = 'adaptive', mastery = {}) {
            const r = record(ch);
            if (!r) return null;
            let groups = [];
            const max = depth === 'detail' ? 12 : depth === 'adaptive' ? 8 : 12;

            function collect(n, level, seen = new Set([ch])) {
                const named = !!n.label && n.label !== '？';
                if (!n.kids.length) {
                    const expand = depth !== 'basic' && level < 3 && !SIMPLE.has(n.label) && !seen.has(n.label) && (depth === 'detail' || (mastery[n.label] || 0) < 2);
                    const sub = expand && record(n.label);
                    if (sub && sub.strokes.length === n.indices.length && compatible(ch, n.indices, n.label)) {
                        const map = k => ({
                            ...k,
                            indices: k.indices.map(i => n.indices[i]),
                            path: n.path.concat(k.path),
                            kids: k.kids.map(map)
                        });
                        const nextSeen = new Set(seen).add(n.label);
                        sub.tree.kids.forEach(k => collect(map(k), level + 1, nextSeen));
                        return;
                    }
                    groups.push(n);
                    return
                }
                if (named && level > 0 && (depth === 'basic' || (depth === 'adaptive' && ((mastery[n.label] || 0) >= 2 || SIMPLE.has(n.label))))) {
                    groups.push(n);
                    return
                }
                n.kids.forEach(k => collect(k, level + 1, seen));
            }

            collect(r.tree, 0);
            // If expansion produces too many pieces, return to the shallow explicit mapping.
            if (groups.length > max) {
                groups = [];

                function shallow(n, l) {
                    if (l && n.label) {
                        groups.push(n)
                    } else if (n.kids.length) n.kids.forEach(k => shallow(k, l + 1)); else groups.push(n)
                }

                shallow(r.tree, 0)
            }
            if (groups.length < 2 || groups.some(g => !g.label) || new Set(groups.flatMap(g => g.indices)).size !== r.strokes.length) return null;
            const count = groups.reduce((s, g) => s + g.indices.length, 0);
            if (count !== r.strokes.length) return null;
            return {...r, groups: groups.map((g, i) => ({id: i, label: g.label, indices: g.indices, path: g.path}))};
        }

        const available = Object.keys(data).filter(c => record(c));
        return {data, record, makePuzzle, available};
    }

    const api = {create, parse, shuffle, CONTEXT, REFERENCE, CURATED, OPS};
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.CharPinEngine = api;
})(typeof globalThis === 'undefined' ? this : globalThis);

