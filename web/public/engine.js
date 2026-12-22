/**
 * 升级（拖拉机）规则引擎 —— 四人两副牌
 * 纯逻辑，不依赖小程序 API，可在 Node 中直接测试。
 *
 * 术语：
 *   seat  座位 0-3，team = seat % 2（0/2 一伙，1/3 一伙）
 *   ctx   { trumpSuit, levelRank }  trumpSuit: 'S'|'H'|'D'|'C'|'NT'
 */

var SUITS = ['S', 'H', 'D', 'C'];
var RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

var SUIT_TEXT = { S: '♠', H: '♥', D: '♦', C: '♣', J: '王', NT: '无主' };
var SUIT_NAME = { S: '黑桃', H: '红桃', D: '方块', C: '梅花', NT: '无主' };
var RANK_TEXT = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王' };

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function cardId(suit, rank, deck) {
    return suit + pad2(rank) + deck;
}

function parseCard(id) {
    return {
        id: id,
        suit: id.charAt(0),
        rank: parseInt(id.substr(1, 2), 10),
        deck: parseInt(id.charAt(3), 10),
    };
}

function buildDeck() {
    var deck = [];
    var s, r, d;
    for (var i = 0; i < SUITS.length; i++) {
        s = SUITS[i];
        for (var j = 0; j < RANKS.length; j++) {
            r = RANKS[j];
            for (d = 1; d <= 2; d++) {
                deck.push(cardId(s, r, d));
            }
        }
    }
    for (d = 1; d <= 2; d++) {
        deck.push(cardId('J', 16, d));
        deck.push(cardId('J', 17, d));
    }
    return deck;
}

function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = a[i];
        a[i] = a[j];
        a[j] = t;
    }
    return a;
}

function cardPoints(c) {
    if (c.rank === 5) return 5;
    if (c.rank === 10 || c.rank === 13) return 10;
    return 0;
}

function cardsPoints(ids) {
    var total = 0;
    for (var i = 0; i < ids.length; i++) total += cardPoints(parseCard(ids[i]));
    return total;
}

/* ---------------- 牌力 ---------------- */

function isJoker(c) {
    return c.suit === 'J';
}

function isTrump(c, ctx) {
    if (isJoker(c)) return true;
    if (c.rank === ctx.levelRank) return true;
    return ctx.trumpSuit !== 'NT' && c.suit === ctx.trumpSuit;
}

function groupOf(c, ctx) {
    return isTrump(c, ctx) ? 'T' : c.suit;
}

// 主牌内部序号（越大越强），副牌直接用点数
// 主牌花色内可排列的槽位数（2~A 去掉级牌）。级牌会把该点数从副牌序列里挖掉，
// 所以 7♠-9♠ 在 8 为级牌时是相邻的，2-3 也是相邻的——必须统一用压缩后的槽位判断连对。
function trumpSlotCount(ctx) {
    if (ctx.trumpSuit === 'NT') return 0;
    var n = 0;
    for (var r = 2; r <= 14; r++) {
        if (r !== ctx.levelRank) n++;
    }
    return n;
}

// 压缩槽位：越大越强；相邻槽位才构成连对。
// 主牌：副级牌 < 主花色级牌 < 小王 < 大王（无主时：级牌 < 小王 < 大王）
function slotOf(c, ctx) {
    if (!isTrump(c, ctx)) {
        var p = 0;
        for (var pr = 2; pr <= 14; pr++) {
            if (pr === ctx.levelRank) continue;
            if (pr === c.rank) return p;
            p++;
        }
        return p;
    }
    var n = trumpSlotCount(ctx);
    if (isJoker(c)) {
        if (ctx.trumpSuit === 'NT') return c.rank === 17 ? 2 : 1;
        return c.rank === 17 ? n + 3 : n + 2;
    }
    if (c.rank === ctx.levelRank) {
        if (ctx.trumpSuit === 'NT') return 0;
        return c.suit === ctx.trumpSuit ? n + 1 : n;
    }
    var i = 0;
    for (var r = 2; r <= 14; r++) {
        if (r === ctx.levelRank) continue;
        if (r === c.rank) return i;
        i++;
    }
    return i;
}

function strength(c, ctx) {
    if (c.rank === 17) return 1000;
    if (c.rank === 16) return 900;
    if (c.rank === ctx.levelRank) {
        if (ctx.trumpSuit === 'NT') return 800;
        return c.suit === ctx.trumpSuit ? 800 : 700;
    }
    if (ctx.trumpSuit !== 'NT' && c.suit === ctx.trumpSuit) return 600 + c.rank;
    return c.rank;
}

function cardText(c) {
    if (isJoker(c)) return c.rank === 17 ? '大王' : '小王';
    var rt = RANK_TEXT[c.rank] || String(c.rank);
    return SUIT_TEXT[c.suit] + rt;
}

function isRed(c) {
    return c.suit === 'H' || c.suit === 'D' || c.rank === 17;
}

// 手牌展示顺序：主牌在最左边；副牌按花色分块，花色之间红黑交替（♠黑 → ♥红 → ♣黑 → ♦红）
var SUIT_SEQ = ['S', 'H', 'C', 'D'];

function isRedSuit(s) {
    return s === 'H' || s === 'D';
}

// 把「手里实际有的花色」排成红黑交替的顺序：主花色是红 → 先黑；主花色是黑或无主 → 先红
function orderPresentSuits(present, trumpSuit) {
    var reds = [];
    var blacks = [];
    for (var i = 0; i < SUIT_SEQ.length; i++) {
        var s = SUIT_SEQ[i];
        if (present.indexOf(s) < 0) continue;
        if (isRedSuit(s)) reds.push(s);
        else blacks.push(s);
    }
    var startRed = trumpSuit === 'NT' || !isRedSuit(trumpSuit);
    var a = startRed ? reds : blacks;
    var b = startRed ? blacks : reds;
    var out = [];
    for (var ia = 0, ib = 0; ia < a.length || ib < b.length; ) {
        if (ia < a.length) out.push(a[ia++]);
        if (ib < b.length) out.push(b[ib++]);
    }
    return out;
}

