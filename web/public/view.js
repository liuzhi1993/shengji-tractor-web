/**
 * 把引擎状态翻译成页面可直接渲染的数据。
 * WXML 里不能做函数调用，所以所有文案、样式标记都在这里算好。
 */

var E = typeof require === "function" && typeof module !== "undefined" ? require("./engine.js") : window.Engine;

var RELS = ['bottom', 'right', 'top', 'left'];

function relOf(seat, viewer) {
    var d = ((seat - viewer) % 4 + 4) % 4;
    return RELS[d];
}

function cardView(id, ctx, extra) {
    var c = E.parseCard(id);
    var v = {
        id: id,
        text: E.cardText(c),
        red: E.isRed(c),
        trump: E.isTrump(c, ctx),
        joker: c.suit === 'J',
        pts: E.cardPoints(c),
        selected: false,
    };
    if (extra) {
        for (var k in extra) v[k] = extra[k];
    }
    return v;
}

function phaseTextOf(game) {
    if (game.phase === 'waiting') return '等待开局';
    if (game.phase === 'bidding') return '亮主';
    if (game.phase === 'bury') return '庄家埋底';
    if (game.phase === 'play') return '出牌';
    if (game.phase === 'result') return '本局结束';
    if (game.phase === 'gameover') return '整局结束';
    return '';
}

