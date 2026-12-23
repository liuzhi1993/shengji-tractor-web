/**
 * 离线评测 / 自检脚本（不参与线上运行）
 *   node eval.js          正确性自检：记牌、断门、解析、候选合法性、整局自对弈
 *   node eval.js --llm    用真实 LLM 跑若干关键决策，检查两段式输出与解析
 * 环境变量：RIVO_API_KEY / RIVO_MODEL / RIVO_PLAY / RIVO_BASE_URL
 */
var E = require('./public/engine.js');
var Bot = require('./bot.js');
var Brief = require('./briefing.js');
var AI = require('./ai.js');

function assert(cond, msg) {
    if (!cond) throw new Error('FAIL: ' + msg);
}

function makeGame(seed) {
    var g = E.createGame(['东', '南', '西', '北']);
    E.dealRound(g);
    return g;
}

// 1. 记牌正确性：发牌后无已出，未见数每点数应为 2（自己的手牌已扣除）
function testBriefing() {
    var g = makeGame();
    g.bankerSeat = 0;
    g.trumpSuit = 'H';
    g.levelRank = 3;
    var b = Brief.build(g, 0);
    var c = E.parseCard(g.hands[0][0]);
    var cntMine = g.hands[0].filter(function (id) {
        var x = E.parseCard(id);
        return x.suit === c.suit && x.rank === c.rank;
    }).length;
    assert(b.unseen(c.suit, c.rank) === 2 - cntMine, '自己手牌里的牌应从未见里扣除');
    var notMine = null;
    for (var s = 1; s <= 13; s++) {
        for (var k = 0; k < E.SUITS.length; k++) {
            if (b.unseen(E.SUITS[k], s) === 2) { notMine = { suit: E.SUITS[k], rank: s }; break; }
        }
        if (notMine) break;
    }
    assert(notMine, '应存在自己手里没有的点数');
    assert(b.text.indexOf('未见分牌') >= 0, '简报应包含记牌');
    assert(b.text.indexOf('庄家') >= 0, '简报应包含队伍信息');
    assert(b.text.indexOf('剩余张数') >= 0, '简报应包含剩余张数');
    console.log('[OK] 战术简报：记牌/队伍/分差/主牌控制');
    return b.text;
}

// 2. 断门推断：构造一墩，1号没跟黑桃
function testVoids() {
    var g = makeGame();
    g.trumpSuit = 'H';
    g.levelRank = 7;
    var ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
    g.history = [{
        lead: 0, winner: 0, points: 0,
        plays: [
            { seat: 0, cards: ['S02-1'] },
            { seat: 1, cards: ['D05-1'] },
            { seat: 2, cards: ['S03-1'] },
            { seat: 3, cards: ['S04-1'] },
        ],
    }];
    var voids = Brief.inferVoids(g, ctx);
    assert(voids[1].indexOf('S') >= 0, '1号未跟黑桃，应推断断黑桃');
    assert(voids[2].indexOf('S') < 0, '2号跟了黑桃，不应判为断门');
    console.log('[OK] 断门推断');
}

// 3. 解析格式
function testParse() {
    var cases = [
        ['对手有对K，避甩牌\n选3', 6, 3],
        ['保主不扣分\n选 0', 6, 0],
        ['第4个', 6, 3],
        ['2', 6, 2],
        ['选5', 4, -1],
        ['garbage', 6, -1],
    ];
    cases.forEach(function (c) {
        assert(AI.parseIndex(c[0], c[1]) === c[2], '解析失败: ' + JSON.stringify(c));
    });
    console.log('[OK] 两段式输出解析');
}