// 手牌排序：主牌在最左边（按牌力降序）；副牌按花色分块、块与块红黑交替（缺门时自然顺延）；同花色点数降序
function sortHand(ids, ctx) {
    var levelSuits = [];
    var nonSuits = [];
    for (var i = 0; i < ids.length; i++) {
        var c = parseCard(ids[i]);
        if (c.suit === 'J') continue;
        if (c.rank === ctx.levelRank) {
            if (levelSuits.indexOf(c.suit) < 0) levelSuits.push(c.suit);
        } else if (!(ctx.trumpSuit !== 'NT' && c.suit === ctx.trumpSuit)) {
            if (nonSuits.indexOf(c.suit) < 0) nonSuits.push(c.suit);
        }
    }
    var seqLevel = orderPresentSuits(levelSuits, ctx.trumpSuit);
    var seqNon = orderPresentSuits(nonSuits, ctx.trumpSuit);
    return ids.slice().sort(function (a, b) {
        var ca = parseCard(a);
        var cb = parseCard(b);
        var ga = isTrump(ca, ctx) ? 0 : 1;
        var gb = isTrump(cb, ctx) ? 0 : 1;
        if (ga !== gb) return ga - gb;
        if (ga === 0) {
            var sa = strength(ca, ctx);
            var sb = strength(cb, ctx);
            if (sa !== sb) return sb - sa;
            // 同为副级牌（牌力相同）：按红黑交替的花色顺序排
            if (ca.rank === ctx.levelRank && cb.rank === ctx.levelRank && ca.suit !== cb.suit) {
                return seqLevel.indexOf(ca.suit) - seqLevel.indexOf(cb.suit);
            }
            return 0;
        }
        if (ca.suit !== cb.suit) return seqNon.indexOf(ca.suit) - seqNon.indexOf(cb.suit);
        return cb.rank - ca.rank;
    });
}

/* ---------------- 牌型 ---------------- */

function pairKey(c) {
    return c.suit + '-' + c.rank;
}

// 一组同门牌里的所有「对子」（两张完全相同的牌才算一对），按压缩槽位升序
function pairSlotsOf(cards, ctx) {
    var bucket = {};
    for (var i = 0; i < cards.length; i++) {
        var k = pairKey(cards[i]);
        (bucket[k] = bucket[k] || { card: cards[i], n: 0 }).n++;
    }
    var out = [];
    for (var key in bucket) {
        if (bucket[key].n >= 2) {
            out.push({ slot: slotOf(bucket[key].card, ctx), strength: strength(bucket[key].card, ctx) });
        }
    }
    out.sort(function (a, b) {
        return a.slot - b.slot;
    });
    return out;
}

// 把连续的对子槽位切成若干段；一段长度为 3 表示三连对
function runsOfSlots(slots) {
    var runs = [];
    var cur = [];
    for (var i = 0; i < slots.length; i++) {
        if (cur.length && slots[i].slot - cur[cur.length - 1].slot === 1) cur.push(slots[i]);
        else {
            if (cur.length) runs.push(cur);
            cur = [slots[i]];
        }
    }
    if (cur.length) runs.push(cur);
    return runs;
}

// 每个长度的连对段里能取出多少个 n 连对（长段可拆成多个短窗口）
function runLengthCounts(runs) {
    var counts = {};
    for (var i = 0; i < runs.length; i++) {
        var len = runs[i].length;
        for (var n = 2; n <= len; n++) counts[n] = (counts[n] || 0) + (len - n + 1);
    }
    return counts;
}

// 一个牌型里最大的 unit 含几对：单张 0、对子 1、连对 n。用于抠底倍数与甩牌比较
function largestUnitPairs(pattern) {
    if (!pattern) return 0;
    if (pattern.type === 'pair') return 1;
    if (pattern.type === 'tractor') return pattern.pairCount || 0;
    if (pattern.type === 'throw') {
        var max = 0;
        for (var i = 0; i < pattern.components.length; i++) {
            max = Math.max(max, pattern.components[i].pairCount || 0);
        }
        return max;
    }
    return 0;
}

/**
 * 分析一手同花色组的牌。
 * 返回 { type, group, size, pairCount, strength, components }
 *   type: 'single' | 'pair' | 'tractor' | 'throw'
 */
function analyze(ids, ctx) {
    var cards = ids.map(parseCard);
    if (!cards.length) return null;
    var group = groupOf(cards[0], ctx);
    for (var i = 1; i < cards.length; i++) {
        if (groupOf(cards[i], ctx) !== group) return null; // 非同组，非法领出
    }

    var bucket = {};
    for (i = 0; i < cards.length; i++) {
        var k = pairKey(cards[i]);
        bucket[k] = (bucket[k] || 0) + 1;
    }
    var pairs = [];
    var singles = [];
    for (k in bucket) {
        if (bucket[k] >= 2) pairs.push(k);
        else singles.push(k);
    }

    var pairCards = pairs.map(function (key) {
        var parts = key.split('-');
        return { suit: parts[0], rank: parseInt(parts[1], 10) };
    });
    pairCards.sort(function (a, b) {
        return slotOf(a, ctx) - slotOf(b, ctx);
    });

    var topStrength = 0;
    for (i = 0; i < cards.length; i++) {
        topStrength = Math.max(topStrength, strength(cards[i], ctx));
    }

    if (cards.length === 1) {
        return {
            type: 'single', group: group, size: 1, pairCount: 0, strength: topStrength,
            components: null, largestUnitPairs: 0, runCounts: {},
        };
    }
    if (cards.length === 2 && pairs.length === 1) {
        return {
            type: 'pair', group: group, size: 2, pairCount: 1, strength: topStrength,
            components: null, largestUnitPairs: 1, runCounts: {},
        };
    }
    // 拖拉机：全部成对且序号连续
    if (pairs.length === cards.length / 2 && pairs.length >= 2) {
        var ok = true;
        for (i = 1; i < pairCards.length; i++) {
            if (slotOf(pairCards[i], ctx) - slotOf(pairCards[i - 1], ctx) !== 1) {
                ok = false;
                break;
            }
        }
        if (ok) {
            return {
                type: 'tractor',
                group: group,
                size: cards.length,
                pairCount: pairs.length,
                strength: topStrength,
                components: null,
                largestUnitPairs: pairs.length,
                runCounts: runLengthCounts([pairCards]),
            };
        }
    }
    // 甩牌：拆成组件
    var comps = [];
    var run = [];
    for (i = 0; i < pairCards.length; i++) {
        if (run.length && slotOf(pairCards[i], ctx) - slotOf(run[run.length - 1], ctx) === 1) {
            run.push(pairCards[i]);
        } else {
            if (run.length) comps.push(run);
            run = [pairCards[i]];
        }
    }
    if (run.length) comps.push(run);

    var components = [];
    var pairCount = 0;
    for (i = 0; i < comps.length; i++) {
        var r0 = comps[i];
        pairCount += r0.length;
        components.push({
            type: r0.length === 1 ? 'pair' : 'tractor',
            group: group,
            size: r0.length * 2,
            pairCount: r0.length,
            strength: strength(r0[r0.length - 1], ctx),
        });
    }
    for (i = 0; i < singles.length; i++) {
        var parts = singles[i].split('-');
        components.push({
            type: 'single',
            group: group,
            size: 1,
            pairCount: 0,
            strength: strength({ suit: parts[0], rank: parseInt(parts[1], 10) }, ctx),
        });
    }

    return {
        type: 'throw',
        group: group,
        size: cards.length,
        pairCount: pairCount,
        strength: topStrength,
        components: components,
        largestUnitPairs: largestUnitPairsFromComponents(components),
        runCounts: runLengthCounts(comps),
    };
}

