/**
 * 个人技术统计 + 表现评分（轻量规则判据版）
 *
 * 输入 room.log.rounds（每轮 deal 发牌快照 + steps 逐步动作），用引擎完整重放，
 * 输出 4 个座位的：
 *   - 技术统计：抓分、赢轮、领出、将吃、甩牌成功/失败、垫分牌、压队友、抠底、亮反主、坐庄
 *   - 表现分：基于可解释的规则判据加分/减分，并附每条明细（round / label / delta）
 *
 * 设计原则：只评「决策质量」，不怪运气；所有判据都可解释、可回溯到具体某一轮。
 * 纯 UMD：浏览器 window.Stats，Node module.exports。
 */
(function (root, factory) {
    var api = factory(typeof module !== 'undefined' && module.exports ? require('./engine.js') : root.Engine);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.Stats = api;
})(typeof window !== 'undefined' ? window : null, function (E) {
    function emptyMetrics() {
        return {
            tricksWon: 0,       // 赢轮数
            pointsCaught: 0,    // 抓分（闲家方赢轮所得分，记到赢家）
            leads: 0,           // 领出次数
            ruffs: 0,           // 将吃次数
            throwsOk: 0,        // 甩牌成功
            throwFails: 0,      // 甩牌失败
            throwPenalty: 0,    // 甩牌罚分
            dumpedPoints: 0,    // 垫分牌（分牌张数）
            overtook: 0,        // 压队友次数
            kitty: 0,           // 抠底次数
            bids: 0,            // 亮/反主次数
            bankerRounds: 0,    // 坐庄轮数
        };
    }

    function seatState(seat, name) {
        return { seat: seat, name: name || ('座位' + (seat + 1)), score: 0, metrics: emptyMetrics(), reasons: [] };
    }

    function add(state, round, label, delta) {
        delta = Math.round(delta * 10) / 10;
        state.score = Math.round((state.score + delta) * 10) / 10;
        if (delta) state.reasons.push({ round: round, label: label, delta: delta });
    }

    function applyStep(g, st) {
        if (st.type === 'bid') E.applyBid(g, st.seat, st.option || null);
        else if (st.type === 'finishBid') E.finishBidding(g);
        else if (st.type === 'bury') E.applyBury(g, st.seat, st.ids);
        else if (st.type === 'play') E.applyPlay(g, st.seat, st.ids);
        else if (st.type === 'advance') E.advanceTrick(g);
    }

    // 重放单轮，累入 acc（4 个 seatState）
    function computeRound(rd, acc, names) {
        if (!rd || !rd.deal) return;
        var g = JSON.parse(JSON.stringify(rd.deal));
        var steps = rd.steps || [];
        var bankerTeam = E.teamOf(g.bankerSeat);
        var defenderTeam = 1 - bankerTeam;

        // 坐庄轮数
        if (g.bankerSeat != null) {
            acc[g.bankerSeat].metrics.bankerRounds += 1;
            add(acc[g.bankerSeat], 0, '坐庄', 2);
        }

        for (var i = 0; i < steps.length; i++) {
            var st = steps[i];
            if (!st) continue;
            var ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };

            if (st.type === 'bid' && st.option) {
                acc[st.seat].metrics.bids += 1;
                add(acc[st.seat], 0, '亮主/反主', 2);
            } else if (st.type === 'play') {
                var seat = st.seat;
                var ids = st.ids || [];
                var led = !g.trick;
                var curTrick = g.trick;
                var partialBest = -1;
                var partialLeader = -1;
                var ruff = false;
                var pointCards = 0;
                for (var c = 0; c < ids.length; c++) {
                    var card = E.parseCard(ids[c]);
                    var pts = E.cardPoints(card);
                    if (pts > 0) pointCards += 1;
                }
                if (led) {
                    acc[seat].metrics.leads += 1;
                } else if (curTrick) {
                    // 当前 partial 领先者与分数
                    var partial = { group: curTrick.group, plays: curTrick.plays.slice() };
                    for (var p = 0; p < partial.plays.length; p++) {
                        var sc = E.playScore(partial.plays[p], partial, ctx);
                        if (sc > partialBest) { partialBest = sc; partialLeader = partial.plays[p].seat; }
                    }
                    if (curTrick.group !== 'T') {
                        for (var r = 0; r < ids.length; r++) {
                            if (E.isTrump(E.parseCard(ids[r]), ctx)) { ruff = true; break; }
                        }
                    }
                    if (ruff) acc[seat].metrics.ruffs += 1;
                }

                var res = E.applyPlay(g, seat, ids);
                if (!res.ok) continue;

                if (res.throwFail) {
                    var tf = res.throwFail;
                    acc[seat].metrics.throwFails += 1;
                    acc[seat].metrics.throwPenalty += tf.penaltyPoints || 0;
                    add(acc[seat], st.trick, '甩牌失败罚分', -(tf.penaltyPoints || 0));
                } else if (led && ids.length >= 2) {
                    var pat = E.analyze(res.playedIds || ids, ctx);
                    if (pat && pat.type === 'throw') {
                        acc[seat].metrics.throwsOk += 1;
                        add(acc[seat], st.trick, '甩牌成功', 4);
                    }
                }

                // 跟牌决策判据：压队友 / 垫分牌
                if (!led && curTrick && partialLeader >= 0) {
                    var myScore = E.playScore({ seat: seat, cards: res.playedIds || ids }, curTrick, ctx);
                    var canWin = myScore > partialBest;
                    var leaderIsMate = E.teamOf(partialLeader) === E.teamOf(seat);
                    if (canWin && leaderIsMate) {
                        acc[seat].metrics.overtook += 1;
                        add(acc[seat], st.trick, '压过队友', -6);
                    } else if (!canWin && pointCards > 0 && !leaderIsMate) {
                        var dumped = 0;
                        for (var d = 0; d < (res.playedIds || ids).length; d++) {
                            dumped += E.cardPoints(E.parseCard((res.playedIds || ids)[d]));
                        }
                        acc[seat].metrics.dumpedPoints += pointCards;
                        add(acc[seat], st.trick, '垫分牌给对手', -dumped);
                    }
                }
                // 记下本步将吃，供 advance 时若赢轮额外加分
                if (ruff) g._lastRuffSeat = seat;
            } else if (st.type === 'advance') {
                var tr = g.trick;
                if (tr && tr.done) {
                    var winner = tr.winner;
                    var pts = tr.points || 0;
                    var wState = acc[winner];
                    var wTeam = E.teamOf(winner);
                    var isLast = g.hands[0].length === 0;
                    var ruffWin = g._lastRuffSeat === winner;

                    wState.metrics.tricksWon += 1;
                    add(wState, st.trick, '赢轮', 3);
                    if (wTeam === defenderTeam && pts > 0) {
                        wState.metrics.pointsCaught += pts;
                        add(wState, st.trick, '抓分 ' + pts, pts * 0.6);
                    } else if (wTeam === bankerTeam && pts > 0) {
                        add(wState, st.trick, '守住 ' + pts + ' 分', 4 + pts * 0.2);
                    }
                    if (ruffWin) add(wState, st.trick, '将吃赢轮', 5);
                }
                var hadTrick = g.trick;
                E.advanceTrick(g);
                if (hadTrick && hadTrick.done && g.result) {
                    var lastWinner = hadTrick.winner;
                    if (g.result.kittyBonus > 0) {
                        acc[lastWinner].metrics.kitty += 1;
                        add(acc[lastWinner], st.trick, '抠底成功', 12);
                    } else {
                        add(acc[lastWinner], st.trick, '守住底牌', 8);
                    }
                }
                g._lastRuffSeat = -1;
            } else {
                applyStep(g, st);
            }
        }
    }

    /**
     * 计算整场（多轮）统计
     * @param {object} log  room.log，含 rounds 数组
     * @param {Array} names 可选座位名数组
     */
    function compute(log, names) {
        names = names || [];
        var acc = [0, 1, 2, 3].map(function (s) { return seatState(s, names[s]); });
        var rounds = (log && log.rounds) || [];
        for (var i = 0; i < rounds.length; i++) {
            // 每轮重放前重置庄家方（deal 中带 bankerSeat）
            computeRound(rounds[i], acc, names);
        }
        return {
            seats: acc,
            totalRounds: rounds.length,
        };
    }

    return {
        compute: compute,
        computeRound: computeRound,
    };
});