// 4. 整局自对弈（本地 AI）：校验每一步候选都合法、无卡死
function testSelfPlay() {
    for (var round = 0; round < 3; round++) {
        var g = makeGame();
        var steps = 0;
        var guard = 0;
        while (g.phase !== 'result' && g.phase !== 'gameover' && guard++ < 400) {
            var ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
            if (g.phase === 'bidding') {
                var seat = g.bid.acted.length;
                var opt = Bot.chooseBid(g, seat);
                var r = E.applyBid(g, seat, opt);
                assert(r.ok, '叫主应合法');
            } else if (g.phase === 'bury') {
                var ids = Bot.chooseBury(g, g.bankerSeat);
                assert(ids.length === 8, '扣底必须8张');
                var r2 = E.applyBury(g, g.bankerSeat, ids);
                assert(r2.ok, '扣底应合法');
            } else if (g.phase === 'play') {
                var seat2 = g.turn;
                var pick = Bot.choosePlay(g, seat2);
                assert(pick && pick.length, '必须能选出牌');
                var hand = g.hands[seat2];
                pick.forEach(function (id) { assert(hand.indexOf(id) >= 0, '候选牌必须在手牌中'); });
                var r3 = E.applyPlay(g, seat2, pick);
                assert(r3.ok, '出牌应合法: ' + (r3.message || ''));
                if (g.trick && g.trick.done) E.advanceTrick(g);
                steps++;
            }
        }
        assert(g.phase === 'result' || g.phase === 'gameover', '应能正常结束');
        console.log('[OK] 自对弈第' + (round + 1) + '局：' + steps + '步，闲家得分 ' + g.result.defenderPoints);
    }
}

// 5. 候选标注合法性（出牌前 20 个候选全部过引擎校验）
function testCandidates() {
    var g = makeGame();
    g.bankerSeat = 0;
    g.trumpSuit = E.applyBid(g, 0, E.bidOptions(g.hands[0], { trumpSuit: null, levelRank: g.levelRank })[0]).ok ? g.trumpSuit : 'NT';
    E.applyBury(g, g.bankerSeat, Bot.chooseBury(g, g.bankerSeat));
    var ctx = Bot.ctxOf(g);
    var seat = g.turn;
    var cands = Bot._leadCandidates(g.hands[seat], ctx, g.hands, seat);
    assert(cands.length > 0, '领出候选非空');
    cands.forEach(function (c) {
        assert(E.validatePlay(g.hands[seat], c.ids, null, g.hands, seat, ctx).ok, '领出候选必须合法');
    });
    console.log('[OK] 领出候选全合法：' + cands.length + ' 个');
}

// 6. 真实 LLM 冒烟：对若干关键决策检查两段式输出与解析
async function testLLM() {
    if (!AI.enabled()) { console.log('[SKIP] 未设置 RIVO_API_KEY'); return; }
    var g = makeGame();
    g.bankerSeat = 0;
    var ctx0 = { trumpSuit: null, levelRank: g.levelRank };
    E.applyBid(g, 0, E.bidOptions(g.hands[0], ctx0)[0]);
    E.applyBury(g, g.bankerSeat, Bot.chooseBury(g, g.bankerSeat));
    var ctx = Bot.ctxOf(g);
    var seat = g.turn;
    var cands = Bot._leadCandidates(g.hands[seat], ctx, g.hands, seat);
    cands.sort(function (a, b) { return Bot.scoreLead(b, g, seat, ctx, g.hands) - Bot.scoreLead(a, g, seat, ctx, g.hands); });
    var local = Bot.choosePlay(g, seat);
    var chosen = await AI.choosePlay(g, seat, local);
    assert(chosen && chosen.length, 'LLM 必须返回可出牌');
    assert(E.validatePlay(g.hands[seat], chosen, null, g.hands, seat, ctx).ok, 'LLM 选牌必须合法');
    var txt = function (id) { return E.cardText(E.parseCard(id)); };
    console.log('[OK] LLM 出牌：本地 ' + local.map(txt).join(' ') + ' → LLM ' + chosen.map(txt).join(' '));
    console.log('模型：' + AI.model() + '，出牌走LLM：' + AI.playEnabled());
}

(async function () {
    var brief = testBriefing();
    console.log('--- 战术简报示例（座位0视角）---\n' + brief + '\n---');
    testVoids();
    testParse();
    testCandidates();
    testSelfPlay();
    await testLLM();
    console.log('\nALL PASS');
})().catch(function (e) {
    console.error(e.stack || e);
    process.exit(1);
});