function largestUnitPairsFromComponents(components) {
    var max = 0;
    for (var i = 0; i < components.length; i++) max = Math.max(max, components[i].pairCount || 0);
    return max;
}

// 把甩牌拆成带原始牌 id 的组件（单张 / 对子 / 连对拖拉机），与 analyze 的 throw 组件划分一致
function throwComponents(ids, ctx) {
    var byKey = {};
    var cards = ids.map(parseCard);
    for (var i = 0; i < cards.length; i++) {
        var k = pairKey(cards[i]);
        (byKey[k] = byKey[k] || []).push(ids[i]);
    }
    var pairCards = [];
    var singles = [];
    for (k in byKey) {
        if (byKey[k].length >= 2) {
            var parts = k.split('-');
            pairCards.push({ suit: parts[0], rank: parseInt(parts[1], 10), key: k });
        } else singles.push(k);
    }
    pairCards.sort(function (a, b) { return slotOf(a, ctx) - slotOf(b, ctx); });
    var runs = [];
    var run = [];
    for (i = 0; i < pairCards.length; i++) {
        if (run.length && slotOf(pairCards[i], ctx) - slotOf(run[run.length - 1], ctx) === 1) run.push(pairCards[i]);
        else { if (run.length) runs.push(run); run = [pairCards[i]]; }
    }
    if (run.length) runs.push(run);
    var comps = [];
    for (i = 0; i < runs.length; i++) {
        var r0 = runs[i];
        var cids = [];
        for (var j = 0; j < r0.length; j++) cids = cids.concat(byKey[r0[j].key]);
        comps.push({
            type: r0.length === 1 ? 'pair' : 'tractor',
            group: groupOf(parseCard(cids[0]), ctx),
            size: cids.length,
            pairCount: r0.length,
            strength: strength(r0[r0.length - 1], ctx),
            cards: cids,
        });
    }
    for (i = 0; i < singles.length; i++) {
        var sp = singles[i].split('-');
        var sc = { suit: sp[0], rank: parseInt(sp[1], 10) };
        comps.push({
            type: 'single',
            group: groupOf(sc, ctx),
            size: 1,
            pairCount: 0,
            strength: strength(sc, ctx),
            cards: byKey[singles[i]].slice(),
        });
    }
    return comps;
}

// 甩牌失败方案：返回基准玩家、被管住的组件张数、罚分、以及强制改出的最小被管组件；甩牌成功返回 null。
// 每个组件独立判断：若有某位其他玩家手里有「同门、同结构、更大」的牌能压住，即被管住；
// 单张压单张、对子压整对、连对压整段连对，主牌将吃副牌不算管住；同一对牌可管住多个组件。
// 取单个玩家能管住最多张数为基准；强制改出其中最小的被管组件（单张 < 对子 < 连对，同级比点数）。
function throwFailPlan(ids, hands, seat, ctx) {
    var pat = analyze(ids, ctx);
    if (!pat || pat.type !== 'throw') return null;
    var comps = throwComponents(ids, ctx);
    var best = null;
    for (var i = 0; i < hands.length; i++) {
        if (i === seat) continue;
        var hand = hands[i] || [];
        var cnt = 0;
        var beaten = [];
        for (var j = 0; j < comps.length; j++) {
            if (handCanBeat(hand, comps[j], ctx)) {
                cnt += comps[j].size;
                beaten.push(comps[j]);
            }
        }
        if (!best || cnt > best.cnt) best = { seat: i, cnt: cnt, beaten: beaten };
    }
    if (!best || best.cnt <= 0) return null;
    var forced = best.beaten.slice().sort(function (a, b) {
        if (a.pairCount !== b.pairCount) return a.pairCount - b.pairCount;
        return a.strength - b.strength;
    })[0];
    return {
        penaltyCount: best.cnt,
        penaltyPoints: best.cnt * 10,
        basisSeat: best.seat,
        forcedIds: forced.cards.slice(),
        thrownIds: ids.slice(),
    };
}

// 甩牌失败罚分（被管住的张数，取单个玩家最大值）
function throwPenaltyCount(ids, hands, seat, ctx) {
    var plan = throwFailPlan(ids, hands, seat, ctx);
    return plan ? plan.penaltyCount : 0;
}

