/**
 * LLM 增强决策层（可选）
 *
 * 设计原则：
 *  1. 大模型只在「合法候选集」里挑选，返回候选序号 —— 因此机器人永远不会出非法牌。
 *  2. API key / 模型 / 端点全部来自环境变量，绝不写进代码或提交 git：
 *       RIVO_API_KEY   必填，未设置则整个模块停用，机器人回退本地 AI（零影响）
 *       RIVO_BASE_URL  默认 https://api.rivoapi.com/v1
 *       RIVO_MODEL     默认 gpt-6.1-terra
 *       RIVO_TIMEOUT   默认 8000 ms
 *  3. 任何失败（网络、超时、限流、返回无法解析）都回退本地 AI 决策。
 */

var E = require('./public/engine.js');
var Bot = require('./bot.js');

var API_KEY = process.env.RIVO_API_KEY || '';
var BASE_URL = (process.env.RIVO_BASE_URL || 'https://api.rivoapi.com/v1').replace(/\/$/, '');
var MODEL = process.env.RIVO_MODEL || 'gpt-5.6-sol';
var TIMEOUT = Number(process.env.RIVO_TIMEOUT) || 6000;
// 出牌每局上百次，逐次调 LLM 会非常慢（每步数秒）。默认只让 LLM 参与叫主/扣底，
// 出牌用本地 AI（快）。设置 RIVO_PLAY=1 才让 LLM 也参与出牌。
var USE_LLM_PLAY = process.env.RIVO_PLAY === '1';

function enabled() {
    return !!API_KEY;
}

function cardText(id) {
    try {
        return E.cardText(E.parseCard(id));
    } catch (e) {
        return String(id);
    }
}

function handText(ids) {
    return (ids || []).map(cardText).join(' ');
}

// 调用 LLM，返回文本；失败返回 null
async function callLLM(system, user) {
    if (!API_KEY) return null;
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT);
    try {
        var resp = await fetch(BASE_URL + '/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + API_KEY,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: MODEL,
                messages: [
                    { role: 'system', content: system },
                    { role: 'user', content: user },
                ],
                temperature: 0.2,
                max_tokens: 64,
                reasoning_effort: 'low',
            }),
            signal: ctrl.signal,
        });
        if (!resp.ok) return null;
        var data = await resp.json();
        var choice = data && data.choices && data.choices[0];
        return choice && choice.message ? String(choice.message.content || '') : null;
    } catch (e) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// 从 LLM 文本中解析候选序号（0-based）；支持"3"/"选3"/"序号 3"/"第4个"等
function parseIndex(text, max) {
    if (!text) return -1;
    var m = text.match(/(?:第\s*)?(\d+)\s*(?:个|号)?/);
    if (!m) return -1;
    var n = parseInt(m[1], 10);
    // "第4个"是 1-based，其余约定 0-based；这里统一：若文本含"第...个"则减一
    if (/第\s*\d+\s*个/.test(text)) n -= 1;
    if (!isFinite(n) || n < 0 || n >= max) return -1;
    return n;
}

var SYSTEM = [
    '你是"升级/拖拉机"扑克牌高手。',
    '我会列出若干个合法选项并编号，你只需回复要选的选项序号（从0开始的数字），不要解释。',
    '必须只输出一个数字。',
].join('\n');

