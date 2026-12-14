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
function trumpSlotCount(ctx) {
    if (ctx.trumpSuit === 'NT') return 0;
    var n = 0;
    for (var r = 3; r <= 14; r++) {
        if (r !== ctx.levelRank) n++;
    }
    return n;
}

function slotOf(c, ctx) {
    if (!isTrump(c, ctx)) return c.rank;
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
    for (var r = 3; r <= 14; r++) {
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
        return { type: 'single', group: group, size: 1, pairCount: 0, strength: topStrength, components: null };
    }
    if (cards.length === 2 && pairs.length === 1) {
        return { type: 'pair', group: group, size: 2, pairCount: 1, strength: topStrength, components: null };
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
    };
}

// 一张牌能否管住另一张牌：主牌管副牌，同级主牌比牌力，副牌同花色比点数
function canBeatSingle(card, target, ctx) {
    if (isTrump(target, ctx)) {
        return isTrump(card, ctx) && strength(card, ctx) > strength(target, ctx);
    }
    if (isTrump(card, ctx)) return true;
    return card.suit === target.suit && card.rank > target.rank;
}

// 甩牌失败罚分：对每个其他玩家算能管住甩牌中几张牌（每张甩牌用对方一张牌匹配，取最省牌的匹配），
// 取所有玩家中的最大值；每张罚 10 分
function throwPenaltyCount(ids, hands, seat, ctx) {
    var thrown = ids.map(parseCard).sort(function (a, b) {
        return strength(a, ctx) - strength(b, ctx);
    });
    var max = 0;
    for (var i = 0; i < hands.length; i++) {
        if (i === seat) continue;
        var pool = (hands[i] || []).map(parseCard);
        var used = {};
        var cnt = 0;
        for (var j = 0; j < thrown.length; j++) {
            var pick = -1;
            var pickStrength = Infinity;
            for (var k = 0; k < pool.length; k++) {
                if (used[k] || !canBeatSingle(pool[k], thrown[j], ctx)) continue;
                var st = strength(pool[k], ctx);
                if (pick < 0 || st < pickStrength) {
                    pick = k;
                    pickStrength = st;
                }
            }
            if (pick >= 0) {
                used[pick] = true;
                cnt++;
            }
        }
        if (cnt > max) max = cnt;
    }
    return max;
}