// 判断某手牌是否含能压过 comp 的同组牌型（同门、同结构、更大）
function handCanBeat(hand, comp, ctx) {
    var cards = hand.map(parseCard).filter(function (c) {
        return groupOf(c, ctx) === comp.group;
    });
    if (!cards.length) return false;

    if (comp.type === 'single') {
        for (var i = 0; i < cards.length; i++) {
            if (strength(cards[i], ctx) > comp.strength) return true;
        }
        return false;
    }

    var bucket = {};
    for (i = 0; i < cards.length; i++) {
        var k = pairKey(cards[i]);
        (bucket[k] = bucket[k] || []).push(cards[i]);
    }
    var pairs = [];
    for (k in bucket) {
        if (bucket[k].length >= 2) pairs.push(bucket[k][0]);
    }
    if (comp.type === 'pair') {
        for (i = 0; i < pairs.length; i++) {
            if (strength(pairs[i], ctx) > comp.strength) return true;
        }
        return false;
    }
    // 拖拉机
    pairs.sort(function (a, b) {
        return slotOf(a, ctx) - slotOf(b, ctx);
    });
    var need = comp.pairCount;
    for (i = 0; i + need <= pairs.length; i++) {
        var ok = true;
        for (var j = 1; j < need; j++) {
            if (slotOf(pairs[i + j], ctx) - slotOf(pairs[i + j - 1], ctx) !== 1) {
                ok = false;
                break;
            }
        }
        if (ok && strength(pairs[i + need - 1], ctx) > comp.strength) return true;
    }
    return false;
}

function countPairsInGroup(hand, group, ctx) {
    var bucket = {};
    for (var i = 0; i < hand.length; i++) {
        var c = parseCard(hand[i]);
        if (groupOf(c, ctx) !== group) continue;
        var k = pairKey(c);
        bucket[k] = (bucket[k] || 0) + 1;
    }
    var n = 0;
    for (var k2 in bucket) {
        n += Math.floor(bucket[k2] / 2);
    }
    return n;
}

// 跟牌结构目标（PDF 4.3）：在必须跟出的张数内，尽量跟出与领出相同的对数与连对段
function followTargets(hand, trick, ctx, maxCards) {
    var cards = [];
    for (var i = 0; i < hand.length; i++) {
        var c = parseCard(hand[i]);
        if (groupOf(c, ctx) === trick.group) cards.push(c);
    }
    var pairs = pairSlotsOf(cards, ctx);
    var handRuns = runLengthCounts(runsOfSlots(pairs));
    var pairTarget = Math.min(trick.pairCount || 0, pairs.length, Math.floor((maxCards || 0) / 2));
    var leadRuns = trick.runCounts;
    if (!leadRuns && trick.plays && trick.plays.length && trick.plays[0].cards) {
        var pat = analyze(trick.plays[0].cards, ctx);
        leadRuns = pat && pat.runCounts;
    }
    var runTarget = {};
    leadRuns = leadRuns || {};
    for (var n in leadRuns) {
        if (handRuns[n]) runTarget[n] = Math.min(leadRuns[n], handRuns[n]);
    }
    return { pairs: pairTarget, runs: runTarget };
}

/* ---------------- 出牌校验 ---------------- */

/**
 * 校验一次出牌。
 * @param hand  该玩家当前手牌 id 数组
 * @param ids   本次出的牌
 * @param trick 当前墩信息（null 表示领出）
 * @param hands 四家手牌（领出甩牌时需要）
 * @param seat  出牌座位
 * @returns { ok, message }
 */
function validatePlay(hand, ids, trick, hands, seat, ctx) {
    if (!ids || !ids.length) return { ok: false, message: '请先选牌' };
    var i, j;
    for (i = 0; i < ids.length; i++) {
        if (hand.indexOf(ids[i]) < 0) return { ok: false, message: '手牌中没有这张牌' };
        for (j = i + 1; j < ids.length; j++) {
            if (ids[i] === ids[j]) return { ok: false, message: '有重复的牌' };
        }
    }

    if (!trick) {
        var pat = analyze(ids, ctx);
        if (!pat) return { ok: false, message: '同一手牌必须是同一花色（主牌算一门）' };
        // 任何人都可以甩牌；被管住则「甩牌失败」，收回全部甩牌并强制改出最小被管组件，另罚分
        var throwPenalty = 0;
        var throwFail = null;
        if (pat.type === 'throw') {
            throwFail = throwFailPlan(ids, hands, seat, ctx);
            if (throwFail) throwPenalty = throwFail.penaltyCount;
        }
        return { ok: true, pattern: pat, throwPenalty: throwPenalty, throwFail: throwFail };
    }

    if (ids.length !== trick.size) {
        return { ok: false, message: '需要出 ' + trick.size + ' 张牌' };
    }
    var ledGroup = trick.group;
    var mine = ids.map(parseCard);
    var same = 0;
    for (i = 0; i < mine.length; i++) {
        if (groupOf(mine[i], ctx) === ledGroup) same++;
    }
    var avail = 0;
    for (i = 0; i < hand.length; i++) {
        if (groupOf(parseCard(hand[i]), ctx) === ledGroup) avail++;
    }
    var required = Math.min(avail, trick.size);
    if (same < required) {
        return { ok: false, message: '必须跟出 ' + required + ' 张' + (ledGroup === 'T' ? '主牌' : SUIT_TEXT[ledGroup]) };
    }
    // 结构约束：PDF 4.3，先跟对子，有连对必须跟连对，不能用散对代替
    if (trick.pairCount > 0) {
        var target = followTargets(hand, trick, ctx, required);
        var mineGroup = mine.filter(function (c) {
            return groupOf(c, ctx) === ledGroup;
        });
        var mineSlots = pairSlotsOf(mineGroup, ctx);
        if (mineSlots.length < target.pairs) {
            return { ok: false, message: '手中有对子，必须跟出 ' + target.pairs + ' 对' };
        }
        var mineRuns = runLengthCounts(runsOfSlots(mineSlots));
        for (var rn in target.runs) {
            if ((mineRuns[rn] || 0) < target.runs[rn]) {
                return { ok: false, message: '手中有连对，必须跟出 ' + rn + ' 连对' };
            }
        }
    }
    return { ok: true };
}