/* ---------------- 叫主 ---------------- */
async function chooseBid(game, seat, localOpt) {
    if (!API_KEY) return localOpt;
    var ctx = Bot.ctxOf(game);
    var hand = game.hands[seat] || [];
    var opts = E.bidOptions(hand, ctx);
    var best = game.bid && game.bid.best;
    var bestPrio = best ? best.priority : 0;
    var usable = opts.filter(function (o) {
        if (o.priority <= bestPrio) return false;
        if (best && best.seat === seat && o.suit !== best.suit) return false;
        return true;
    });
    // 候选 = 可用选项 + 一个"不亮"选项（末尾）
    var cands = usable.map(function (o) {
        return { opt: o, desc: o.label + '（力度' + o.priority + '）' };
    });
    cands.push({ opt: null, desc: '不亮/不反' });
    var localIdx = cands.findIndex(function (c) { return c.opt === localOpt; });
    if (localIdx < 0) localIdx = cands.length - 1;

    var user = [
        '当前打 ' + E.levelText(game.levelRank) + '，我手牌：' + handText(hand),
        best ? '当前已有人亮主：' + best.label + '（力度' + best.priority + '）' : '目前无人亮主',
        '可选（编号:说明）：',
        cands.map(function (c, i) { return i + ': ' + c.desc; }).join('\n'),
        '请回复要选的编号。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user);
    var idx = parseIndex(txt, cands.length);
    return idx >= 0 ? cands[idx].opt : localOpt;
}

/* ---------------- 扣底 ---------------- */
async function chooseBury(game, seat, localIds) {
    if (!API_KEY) return localIds;
    var ctx = Bot.ctxOf(game);
    var hand = game.hands[seat] || [];
    // 候选：本地方案 + 2 个"把某张分牌也扣进去"的变体（保证仍是 8 张、来自手牌）
    var pool = hand.slice();
    var variants = [localIds.slice()];
    var pointCards = pool.filter(function (id) {
        var c = E.parseCard(id);
        return c.rank === 5 || c.rank === 10 || c.rank === 13;
    });
    for (var i = 0; i < Math.min(2, pointCards.length); i++) {
        var v = localIds.slice();
        var pos = v.indexOf(pointCards[i]);
        if (pos < 0) {
            // 换掉一张本地要扣的最低价值牌
            v[0] = pointCards[i];
        }
        variants.push(v);
    }
    var user = [
        '打 ' + E.levelText(game.levelRank) + '，主牌：' + (game.trumpSuit === 'NT' ? '无主' : E.SUIT_TEXT[game.trumpSuit]),
        '我手牌：' + handText(hand),
        '可选的扣底方案（编号:牌）：',
        variants.map(function (v, i2) { return i2 + ': ' + handText(v); }).join('\n'),
        '原则：保主牌/王/大牌/对子，少扣分牌进底被对手抠底翻倍。请回复编号。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user);
    var idx = parseIndex(txt, variants.length);
    return idx >= 0 ? variants[idx] : localIds;
}

/* ---------------- 出牌 ---------------- */
async function choosePlay(game, seat, localIds) {
    if (!API_KEY || !USE_LLM_PLAY) return localIds;
    var ctx = Bot.ctxOf(game);
    var hand = game.hands[seat] || [];
    var cands = game.trick
        ? Bot._followCandidates(hand, game.trick, ctx, game.hands, seat)
        : Bot._leadCandidates(hand, ctx, game.hands, seat);
    if (!cands.length) return localIds;
    // 候选过多时只取前 12 个（已按引擎顺序，含本地最优在前）
    var use = cands.slice(0, 12);
    var lead = !game.trick;
    var lines = use.map(function (c, i) {
        var sc = lead ? Bot.scoreLead(c, game, seat, ctx, game.hands) : Bot.scoreFollow(c.ids, game, seat, ctx);
        return i + ': ' + handText(c.ids) + '（本地评分' + sc.toFixed(1) + '）';
    });
    var trickDesc = game.trick
        ? '当前墩已出：' + game.trick.plays.map(function (p) { return p.seat + '=' + handText(p.cards); }).join('；')
        : '我领出';
    var user = [
        '打 ' + E.levelText(game.levelRank) + '，主牌：' + (game.trumpSuit === 'NT' ? '无主' : E.SUIT_TEXT[game.trumpSuit]),
        '我手牌：' + handText(hand),
        trickDesc,
        '合法出牌选项（编号:牌）：',
        lines.join('\n'),
        '原则：跟牌能赢就赢且用小牌赢，队友领先别抢、对手领先别垫分；领出打对子/连对抢牌权。请回复编号。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user);
    var idx = parseIndex(txt, use.length);
    return idx >= 0 ? use[idx].ids : localIds;
}

module.exports = {
    enabled: enabled,
    model: function () { return MODEL; },
    playEnabled: function () { return USE_LLM_PLAY; },
    chooseBid: chooseBid,
    chooseBury: chooseBury,
    choosePlay: choosePlay,
};
