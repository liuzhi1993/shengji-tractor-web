/**
 * 战术简报（纯代码预计算，不调用大模型）
 *
 * 只使用「公开信息 + 自己的手牌（庄家另可见自己扣的底牌）」：
 *  - 记牌：从 game.history 汇总已出牌，推出每个花色/点数还有几张未见
 *  - 断门：从跟牌历史推断各家已断哪门花色
 *  - 队伍与分差：谁庄谁闲、我方阵营、闲家已得分、离升级线差多少
 *  - 主牌控制：我方主牌张数/最大主牌、主牌在外张数
 *
 * 绝不读取他人的 game.hands[s] 内容，保证 AI 与人公平（信息不完全）。
 */
var E = require('./public/engine.js');

function ctxOf(g) {
    return { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
}

function keyOf(c) {
    return c.suit + '-' + c.rank;
}

// 从历史推断各家已断的花色（只推断副牌花色；跟牌出了非领出门即断该门）
function inferVoids(game, ctx) {
    var voids = [[], [], [], []];
    var hist = game.history || [];
    for (var i = 0; i < hist.length; i++) {
        var plays = hist[i].plays || [];
        if (!plays.length || !plays[0].cards || !plays[0].cards.length) continue;
        var led = E.groupOf(E.parseCard(plays[0].cards[0]), ctx);
        if (led === 'T') continue; // 领出是主牌时无法推断副牌断门
        for (var p = 0; p < plays.length; p++) {
            var cards = plays[p].cards || [];
            if (!cards.length) continue;
            var same = false;
            for (var q = 0; q < cards.length; q++) {
                if (E.groupOf(E.parseCard(cards[q]), ctx) === led) { same = true; break; }
            }
            if (!same && voids[plays[p].seat].indexOf(led) < 0) voids[plays[p].seat].push(led);
        }
    }
    return voids;
}

// 累计已出牌（两副牌每个花色/点数最多 2 张，王各 2 张）
function playedCounts(game) {
    var cnt = {};
    var hist = game.history || [];
    for (var i = 0; i < hist.length; i++) {
        var plays = hist[i].plays || [];
        for (var p = 0; p < plays.length; p++) {
            var cards = plays[p].cards || [];
            for (var q = 0; q < cards.length; q++) {
                var c = E.parseCard(cards[q]);
                var k = keyOf(c);
                cnt[k] = (cnt[k] || 0) + 1;
            }
        }
    }
    return cnt;
}

function cardLabel(suit, rank) {
    return E.cardText({ suit: suit, rank: rank });
}

/**
 * 生成给特定座位看的战术简报文本 + 结构化数据
 */
function build(game, seat) {
    var ctx = ctxOf(game);
    var hands = game.hands || [[], [], [], []];
    var myHand = hands[seat] || [];
    var played = playedCounts(game);
    var voids = inferVoids(game, ctx);
    var bankerSeat = game.bankerSeat;
    var bankerTeam = bankerSeat == null ? null : E.teamOf(bankerSeat);
    var defenderTeam = bankerTeam == null ? null : 1 - bankerTeam;
    var myTeam = E.teamOf(seat);
    var isBankerSide = bankerTeam == null ? null : myTeam === bankerTeam;
    var collected = game.collected || [0, 0];
    var defPts = defenderTeam == null ? 0 : (collected[defenderTeam] || 0);

    // 我手牌的计数
    var mine = {};
    myHand.forEach(function (id) {
        var c = E.parseCard(id);
        mine[keyOf(c)] = (mine[keyOf(c)] || 0) + 1;
    });
    // 庄家可见自己扣的底牌（埋底后）
    var knownKitty = {};
    var bankerCanSeeKitty = seat === bankerSeat && (game.phase === 'bury' || game.phase === 'play' || game.phase === 'result' || game.phase === 'gameover');
    if (bankerCanSeeKitty) {
        (game.kitty || []).forEach(function (id) {
            var c = E.parseCard(id);
            knownKitty[keyOf(c)] = (knownKitty[keyOf(c)] || 0) + 1;
        });
    }

    // 未见数 = 2 - 已出 - 我手牌 - 我可见底牌（下限 0）
    function unseen(suit, rank) {
        var k = suit + '-' + rank;
        var n = 2 - (played[k] || 0) - (mine[k] || 0) - (knownKitty[k] || 0);
        return n > 0 ? n : 0;
    }

    var lines = [];
    lines.push('打 ' + E.levelText(ctx.levelRank) + '，主牌：' + (ctx.trumpSuit === 'NT' ? '无主' : E.SUIT_NAME[ctx.trumpSuit]));
    if (bankerTeam != null) {
        lines.push('庄家：' + (game.seatNames ? game.seatNames[bankerSeat] : '座位' + bankerSeat) + '（座位' + bankerSeat + '），我与' + ((seat + 2) % 4) + '号一队，我方是' + (isBankerSide ? '庄家方（守庄，别让闲家拿到80分）' : '闲家方（目标拿满80分并抠底）'));
        lines.push('闲家已得 ' + defPts + ' 分（80分上台，每多40分升1级；庄家方守庄成功后升级）');
    }
    lines.push('各家剩余张数：' + [0, 1, 2, 3].map(function (s) {
        return s + '号' + (hands[s] ? hands[s].length : 0);
    }).join('，'));

    // 断门信息
    var voidTexts = [];
    for (var s = 0; s < 4; s++) {
        if (voids[s].length) voidTexts.push(s + '号已断' + voids[s].map(function (g) { return E.SUIT_NAME[g]; }).join('/'));
    }
    if (voidTexts.length) lines.push('断门：' + voidTexts.join('；'));

    // 记牌：未见的分牌、大小王、级牌、主牌大牌
    var unseenPoints = 0;
    var pointDetail = [];
    [5, 10, 13].forEach(function (r) {
        var n = 0;
        E.SUITS.forEach(function (s) { n += unseen(s, r); });
        if (n > 0) {
            unseenPoints += n * E.cardPoints({ suit: 'S', rank: r });
            pointDetail.push((E.RANK_TEXT[r] || String(r)) + '×' + n);
        }
    });
    lines.push('未见分牌：' + (pointDetail.length ? pointDetail.join('、') + '（共' + unseenPoints + '分）' : '无'));

    var jokers = [];
    if (unseen('J', 17)) jokers.push('大王×' + unseen('J', 17));
    if (unseen('J', 16)) jokers.push('小王×' + unseen('J', 16));
    if (jokers.length) lines.push('未见王：' + jokers.join('、'));

    var levelOut = 0;
    E.SUITS.forEach(function (s) { levelOut += unseen(s, ctx.levelRank); });
    if (levelOut) lines.push('未见级牌(' + E.levelText(ctx.levelRank) + ')：' + levelOut + '张');

    // 我方主牌控制
    var myTrump = myHand.filter(function (id) { return E.isTrump(E.parseCard(id), ctx); });
    var myStrong = myTrump.filter(function (id) {
        var c = E.parseCard(id);
        return c.rank === 17 || c.rank === 16 || c.rank === ctx.levelRank || c.rank === 2;
    });
    lines.push('我方主牌 ' + myTrump.length + ' 张' + (myStrong.length ? '，含大牌 ' + myStrong.map(function (id) { return E.cardText(E.parseCard(id)); }).join(' ') : ''));

    return {
        text: lines.join('\n'),
        voids: voids,
        played: played,
        unseen: unseen,
        unseenPoints: unseenPoints,
        defPts: defPts,
        myTeam: myTeam,
        bankerTeam: bankerTeam,
        isBankerSide: isBankerSide,
    };
}

module.exports = {
    build: build,
    inferVoids: inferVoids,
    playedCounts: playedCounts,
};