// 选牌过程中的合法性预检：当前已选牌能否补成一手合法出牌
// 用于前端限制「只能选中规则允许的牌」，同时保证任何时候都能取消选中
function selectionFeasible(hand, selected, trick, ctx) {
    if (!selected || !selected.length) return { ok: true };
    var i;
    for (i = 0; i < selected.length; i++) {
        if (hand.indexOf(selected[i]) < 0) return { ok: false, message: '手牌中没有这张牌' };
    }
    if (!trick) {
        var pat = analyze(selected, ctx);
        if (!pat) return { ok: false, message: '同一手牌必须是同一花色（主牌算一门）' };
        return { ok: true };
    }
    var size = trick.size;
    if (selected.length > size) return { ok: false, message: '最多出 ' + size + ' 张' };
    var ledGroup = trick.group;
    var slots = size - selected.length;
    var selGroup = 0;
    var availLed = 0;
    for (i = 0; i < hand.length; i++) {
        if (groupOf(parseCard(hand[i]), ctx) === ledGroup) availLed++;
    }
    for (i = 0; i < selected.length; i++) {
        if (groupOf(parseCard(selected[i]), ctx) === ledGroup) selGroup++;
    }
    var needGroup = Math.min(availLed, size);
    var remLed = availLed - selGroup;
    if (selGroup + Math.min(remLed, slots) < needGroup) {
        return {
            ok: false,
            message: '必须跟出 ' + needGroup + ' 张' + (ledGroup === 'T' ? '主牌' : SUIT_TEXT[ledGroup]),
        };
    }
    if (trick.pairCount > 0) {
        var needPairs = Math.min(trick.pairCount, countPairsInGroup(hand, ledGroup, ctx));
        var selPairs = countPairsInGroup(selected, ledGroup, ctx);
        if (selPairs < needPairs) {
            var stat = {};
            for (i = 0; i < hand.length; i++) {
                var c = parseCard(hand[i]);
                if (groupOf(c, ctx) !== ledGroup) continue;
                var k = pairKey(c);
                if (!stat[k]) stat[k] = { s: 0, r: 0 };
                if (selected.indexOf(hand[i]) >= 0) stat[k].s++;
                else stat[k].r++;
            }
            var costs = [];
            for (var key in stat) {
                var st = stat[key];
                var maxExtra = Math.floor((st.s + st.r) / 2) - Math.floor(st.s / 2);
                for (var e = 0; e < maxExtra; e++) {
                    costs.push(e === 0 && st.s % 2 === 1 ? 1 : 2);
                }
            }
            costs.sort(function (a, b) {
                return a - b;
            });
            var needAdd = needPairs - selPairs;
            if (costs.length < needAdd) {
                return { ok: false, message: '手中有对子，必须跟出 ' + needPairs + ' 对' };
            }
            var cost = 0;
            for (i = 0; i < needAdd; i++) cost += costs[i];
            if (cost > slots) {
                return { ok: false, message: '手中有对子，必须跟出 ' + needPairs + ' 对' };
            }
        }
    }
    return { ok: true };
}

/* ---------------- 墩 ---------------- */

// 甩牌/将吃的结构匹配（PDF 4.4）：张数相同、对数不少于领出、每个长度的连对段不少于领出
function matchesThrowStructure(cards, trick, ctx) {
    var needPairs = trick.pairCount || 0;
    var slots = pairSlotsOf(cards, ctx);
    if (slots.length < needPairs) return false;
    var needRuns = trick.runCounts;
    if (!needRuns && trick.plays && trick.plays.length && trick.plays[0].cards) {
        var leadPat = analyze(trick.plays[0].cards, ctx);
        needRuns = leadPat && leadPat.runCounts;
    }
    needRuns = needRuns || {};
    var gotCounts = runLengthCounts(runsOfSlots(slots));
    for (var n in needRuns) {
        if ((gotCounts[n] || 0) < needRuns[n]) return false;
    }
    return true;
}

// 取一组同组牌里符合本墩牌型的最强牌力；不符合该牌型（如用两张单张跟对子）返回 0
function bestPatternStrength(cards, trick, ctx) {
    if (!cards.length) return 0;
    var type =
        trick.type ||
        (trick.pairCount > 1 ? 'tractor' : trick.pairCount === 1 ? 'pair' : trick.size > 1 ? 'throw' : 'single');
    var i, m;
    if (type === 'single') {
        m = 0;
        for (i = 0; i < cards.length; i++) m = Math.max(m, strength(cards[i], ctx));
        return m;
    }
    var slots = pairSlotsOf(cards, ctx);
    if (!slots.length) return 0;
    if (type === 'pair') {
        m = 0;
        for (i = 0; i < slots.length; i++) m = Math.max(m, slots[i].strength);
        return m;
    }
    var runs = runsOfSlots(slots);
    if (type === 'tractor') {
        var need = trick.pairCount || 2;
        m = 0;
        for (i = 0; i < runs.length; i++) {
            if (runs[i].length >= need) m = Math.max(m, runs[i][need - 1].strength);
        }
        return m;
    }
    // 甩牌：结构必须能盖住领出的组合；再按领出组合里最长的 unit 比大小
    if (!matchesThrowStructure(cards, trick, ctx)) return 0;
    var unit = trick.largestUnitPairs || 0;
    if (!unit || unit === 1) {
        m = 0;
        if (!unit) {
            for (i = 0; i < cards.length; i++) m = Math.max(m, strength(cards[i], ctx));
        } else {
            for (i = 0; i < slots.length; i++) m = Math.max(m, slots[i].strength);
        }
        return m;
    }
    m = 0;
    for (i = 0; i < runs.length; i++) {
        if (runs[i].length >= unit) m = Math.max(m, runs[i][unit - 1].strength);
    }
    return m;
}

// 一手牌相对本墩的牌力：主牌（将吃）> 领出花色；同档内按牌型（单/对/拖拉机）与点数比较
function playScore(play, trick, ctx) {
    var cards = play.cards.map(parseCard);
    var led = trick.group;
    if (led === 'T') {
        return bestPatternStrength(
            cards.filter(function (c) {
                return isTrump(c, ctx);
            }),
            trick,
            ctx
        );
    }
    var trumps = cards.filter(function (c) {
        return isTrump(c, ctx);
    });
    if (trumps.length) {
        var ts = bestPatternStrength(trumps, trick, ctx);
        if (ts > 0) return 10000 + ts;
    }
    var same = cards.filter(function (c) {
        return !isTrump(c, ctx) && c.suit === led;
    });
    return bestPatternStrength(same, trick, ctx);
}