// 判断某手牌是否含能压过 comp 的同组牌型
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
        // 任何人都可以甩牌；能被人管住不算违规，按「甩牌失败」罚分（见 resolveTrick）
        var throwPenalty = 0;
        if (pat.type === 'throw') {
            throwPenalty = throwPenaltyCount(ids, hands, seat, ctx);
        }
        return { ok: true, pattern: pat, throwPenalty: throwPenalty };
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
    // 对子约束
    if (trick.pairCount > 0) {
        var needPairs = Math.min(trick.pairCount, countPairsInGroup(hand, ledGroup, ctx));
        var gotPairs = countPairsInGroup(ids, ledGroup, ctx);
        if (gotPairs < needPairs) {
            return { ok: false, message: '手中有对子，必须跟出 ' + needPairs + ' 对' };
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

// 取一组同组牌里符合本墩牌型的最强牌力；不符合该牌型（如用两张单张跟对子）返回 0
function bestPatternStrength(cards, trick, ctx) {
    if (!cards.length) return 0;
    var type =
        trick.type ||
        (trick.pairCount > 1 ? 'tractor' : trick.pairCount === 1 ? 'pair' : trick.size > 1 ? 'throw' : 'single');
    var i;
    if (type === 'single' || type === 'throw') {
        var m = 0;
        for (i = 0; i < cards.length; i++) m = Math.max(m, strength(cards[i], ctx));
        return m;
    }
    var bucket = {};
    for (i = 0; i < cards.length; i++) {
        var key = pairKey(cards[i]);
        (bucket[key] = bucket[key] || []).push(cards[i]);
    }
    var pairCards = [];
    for (var bk in bucket) {
        if (bucket[bk].length >= 2) pairCards.push(bucket[bk][0]);
    }
    if (!pairCards.length) return 0;
    pairCards.sort(function (a, b) {
        return slotOf(a, ctx) - slotOf(b, ctx);
    });
    if (type === 'pair') {
        return strength(pairCards[pairCards.length - 1], ctx);
    }
    // 拖拉机：需要连续 need 个对子
    var need = trick.pairCount || 2;
    if (pairCards.length < need) return 0;
    var best = 0;
    for (var s = 0; s + need <= pairCards.length; s++) {
        var ok = true;
        for (var q = 1; q < need; q++) {
            if (slotOf(pairCards[s + q], ctx) - slotOf(pairCards[s + q - 1], ctx) !== 1) {
                ok = false;
                break;
            }
        }
        if (ok) best = Math.max(best, strength(pairCards[s + need - 1], ctx));
    }
    return best;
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
    var jokerS = 0;
    var jokerB = 0;
    for (var i = 0; i < hand.length; i++) {
        var c = parseCard(hand[i]);
        if (c.rank === 16) jokerS++;
        if (c.rank === 17) jokerB++;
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
    if (jokerS >= 2) opts.push({ priority: 3, suit: 'NT', cards: [], label: '亮无主（一对小王）' });
    if (jokerB >= 2) opts.push({ priority: 4, suit: 'NT', cards: [], label: '反无主（一对大王）' });
    return opts;
}

function applyBid(game, seat, option) {
    if (game.phase !== 'bidding') return { ok: false, message: '现在不是亮主阶段' };
    if (game.bid.acted.indexOf(seat) >= 0) return { ok: false, message: '你已表过态' };
    if (option) {
        if (game.bid.best && option.priority <= game.bid.best.priority) {
            return { ok: false, message: '力度不够，无法反主' };
        }
        game.bid.best = {
            priority: option.priority,
            suit: option.suit,
            seat: seat,
            label: option.label,
        };
        game.trumpSuit = option.suit;
        pushLog(game, seatName(game, seat) + ' ' + option.label);
    }
    game.bid.acted.push(seat);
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

    game.hands[seat] = game.hands[seat].filter(function (id) {
        return ids.indexOf(id) < 0;
    });

    if (!game.trick) {
        var pat = check.pattern;
        game.trick = {
            leadSeat: seat,
            group: pat.group,
            size: pat.size,
            pairCount: pat.pairCount,
            type: pat.type,
            throwPenalty: check.throwPenalty || 0,
            plays: [],
        };
    }
    game.trick.plays.push({ seat: seat, cards: ids.slice() });

    if (game.trick.plays.length === 4) {
        resolveTrick(game);
    } else {
        game.turn = (seat + 1) % 4;
    }
    return { ok: true };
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

// 抠底倍数：最后一墩由闲家赢走时，按该墩牌型翻倍
// 单张×2、对子×4、拖拉机/甩牌每多一对再翻倍（2 连对×8、3 连对×16 …）
function kittyMultiplier(cards, ctx) {
    if (!cards || !cards.length) return 2;
    var pat = analyze(cards, ctx);
    var pairs = pat ? pat.pairCount || 0 : 0;
    return 2 * Math.pow(2, pairs);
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
        var winCards = null;
        if (lastTrick) {
            for (var i = 0; i < lastTrick.plays.length; i++) {
                if (lastTrick.plays[i].seat === game.lastTrickWinner) winCards = lastTrick.plays[i].cards;
            }
        }
        kittyMult = kittyMultiplier(winCards, ctx);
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
        // 闲家上台（换庄）：80~119 分只上台不升级，每多 40 分升 1 级（最高 3 级）
        upTeam = defenderTeam;
        upCount = Math.min(3, Math.floor((S - 80) / 40));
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
        game.bankerSeat = (r.bankerSeat + 1) % 4;
    } else {
        game.bankerSeat = r.bankerSeat;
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
    validatePlay: validatePlay,
    throwPenaltyCount: throwPenaltyCount,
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