function buildView(room, opts) {
    var game = room.game;
    var viewer = typeof opts.viewerSeat === 'number' ? opts.viewerSeat : 0;
    var spectator = !!opts.spectator;
    var selected = opts.selected || [];
    var revealed = opts.revealed || [];
    var ctx = { trumpSuit: game.trumpSuit, levelRank: game.levelRank };

    var viewerTeam = E.teamOf(viewer);
    var names = (room.seats || []).map(function (s, i) {
        return (s && s.name) || E.seatName(game, i);
    });

    var trick = game.trick;
    var playedBySeat = {};
    if (trick) {
        for (var i = 0; i < trick.plays.length; i++) {
            var p = trick.plays[i];
            playedBySeat[p.seat] = p.cards.map(function (id) {
                return cardView(id, ctx);
            });
        }
    }

    var seated = 0;
    for (var c = 0; c < 4; c++) {
        if (room.seats && room.seats[c] && room.seats[c].uid) seated++;
    }

    var seats = [];
    for (var s = 0; s < 4; s++) {
        var hand = game.hands[s] || [];
        seats.push({
            seat: s,
            name: names[s] || '玩家' + (s + 1),
            shortName: (names[s] || '玩家').slice(0, 1),
            joined: !!(room.seats && room.seats[s] && room.seats[s].uid),
            ready: !!(room.seats && room.seats[s] && room.seats[s].ready),
            isBot: !!(room.seats && room.seats[s] && room.seats[s].isBot),
            rel: relOf(s, viewer),
            count: hand.length,
            isTurn: game.phase === 'play' && game.turn === s && !(trick && trick.done),
            isBanker: game.bankerSeat === s,
            isSelf: s === viewer,
            isTeamMate: E.teamOf(s) === viewerTeam && s !== viewer,
            isRevealed: revealed.indexOf(s) >= 0,
            played: playedBySeat[s] || [],
            isWinner: !!(trick && trick.done && trick.winner === s),
            hasPlayed: !!playedBySeat[s],
            bidMark: game.bid && game.bid.best && game.bid.best.seat === s
                ? {
                      text: game.bid.best.suit === 'NT' ? '无' : E.SUIT_TEXT[game.bid.best.suit],
                      red: game.bid.best.suit === 'H' || game.bid.best.suit === 'D',
                      cards: (game.bid.best.cards || []).map(function (id) {
                          return cardView(id, ctx);
                      }),
                  }
                : null,
        });
    }

    var byRel = {};
    for (var q = 0; q < seats.length; q++) byRel[seats[q].rel] = seats[q];

    // 底牌原始 id（服务端按视角裁剪：观战者全见；庄家在埋底/出牌后可看；其余玩家为 null）
    var kittyRaw = (game.kitty || []).filter(function (id) {
        return typeof id === 'string';
    });
    var kittySet = {};
    for (var ki = 0; ki < kittyRaw.length; ki++) kittySet[kittyRaw[ki]] = true;
    var bankerViewer = !spectator && game.bankerSeat === viewer;
    var markKitty = bankerViewer && game.phase === 'bury';

    var myHand = [];
    if (!spectator) {
        // 发牌动画期间按原始发牌顺序（洗牌后轮流发，花色混杂）逐张揭示；
        // 发完牌再整理成「主牌在左、花色分组、点数降序」的整齐手牌
        var rawHand = game.hands[viewer] || [];
        var orderedHand = opts.dealing ? rawHand.slice() : E.sortHand(rawHand, ctx);
        myHand = orderedHand.map(function (id) {
            return cardView(id, ctx, {
                selected: selected.indexOf(id) >= 0,
                kitty: markKitty && !!kittySet[id],
            });
        });
    }

    // 亮主选项：先「不亮」过的人仍可在反主窗口内反主；但不能自己反自己（只允许加强原花色）
    var bidOptions = [];
    var canBid = false;
    var bestBid = game.bid && game.bid.best;
    var bestPrio = bestBid ? bestBid.priority : 0;
    var allBidOpts = [];
    if (game.phase === 'bidding' && !spectator) {
        allBidOpts = E.bidOptions(game.hands[viewer] || [], ctx);
        bidOptions = allBidOpts
            .filter(function (o) {
                if (o.priority <= bestPrio) return false;
                if (bestBid && bestBid.seat === viewer && o.suit !== bestBid.suit) return false;
                return true;
            })
            .sort(function (a, b) {
                return b.priority - a.priority;
            });
        canBid = bidOptions.length > 0;
    }

    // 牌面上方的亮主按钮：大王 / 小王 / ♠ / ♥ / ♣ / ♦
    // 「能亮」= 有对应牌、力度能压过当前亮主且不是自己换花色反自己
    var bidButtons = [];
    if (game.phase === 'bidding' && !spectator) {
        var defs = [
            { key: 'BJ', symbol: '大王', cls: 'jbig', priority: 4, suit: 'NT' },
            { key: 'SJ', symbol: '小王', cls: 'jsmall', priority: 3, suit: 'NT' },
            { key: 'S', symbol: '♠', cls: 'black', priority: 2, suit: 'S' },
            { key: 'H', symbol: '♥', cls: 'red', priority: 2, suit: 'H' },
            { key: 'C', symbol: '♣', cls: 'black', priority: 2, suit: 'C' },
            { key: 'D', symbol: '♦', cls: 'red', priority: 2, suit: 'D' },
        ];
        var allOpts = allBidOpts;
        for (var bi = 0; bi < defs.length; bi++) {
            var def = defs[bi];
            // 该按钮对应的最优选项（同花色取力度最高：对子 > 单张）
            var match = null;
            for (var oi = 0; oi < allOpts.length; oi++) {
                var o = allOpts[oi];
                var keyOk = def.key === 'BJ' || def.key === 'SJ'
                    ? o.suit === 'NT' && o.priority === def.priority
                    : o.suit === def.suit;
                if (!keyOk) continue;
                if (!match || o.priority > match.priority) match = o;
            }
            var enabled =
                !!match &&
                match.priority > bestPrio &&
                !(bestBid && bestBid.seat === viewer && match.suit !== bestBid.suit);
            var label;
            if (def.key === 'BJ') label = match && match.priority === 4 ? '反大王·无主' : '大王×2 亮无主';
            else if (def.key === 'SJ') label = match && match.priority === 3 ? '反小王·无主' : '小王×2 亮无主';
            else label = match && match.priority >= 2 ? '反' + def.symbol : '亮' + def.symbol;
            bidButtons.push({
                key: def.key,
                symbol: def.symbol,
                cls: def.cls,
                enabled: enabled,
                label: enabled ? label : '不可亮',
                option: enabled
                    ? { priority: match.priority, suit: match.suit, cards: match.cards, label: match.label }
                    : null,
            });
        }
    }

    var bidText = game.bid.best
        ? names[game.bid.best.seat] + ' ' + game.bid.best.label
        : '尚无人亮主';
    var bidActedText = game.bid.acted
        .map(function (x) {
            return names[x];
        })
        .join('、');

    var revealPanels = [];
    for (var r = 0; r < revealed.length; r++) {
        var rs = revealed[r];
        if (rs < 0 || rs > 3) continue;
        revealPanels.push({
            seat: rs,
            name: names[rs],
            count: (game.hands[rs] || []).length,
            cards: E.sortHand(game.hands[rs] || [], ctx).map(function (id) {
                return cardView(id, ctx);
            }),
        });
    }

    var result = null;
    if (game.result) {
        var g = game.result;
        var upIsMine = g.upTeam === viewerTeam;
        var promoted = g.upTeam !== g.bankerTeam;
        var summary;
        var penText = g.penaltyTotal
            ? '（甩牌罚分 ' + (g.penaltyTotal > 0 ? '+' : '') + g.penaltyTotal + '）'
            : '';
        if (g.gameOver) summary = '庄家方打 A 成功，整局获胜';
        else if (promoted)
            summary =
                '闲家得 ' +
                g.defenderPoints +
                ' 分' +
                penText +
                '，闲家方上台' +
                (g.upCount > 0 ? '并升 ' + g.upCount + ' 级' : '（不升级）');
        else summary = '闲家得 ' + g.defenderPoints + ' 分' + penText + '，庄家方守庄成功，升 ' + g.upCount + ' 级';
        result = {
            defenderPoints: g.defenderPoints,
            grabbed: typeof g.grabbed === 'number' ? g.grabbed : g.collected[1 - g.bankerTeam],
            penaltyTotal: g.penaltyTotal || 0,
            collected: g.collected,
            kittyPoints: g.kittyPoints,
            kittyMult: g.kittyMult || 1,
            kittyBonus: g.kittyBonus || 0,
            upCount: g.upCount,
            promoted: promoted,
            upIsMine: upIsMine,
            upTeamText: upIsMine ? '我方' : '对方',
            bankerIsMine: g.bankerTeam === viewerTeam,
            levelText: E.levelText(g.levelAfter),
            gameOver: g.gameOver,
            winnerIsMine: g.gameOver ? g.winnerTeam === viewerTeam : false,
            summary: summary,
        };
    }

    var throwFail = null;
    if (trick && trick.throwFail) {
        var tf = trick.throwFail;
        throwFail = {
            seat: tf.seat,
            seatName: names[tf.seat] || '',
            thrownCount: (tf.thrownIds || []).length,
            forcedCards: (tf.forcedIds || []).map(function (id) { return cardView(id, ctx); }),
            penaltyCount: tf.penaltyCount || 0,
            penaltyPoints: tf.penaltyPoints || 0,
        };
    }

    var trickInfo = {
        active: !!trick,
        done: !!(trick && trick.done),
        winnerName: trick && trick.done ? names[trick.winner] : '',
        winnerSeat: trick && trick.done ? trick.winner : -1,
        points: trick && trick.done ? trick.points : 0,
        penaltyCount: trick && trick.done ? trick.penaltyCount || 0 : 0,
        penaltyPoints: trick && trick.done ? trick.penaltyPoints || 0 : 0,
        size: trick ? trick.size : 0,
        groupText: trick ? (trick.group === 'T' ? '主牌' : E.SUIT_TEXT[trick.group]) : '',
        throwFail: throwFail,
    };

    var canPlay = game.phase === 'play' && !spectator && game.turn === viewer && !(trick && trick.done);
    var canBury = game.phase === 'bury' && !spectator && game.bankerSeat === viewer;
    var canSelect = !spectator && (game.phase === 'bury' ? game.bankerSeat === viewer : canPlay);
    var canAdvance = !!(game.phase === 'play' && trick && trick.done);
    // 联机时收轮展示由收轮者负责推进（其他人等同步），观战者不推进
    if (canAdvance && room.mode === 'cloud') {
        canAdvance = !spectator && viewer === trick.winner;
    }

    var actHint = '';
    if (game.phase === 'waiting') actHint = '等待玩家加入（' + seated + '/4）';
    else if (game.phase === 'bidding') actHint = spectator ? '观战中' : canBid ? '选择亮主或过' : '等待其他人亮主';
    else if (game.phase === 'bury') actHint = canBury ? '请扣 8 张底牌（已选 ' + selected.length + ' 张）' : '庄家正在埋底';
    else if (game.phase === 'play') {
        if (trick && trick.done) actHint = '点击继续进入下一轮';
        else if (canPlay) actHint = trick ? '需要出 ' + trick.size + ' 张' : '你先出牌';
        else actHint = '等待 ' + (names[game.turn] || '') + ' 出牌';
    } else if (game.phase === 'result') actHint = '本局结束';

    // 底牌：观战者拿到真实牌；庄家在埋底/出牌后可见自己扣的底牌；其余玩家服务端已置空
    var kittyDone = game.phase === 'play' || game.phase === 'result' || game.phase === 'gameover';
    var kitty = {
        label: kittyDone ? '底牌（已扣）' : '底牌（未扣）',
        count: kittyRaw.length,
        points: kittyRaw.length ? E.cardsPoints(kittyRaw) : 0,
        cards: kittyRaw.map(function (id) {
            return cardView(id, ctx);
        }),
    };

    // 已经出过的牌（每轮 4 家出牌 + 赢家 + 分数）
    var history = [];
    var histRaw = game.history || [];
    for (var hi = 0; hi < histRaw.length; hi++) {
        var h = histRaw[hi];
        var hPlays = [];
        for (var hp = 0; hp < h.plays.length; hp++) {
            var pl = h.plays[hp];
            hPlays.push({
                seat: pl.seat,
                shortName: (names[pl.seat] || '玩').slice(0, 1),
                isWinner: pl.seat === h.winner,
                cards: pl.cards.map(function (id) {
                    return cardView(id, ctx);
                }),
            });
        }
        history.push({
            no: hi + 1,
            points: h.points,
            penaltyCount: h.penaltyCount || 0,
            penaltyPoints: h.penaltyPoints || 0,
            winnerSeat: h.winner,
            winnerName: names[h.winner] || '',
            plays: hPlays,
        });
    }
    // 权限：玩家最多看上一轮（最近一轮）；观战者可看全部历史
    var visibleHistory = spectator ? history : history.slice(-1);

    // 得分：只有闲家（非庄家方）得分；庄家及队友抓到的分不计分也不显示
    var bankerTeam = game.bankerSeat === null || game.bankerSeat === undefined ? null : E.teamOf(game.bankerSeat);
    var defenderTeam = bankerTeam === null ? null : 1 - bankerTeam;
    var defenderPoints = defenderTeam === null ? 0 : game.collected[defenderTeam] || 0;
    var scoreText;
    if (defenderTeam === null) scoreText = '闲家得分 0 分';
    else if (spectator)
        scoreText = '闲家（' + (defenderTeam === 0 ? '甲队 1·3' : '乙队 2·4') + '）得分 ' + defenderPoints + ' 分';
    else scoreText = (viewerTeam === defenderTeam ? '我方（闲家）' : '对方（闲家）') + '得分 ' + defenderPoints + ' 分';

    return {
        code: room.code,
        isDemo: room.mode === 'local',
        online: room.mode === 'cloud',
        seatedCount: seated,
        mySeat: viewer,
        kitty: kitty,
        round: game.round,
        levelText: E.levelText(game.levelRank),
        levelRaw: game.levelRank,
        trumpText: game.trumpSuit ? (game.trumpSuit === 'NT' ? '无主' : E.SUIT_TEXT[game.trumpSuit]) : '未定',
        trumpRed: game.trumpSuit === 'H' || game.trumpSuit === 'D',
        phase: game.phase,
        phaseText: phaseTextOf(game),
        turnName: names[game.turn] || '',
        seats: seats,
        seatOrder: [viewer, (viewer + 1) % 4, (viewer + 2) % 4, (viewer + 3) % 4],
        topSeat: byRel.top,
        leftSeat: byRel.left,
        rightSeat: byRel.right,
        bottomSeat: byRel.bottom,
        myHand: myHand,
        handCount: myHand.length,
        dealing: !!opts.dealing,
        selected: selected,
        selectedCount: selected.length,
        canBid: canBid,
        bidOptions: bidOptions,
        bidButtons: bidButtons,
        bidActed: !!(game.bid && game.bid.acted.indexOf(viewer) >= 0),
        deadline: room.deadline || null,
        bidText: bidText,
        bidActedText: bidActedText,
        canBury: canBury,
        canPlay: canPlay,
        canSelect: canSelect,
        canAdvance: canAdvance,
        actHint: actHint,
        trick: trickInfo,
        result: result,
        history: visibleHistory,
        historyCount: visibleHistory.length,
        historyTotal: history.length,
        revealPanels: revealPanels,
        bankerTeam: bankerTeam,
        defenderTeam: defenderTeam,
        defenderPoints: defenderPoints,
        scoreText: scoreText,
        myTeamText: scoreText,
        bankerName: game.bankerSeat === null ? '未定' : names[game.bankerSeat],
        log: (game.log || []).slice(0, 6),
        spectator: spectator,
        viewerSeat: viewer,
        version: room.version,
    };
}

var ViewAPI = {
    buildView: buildView,
    cardView: cardView,
    relOf: relOf,
};

if (typeof module !== "undefined" && module.exports) module.exports = ViewAPI;
if (typeof window !== "undefined") window.View = ViewAPI;