function trickWinner(trick, ctx) {
    var bestSeat = trick.leadSeat;
    var bestScore = -1;
    for (var i = 0; i < trick.plays.length; i++) {
        var sc = playScore(trick.plays[i], trick, ctx);
        if (sc > bestScore) {
            bestScore = sc;
            bestSeat = trick.plays[i].seat;
        }
    }
    return bestSeat;
}

/* ---------------- 局状态 ---------------- */

var LEVEL_TEXT = ['', '', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function teamOf(seat) {
    return seat % 2;
}

function levelText(lv) {
    return LEVEL_TEXT[lv] || String(lv);
}

function createGame(roomMeta) {
    var game = {
        round: 1,
        levels: [2, 2],
        bankerSeat: null,
        phase: 'bidding',
        trumpSuit: null,
        levelRank: 2,
        hands: [[], [], [], []],
        kitty: [],
        kittyCount: 0,
        bid: { best: null, acted: [] },
        trick: null,
        turn: 0,
        collected: [0, 0],
        penaltyTotal: 0,
        history: [],
        result: null,
        winnerTeam: null,
        log: [],
    };
    if (roomMeta) {
        for (var k in roomMeta) game[k] = roomMeta[k];
    }
    return game;
}

function pushLog(game, text) {
    game.log.unshift({ t: Date.now(), text: text });
    if (game.log.length > 40) game.log.pop();
}

function dealRound(game) {
    var deck = shuffle(buildDeck());
    game.hands = [[], [], [], []];
    for (var i = 0; i < 100; i++) {
        game.hands[i % 4].push(deck[i]);
    }
    game.kitty = deck.slice(100);
    game.kittyCount = 8;
    game.levelRank = game.levels[game.bankerSeat === null ? 0 : teamOf(game.bankerSeat)];
    game.trumpSuit = null;
    game.bid = { best: null, acted: [] };
    game.trick = null;
    game.collected = [0, 0];
    game.penaltyTotal = 0;
    game.history = [];
    game.result = null;
    game.lastTrickWinner = null;
    game.phase = 'bidding';
    game.turn = game.bankerSeat === null ? 0 : game.bankerSeat;
    pushLog(game, '第 ' + game.round + ' 局开始，打 ' + levelText(game.levelRank));
    return game;
}

// 可选的亮主方式
function bidOptions(hand, ctx) {
    var opts = [];
    var bySuit = {};
    var jokerS = [];
    var jokerB = [];
    for (var i = 0; i < hand.length; i++) {
        var c = parseCard(hand[i]);
        if (c.rank === 16) jokerS.push(c.id);
        if (c.rank === 17) jokerB.push(c.id);
        if (c.rank === ctx.levelRank) {
            if (!bySuit[c.suit]) bySuit[c.suit] = [];
            bySuit[c.suit].push(c.id);
        }
    }
    for (var s in bySuit) {
        if (bySuit[s].length >= 1) {
            opts.push({
                priority: 1,
                suit: s,
                cards: [bySuit[s][0]],
                label: '亮 ' + SUIT_TEXT[s] + '（单张级牌）',
            });
        }
        if (bySuit[s].length >= 2) {
            opts.push({
                priority: 2,
                suit: s,
                cards: bySuit[s].slice(0, 2),
                label: '反主 ' + SUIT_TEXT[s] + '（一对级牌）',
            });
        }
    }
    if (jokerS.length >= 2) opts.push({ priority: 3, suit: 'NT', cards: jokerS.slice(0, 2), label: '亮无主（一对小王）' });
    if (jokerB.length >= 2) opts.push({ priority: 4, suit: 'NT', cards: jokerB.slice(0, 2), label: '反无主（一对大王）' });
    return opts;
}

function applyBid(game, seat, option) {
    if (game.phase !== 'bidding') return { ok: false, message: '现在不是亮主阶段' };
    var best = game.bid.best;
    if (option) {
        if (best && seat === best.seat) {
            // PDF 3.5.5：不能自己反自己；只能把原先的花色由单张加强为对子
            if (option.suit !== best.suit || option.priority <= best.priority) {
                return { ok: false, message: '不能自己反自己，只能加强原花色' };
            }
        } else if (best && option.priority <= best.priority) {
            return { ok: false, message: '力度不够，无法反主' };
        }
        game.bid.best = {
            priority: option.priority,
            suit: option.suit,
            seat: seat,
            label: option.label,
            cards: (option.cards || []).slice(),
        };
        game.trumpSuit = option.suit;
        pushLog(game, seatName(game, seat) + ' ' + option.label);
    }
    // 先「不亮」的人后来仍可反主（PDF：发牌期间随时可亮/反），这里只记录是否表过态
    if (game.bid.acted.indexOf(seat) < 0) game.bid.acted.push(seat);
    if (game.bid.acted.length >= 4) finishBidding(game);
    return { ok: true };
}

function finishBidding(game) {
    if (game.bid.best) {
        game.trumpSuit = game.bid.best.suit;
        if (game.bankerSeat === null) game.bankerSeat = game.bid.best.seat;
    } else {
        game.trumpSuit = 'NT';
        if (game.bankerSeat === null) game.bankerSeat = 0;
    }
    game.phase = 'bury';
    game.turn = game.bankerSeat;
    // 庄家拿底牌
    game.hands[game.bankerSeat] = game.hands[game.bankerSeat].concat(game.kitty);
    game.kittyCount = 0;
    pushLog(
        game,
        seatName(game, game.bankerSeat) +
            ' 做庄，主牌 ' +
            (game.trumpSuit === 'NT' ? '无主' : SUIT_NAME[game.trumpSuit])
    );
}

function applyBury(game, seat, ids) {
    if (game.phase !== 'bury') return { ok: false, message: '现在不是埋底阶段' };
    if (seat !== game.bankerSeat) return { ok: false, message: '只有庄家可以埋底' };
    if (!ids || ids.length !== 8) return { ok: false, message: '需要扣 8 张底牌' };
    var hand = game.hands[seat];
    for (var i = 0; i < ids.length; i++) {
        if (hand.indexOf(ids[i]) < 0) return { ok: false, message: '手牌中没有这张牌' };
    }
    game.kitty = ids.slice();
    game.hands[seat] = hand.filter(function (id) {
        return ids.indexOf(id) < 0;
    });
    game.phase = 'play';
    game.turn = game.bankerSeat;
    game.trick = null;
    pushLog(game, '庄家已扣底，开始出牌');
    return { ok: true };
}

function applyPlay(game, seat, ids) {
    if (game.phase !== 'play') return { ok: false, message: '现在不能出牌' };
    if (game.trick && game.trick.done) return { ok: false, message: '等待进入下一墩' };
    if (seat !== game.turn) return { ok: false, message: '还没轮到你' };
    var ctx = { trumpSuit: game.trumpSuit, levelRank: game.levelRank };
    var check = validatePlay(game.hands[seat], ids, game.trick, game.hands, seat, ctx);
    if (!check.ok) return check;

    // 甩牌失败：收回全部甩出的牌，强制改出被管住的最小组件；罚分在收墩时结算
    var fail = check.throwFail;
    var playIds = fail ? fail.forcedIds : ids;
    var pat = fail ? analyze(playIds, ctx) : check.pattern;
    game.hands[seat] = game.hands[seat].filter(function (id) {
        return playIds.indexOf(id) < 0;
    });
    if (fail) {
        pushLog(
            game,
            seatName(game, seat) +
                ' 甩牌失败，收回 ' +
                fail.thrownIds.length +
                ' 张，强制出 ' +
                playIds.map(function (id) { return displayCard(id, ctx); }).join(' ') +
                '，罚 ' +
                fail.penaltyPoints +
                ' 分'
        );
    }

    if (!game.trick) {
        game.trick = {
            leadSeat: seat,
            group: pat.group,
            size: pat.size,
            pairCount: pat.pairCount,
            type: pat.type,
            largestUnitPairs: pat.largestUnitPairs || 0,
            runCounts: pat.runCounts || {},
            throwPenalty: fail ? fail.penaltyCount : 0,
            throwFail: fail
                ? {
                      seat: seat,
                      thrownIds: fail.thrownIds.slice(),
                      forcedIds: fail.forcedIds.slice(),
                      penaltyCount: fail.penaltyCount,
                      penaltyPoints: fail.penaltyPoints,
                  }
                : null,
            plays: [],
        };
    }
    game.trick.plays.push({ seat: seat, cards: playIds.slice() });

    if (game.trick.plays.length === 4) {
        resolveTrick(game);
    } else {
        game.turn = (seat + 1) % 4;
    }
    return { ok: true, throwFail: fail || null, playedIds: playIds.slice() };
}

function resolveTrick(game) {
    var ctx = { trumpSuit: game.trumpSuit, levelRank: game.levelRank };
    var winner = trickWinner(game.trick, ctx);
    var pts = 0;
    for (var i = 0; i < game.trick.plays.length; i++) {
        pts += cardsPoints(game.trick.plays[i].cards);
    }
    // 只有闲家（非庄家方）抓到的分才计分；庄家及队友抓到的分不得分
    var wTeam = teamOf(winner);
    if (game.bankerSeat === null || game.bankerSeat === undefined || wTeam !== teamOf(game.bankerSeat)) {
        game.collected[wTeam] += pts;
    }
    game.trick.done = true;
    game.trick.winner = winner;
    game.trick.points = pts;
    game.lastTrickWinner = winner;

    // 甩牌失败罚分：被管住几张就罚几十，闲家甩牌失败从闲家分里扣，庄家方甩牌失败则闲家得分
    var penaltyCount = game.trick.throwPenalty || 0;
    var penaltyPoints = penaltyCount * 10;
    game.trick.penaltyCount = penaltyCount;
    game.trick.penaltyPoints = penaltyPoints;
    if (penaltyPoints) {
        var bankerTeam = game.bankerSeat === null || game.bankerSeat === undefined ? null : teamOf(game.bankerSeat);
        var defenderTeam = bankerTeam === null ? 1 - teamOf(game.trick.leadSeat) : 1 - bankerTeam;
        var sign = teamOf(game.trick.leadSeat) === defenderTeam ? -1 : 1;
        game.collected[defenderTeam] += sign * penaltyPoints;
        game.penaltyTotal = (game.penaltyTotal || 0) + sign * penaltyPoints;
    }

    game.history.push({
        lead: game.trick.leadSeat,
        winner: winner,
        points: pts,
        largestUnitPairs: game.trick.largestUnitPairs || 0,
        penaltyCount: penaltyCount,
        penaltyPoints: penaltyPoints,
        plays: game.trick.plays.slice(),
    });
    game.turn = winner;
    return winner;
}

// 收墩展示完毕后清台；最后一墩直接结算
function advanceTrick(game) {
    if (!game.trick || !game.trick.done) return { ok: false, message: '这一墩还没打完' };
    var isLast = game.hands[0].length === 0;
    game.trick = null;
    game.turn = game.lastTrickWinner;
    if (isLast) {
        settle(game);
    }
    return { ok: true };
}

// 抠底倍数（PDF 3.8）：按最后一墩领出牌型里「最大 unit」含几对，倍数 = 2^(n+1)
// 单张×2、对子×4、两连对×8、三连对×16…；甩牌里两个散对仍只按单对×4（不是×8）
function kittyMultiplier(cards, ctx, largestPairs) {
    var pairs = typeof largestPairs === 'number'
        ? largestPairs
        : largestUnitPairs(analyze(cards || [], ctx));
    return Math.pow(2, (pairs || 0) + 1);
}

function settle(game) {
    var ctx = { trumpSuit: game.trumpSuit, levelRank: game.levelRank };
    var bankerTeam = teamOf(game.bankerSeat);
    var defenderTeam = 1 - bankerTeam;
    // grabbed 是闲家实际抓到的分牌（不含甩牌罚分）；penaltyTotal 单独记账，正负表示闲家被罚/受益
    var penaltyTotal = game.penaltyTotal || 0;
    var grabbed = game.collected[defenderTeam] - penaltyTotal;
    var kittyPts = cardsPoints(game.kitty);
    var lastWinnerTeam = teamOf(game.lastTrickWinner);

    // 抠底：末墩被闲家赢走 → 底牌分按牌型翻倍后全部算给闲家；被庄家赢走 → 底牌分归庄家，闲家不得
    var kittyMult = 1;
    var kittyBonus = 0;
    if (lastWinnerTeam === defenderTeam) {
        var lastTrick = game.history && game.history.length ? game.history[game.history.length - 1] : null;
        var largestPairs = lastTrick && typeof lastTrick.largestUnitPairs === 'number'
            ? lastTrick.largestUnitPairs
            : null;
        kittyMult = kittyMultiplier(null, ctx, largestPairs);
        kittyBonus = kittyPts * kittyMult;
    }

    var S = grabbed + kittyBonus + penaltyTotal;
    var upTeam;
    var upCount;
    if (S < 80) {
        // 庄家方守庄成功：闲家 0 分升 3 级，1~35 分升 2 级，40~75 分升 1 级
        upTeam = bankerTeam;
        upCount = S === 0 ? 3 : S < 40 ? 2 : 1;
    } else {
        // 闲家上台（换庄）：80 分只上台不升级，每多 40 分升 1 级（不封顶；到 A 时仍不能跳过）
        upTeam = defenderTeam;
        upCount = Math.floor((S - 80) / 40);
    }

    var levelBefore = game.levels[upTeam];
    var gameOver = false;
    // 打 A 过 A：只有正在打 A 的庄家方守庄成功才算过 A；闲家上台只是换庄，下局打 A 赢下才算
    if (game.levelRank >= 14 && upTeam === bankerTeam) {
        gameOver = true;
        game.levels[upTeam] = 14;
    } else {
        game.levels[upTeam] = Math.min(14, levelBefore + upCount);
    }

    game.phase = 'result';
    game.result = {
        bankerSeat: game.bankerSeat,
        bankerTeam: bankerTeam,
        defenderPoints: S,
        grabbed: grabbed,
        penaltyTotal: penaltyTotal,
        collected: game.collected.slice(),
        kittyPoints: kittyPts,
        kittyMult: kittyMult,
        kittyBonus: kittyBonus,
        upTeam: upTeam,
        upCount: upCount,
        levelBefore: levelBefore,
        levelAfter: game.levels[upTeam],
        gameOver: gameOver,
        winnerTeam: gameOver ? upTeam : null,
    };
    game.winnerTeam = gameOver ? upTeam : null;
    var desc;
    if (gameOver) desc = '庄家方打 A 成功，整局获胜';
    else if (upTeam === bankerTeam) desc = '庄家方守庄成功，升 ' + upCount + ' 级';
    else desc = upCount > 0 ? '闲家方上台，升 ' + upCount + ' 级' : '闲家方上台（换庄），不升级';
    pushLog(
        game,
        '本局结束：闲家得 ' +
            S +
            ' 分' +
            (penaltyTotal ? '（甩牌罚分 ' + (penaltyTotal > 0 ? '+' : '') + penaltyTotal + '）' : '') +
            (kittyBonus > 0 ? '（抠底 +' + kittyBonus + '）' : '') +
            '，' +
            desc
    );
    return game.result;
}

function nextRound(game) {
    if (!game.result) return game;
    var r = game.result;
    if (r.gameOver) {
        game.phase = 'gameover';
        return game;
    }
    game.round += 1;
    if (r.upTeam !== r.bankerTeam) {
        // PDF 3.6.1：闲家上台 → 庄家传给原庄家的右手下家（出牌顺序的下一位）
        game.bankerSeat = (r.bankerSeat + 1) % 4;
    } else {
        // PDF 3.6.1：庄家方守庄成功 → 庄家传给庄家的搭档，原庄家方继续做庄
        game.bankerSeat = (r.bankerSeat + 2) % 4;
    }
    dealRound(game);
    return game;
}

/* ---------------- 展示辅助 ---------------- */

var SEAT_NAMES = ['你', '下家', '对家', '上家'];

function seatName(game, seat) {
    if (game && game.seatNames && game.seatNames[seat]) return game.seatNames[seat];
    return SEAT_NAMES[seat] || ('玩家' + (seat + 1));
}

function displayCard(id, ctx) {
    var c = parseCard(id);
    return {
        id: id,
        text: cardText(c),
        rank: c.rank,
        suit: c.suit,
        red: isRed(c),
        trump: ctx ? isTrump(c, ctx) : false,
        points: cardPoints(c),
    };
}

var EngineAPI = {
    SUITS: SUITS,
    SUIT_TEXT: SUIT_TEXT,
    SUIT_NAME: SUIT_NAME,
    RANK_TEXT: RANK_TEXT,
    buildDeck: buildDeck,
    cardId: cardId,
    parseCard: parseCard,
    cardText: cardText,
    isRed: isRed,
    cardPoints: cardPoints,
    cardsPoints: cardsPoints,
    isTrump: isTrump,
    groupOf: groupOf,
    strength: strength,
    slotOf: slotOf,
    sortHand: sortHand,
    analyze: analyze,
    pairSlotsOf: pairSlotsOf,
    runLengthCounts: runLengthCounts,
    largestUnitPairs: largestUnitPairs,
    followTargets: followTargets,
    matchesThrowStructure: matchesThrowStructure,
    validatePlay: validatePlay,
    throwPenaltyCount: throwPenaltyCount,
    throwFailPlan: throwFailPlan,
    throwComponents: throwComponents,
    selectionFeasible: selectionFeasible,
    playScore: playScore,
    trickWinner: trickWinner,
    createGame: createGame,
    dealRound: dealRound,
    bidOptions: bidOptions,
    applyBid: applyBid,
    finishBidding: finishBidding,
    applyBury: applyBury,
    applyPlay: applyPlay,
    resolveTrick: resolveTrick,
    advanceTrick: advanceTrick,
    settle: settle,
    kittyMultiplier: kittyMultiplier,
    nextRound: nextRound,
    teamOf: teamOf,
    levelText: levelText,
    seatName: seatName,
    displayCard: displayCard,
    pushLog: pushLog,
};

if (typeof module !== "undefined" && module.exports) module.exports = EngineAPI;
if (typeof window !== "undefined") window.Engine = EngineAPI;
