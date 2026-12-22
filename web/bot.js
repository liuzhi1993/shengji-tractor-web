/**
 * 本地强 AI 机器人（升级 / 拖拉机）
 *
 * 纯决策模块：只根据公开的完整牌局状态给出「叫主 / 扣底 / 出牌」决策，
 * 由服务端负责执行、写日志、推进阶段。所有出牌候选都经过引擎 validatePlay 校验，
 * 保证机器人永远不会出非法牌。
 *
 * 设计要点（尽量打得「强」）：
 *  - 叫主：有王对优先亮无主；有级牌对且该门牌力好则亮/反；单张级牌需牌力够才亮。
 *  - 扣底：保主牌、保王、保大牌、保对子/连对；把不带分的小副牌散牌扣下去，避免扣分进底被抠底翻倍。
 *  - 出牌：
 *      跟牌 —— 能赢就赢（尤其带分墩），尽量用小牌赢；赢不了就垫最少的牌，
 *              队友领先时随便垫，对手领先时绝不垫分；将吃积极。
 *      领出 —— 优先打对子/拖拉机清牌抢牌权，避免甩牌被罚，避免浪费王和级牌。
 */

var E = require('./public/engine.js');

function ctxOf(g) {
    return { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
}

function parseAll(ids) {
    return (ids || []).map(E.parseCard);
}

function sumPoints(ids) {
    return E.cardsPoints(ids);
}

/* ---------------- 组合枚举（带上限） ---------------- */

// 从 arr 中取 k 个的所有组合，最多 limit 个（提前停止，避免组合爆炸）
function combos(arr, k, limit) {
    var out = [];
    var n = arr.length;
    if (k < 0 || k > n) return out;
    var idx = [];
    function push() {
        var one = [];
        for (var q = 0; q < k; q++) one.push(arr[idx[q]]);
        out.push(one);
    }
    function rec(start, depth) {
        if (out.length >= limit) return;
        if (depth === k) {
            push();
            return;
        }
        for (var i = start; i <= n - (k - depth); i++) {
            idx[depth] = i;
            rec(i + 1, depth + 1);
            if (out.length >= limit) return;
        }
    }
    rec(0, 0);
    return out;
}

/* ---------------- 叫主 / 反主 ---------------- */

function chooseBid(game, seat) {
    var ctx = ctxOf(game);
    var hand = game.hands[seat] || [];
    var cards = parseAll(hand);
    var opts = E.bidOptions(hand, ctx);
    if (!opts.length) return null;

    var best = game.bid && game.bid.best;
    var bestPrio = best ? best.priority : 0;

    // 只保留能压过当前亮主的选项；自己不能换花色反自己
    var usable = opts.filter(function (o) {
        if (o.priority <= bestPrio) return false;
        if (best && best.seat === seat && o.suit !== best.suit) return false;
        return true;
    });
    if (!usable.length) return null;

    // 同花色取力度最高
    var bySuit = {};
    usable.forEach(function (o) {
        if (!bySuit[o.suit] || o.priority > bySuit[o.suit].priority) bySuit[o.suit] = o;
    });
    var pool = Object.keys(bySuit).map(function (s) {
        return bySuit[s];
    });
    // 优先级高的优先；同优先级看我在这门花色的牌力
    pool.sort(function (a, b) {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return suitPower(cards, b.suit, ctx) - suitPower(cards, a.suit, ctx);
    });

    var chosen = pool[0];
    // 单张级牌亮主门槛：这门花色牌不够多就别强行当庄
    if (chosen.priority === 1) {
        var power = suitPower(cards, chosen.suit, ctx);
        if (power < 4) return null;
    }
    return chosen;
}

// 某门花色（或主牌组）的牌力估计：张数 + 大牌 + 对子
function suitPower(cards, suit, ctx) {
    var n = 0;
    var power = 0;
    var bucket = {};
    cards.forEach(function (c) {
        var inGroup = suit === 'T' ? E.isTrump(c, ctx) : E.groupOf(c, ctx) === suit;
        if (!inGroup) return;
        n++;
        power += E.strength(c, ctx) * 0.25;
        var k = c.suit + '-' + c.rank;
        bucket[k] = (bucket[k] || 0) + 1;
    });
    for (var k in bucket) if (bucket[k] >= 2) power += 2;
    return power + n * 0.6;
}

/* ---------------- 扣底 ---------------- */

function chooseBury(game, seat) {
    var ctx = ctxOf(game);
    var cards = parseAll(game.hands[seat] || []);

    // 统计对子 / 连对，用于给「成对牌」加保留价值
    var groupBucket = {};
    cards.forEach(function (c) {
        var g = E.groupOf(c, ctx);
        var k = g + '|' + c.suit + '-' + c.rank;
        (groupBucket[g] = groupBucket[g] || {})[k] = (groupBucket[g][k] || 0) + 1;
    });

    var scored = cards.map(function (c) {
        var v = 0;
        if (E.isTrump(c, ctx)) {
            v += 200 + E.strength(c, ctx) * 2; // 主牌、王、级牌一律保留
        }
        if (c.rank === 5) v += 45;
        if (c.rank === 10 || c.rank === 13) v += 75; // 10 / K 是 10 分牌
        v += c.rank * 0.6;
        var g = E.groupOf(c, ctx);
        var k = g + '|' + c.suit + '-' + c.rank;
        if (groupBucket[g] && groupBucket[g][k] >= 2) v += 30; // 别拆对子
        return { id: c.id, value: v };
    });

    scored.sort(function (a, b) {
        return a.value - b.value;
    });
    return scored.slice(0, 8).map(function (x) {
        return x.id;
    });
}

/* ---------------- 出牌候选 ---------------- */

function groupOfCard(c, ctx) {
    return E.groupOf(c, ctx);
}

// 领出候选：单张 / 对子 / 拖拉机 / 整门甩牌
function leadCandidates(hand, ctx, hands, seat) {
    var cards = parseAll(hand);
    var groups = {};
    cards.forEach(function (c) {
        var g = groupOfCard(c, ctx);
        (groups[g] = groups[g] || []).push(c);
    });

    var raw = [];
    Object.keys(groups).forEach(function (g) {
        var list = groups[g].slice().sort(function (a, b) {
            return E.slotOf(a, ctx) - E.slotOf(b, ctx);
        });
        // 单张
        list.forEach(function (c) {
            raw.push([c.id]);
        });
        // 对子：同 suit-rank 且数量 >=2
        var bucket = {};
        list.forEach(function (c) {
            var k = c.suit + '-' + c.rank;
            (bucket[k] = bucket[k] || []).push(c);
        });
        var pairSlots = [];
        Object.keys(bucket).forEach(function (k) {
            if (bucket[k].length >= 2) {
                raw.push([bucket[k][0].id, bucket[k][1].id]);
                pairSlots.push({ slot: E.slotOf(bucket[k][0], ctx), cards: bucket[k].slice(0, 2) });
            }
        });
        // 拖拉机：连续 slot 的对子段
        pairSlots.sort(function (a, b) {
            return a.slot - b.slot;
        });
        var run = [];
        for (var i = 0; i < pairSlots.length; i++) {
            if (run.length && pairSlots[i].slot - run[run.length - 1].slot !== 1) {
                if (run.length >= 2) pushRun(raw, run);
                run = [];
            }
            run.push(pairSlots[i]);
        }
        if (run.length >= 2) pushRun(raw, run);
        // 整门甩牌（多张一起清）
        if (list.length >= 3) raw.push(list.map(function (c) {
            return c.id;
        }));
    });

    // 去重 + 引擎校验
    var seen = {};
    var out = [];
    for (var i = 0; i < raw.length; i++) {
        var ids = raw[i].slice();
        var key = ids.slice().sort().join(',');
        if (seen[key]) continue;
        seen[key] = true;
        var chk = E.validatePlay(hand, ids, null, hands, seat, ctx);
        if (chk.ok) out.push({ ids: ids, pattern: chk.pattern, penalty: chk.throwPenalty || 0 });
    }
    return out;
}

function pushRun(raw, run) {
    var ids = [];
    run.forEach(function (p) {
        ids.push(p.cards[0].id, p.cards[1].id);
    });
    raw.push(ids);
}

// 跟牌候选：必须出 trick.size 张，满足 validatePlay
function followCandidates(hand, trick, ctx, hands, seat) {
    var size = trick.size;
    var led = trick.group;
    var all = parseAll(hand);
    var same = [];
    var rest = [];
    all.forEach(function (c) {
        if (groupOfCard(c, ctx) === led) same.push(c.id);
        else rest.push(c.id);
    });
    var raw = [];
    if (same.length >= size) {
        raw = combos(same, size, 600);
    } else {
        var need = size - same.length;
        var fills = combos(rest, need, 600);
        fills.forEach(function (f) {
            var one = same.concat(f);
            raw.push(one);
        });
    }
    var seen = {};
    var out = [];
    for (var i = 0; i < raw.length; i++) {
        var ids = raw[i];
        var key = ids.slice().sort().join(',');
        if (seen[key]) continue;
        seen[key] = true;
        if (E.validatePlay(hand, ids, trick, hands, seat, ctx).ok) out.push({ ids: ids });
    }
    return out;
}

/* ---------------- 评分 ---------------- */

function avgStrength(ids, ctx) {
    var cards = parseAll(ids);
    if (!cards.length) return 0;
    var s = 0;
    cards.forEach(function (c) {
        s += E.strength(c, ctx);
    });
    return s / cards.length;
}

function scoreFollow(ids, game, seat, ctx) {
    var trick = game.trick;
    var myPlay = { seat: seat, cards: ids };
    var myScore = E.playScore(myPlay, trick, ctx);

    var bestOthers = -1;
    var partial = { group: trick.group, plays: [] };
    trick.plays.forEach(function (p) {
        var sc = E.playScore(p, trick, ctx);
        if (sc > bestOthers) bestOthers = sc;
        partial.plays.push(p);
    });
    var leader = E.trickWinner(partial, ctx);
    var leaderTeam = E.teamOf(leader);
    var myTeam = E.teamOf(seat);
    var bankerTeam = E.teamOf(game.bankerSeat);
    var defenderTeam = 1 - bankerTeam;

    var trickPts = 0;
    trick.plays.forEach(function (p) {
        trickPts += E.cardsPoints(p.cards);
    });
    trickPts += E.cardsPoints(ids);
    var myPts = E.cardsPoints(ids);
    var spend = avgStrength(ids, ctx);

    var canWin = myScore > bestOthers;
    var score = 0;

    if (canWin) {
        if (myTeam === defenderTeam) {
            score += trickPts * 12 + 20; // 闲家抓分，强烈鼓励
        } else {
            score += trickPts * 5 + 16; // 庄家守分 + 牌权
        }
        score += 12; // 牌权价值
        score -= spend * 1.6; // 尽量用小牌赢
        if (leaderTeam === myTeam) score -= 6; // 压过队友通常没必要
    } else {
        score -= spend * 0.5; // 垫牌消耗
        if (leaderTeam === myTeam) {
            score -= myPts * 0.5; // 队友领先，分数给队友无所谓
        } else {
            if (myTeam === defenderTeam) score -= myPts * 3;
            else score -= myPts * 12; // 庄家垫分给闲家，重罚
        }
    }
    return score;
}

function scoreLead(cand, game, seat, ctx, hands) {
    var pat = cand.pattern;
    var ids = cand.ids;
    var pts = E.cardsPoints(ids);
    var spend = avgStrength(ids, ctx);
    var size = ids.length;
    var score = 0;

    if (pat.type === 'throw') {
        score -= cand.penalty * 35; // 甩牌被管住的罚分风险
        score += 6;
    } else if (pat.type === 'tractor') {
        score += 34;
    } else if (pat.type === 'pair') {
        score += 22;
    } else {
        score += 10;
    }
    score += size * 3; // 多出牌 = 清牌效率

    // 主牌领出抢牌权，但别浪费王/级牌
    if (pat.group === 'T') score += 8;
    score -= spend * 1.2;

    // 带分牌领出有被抓风险，轻微保守
    if (pts > 0) score -= pts * 0.8;

    return score;
}

/* ---------------- 对外决策 ---------------- */

function choosePlay(game, seat) {
    var ctx = ctxOf(game);
    var hand = game.hands[seat] || [];
    var cands = game.trick
        ? followCandidates(hand, game.trick, ctx, game.hands, seat)
        : leadCandidates(hand, ctx, game.hands, seat);
    if (!cands.length) return null;

    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < cands.length; i++) {
        var sc = game.trick
            ? scoreFollow(cands[i].ids, game, seat, ctx)
            : scoreLead(cands[i], game, seat, ctx, game.hands);
        // 极小扰动打破平局，避免机器人总是同一套固定顺序
        sc += Math.random() * 0.01;
        if (sc > bestScore) {
            bestScore = sc;
            best = cands[i];
        }
    }
    return best ? best.ids : null;
}

module.exports = {
    chooseBid: chooseBid,
    chooseBury: chooseBury,
    choosePlay: choosePlay,
    ctxOf: ctxOf,
    // 导出内部函数便于测试与 LLM 增强层复用候选/评分
    _combos: combos,
    _leadCandidates: leadCandidates,
    _followCandidates: followCandidates,
    scoreFollow: scoreFollow,
    scoreLead: scoreLead,
    suitPower: suitPower,
};
