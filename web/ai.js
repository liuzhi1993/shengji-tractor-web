/**
 * LLM 增强决策层（可选）
 *
 * 设计原则：
 *  1. 代码预计算「战术简报」（记牌、断门、队伍、分差、主牌控制），不让模型数牌；
 *  2. 候选集先经引擎 validatePlay 校验并标注语义，模型只在合法候选里选编号，
 *     因此机器人永远不会出非法牌；
 *  3. 分级控成本：叫主/扣底/领出/带分关键墩走「深思档」，普通跟牌走「快答档」，
 *     只有唯一合法出法时直接跳过 LLM；
 *  4. 两段式输出：先一句战术理由，再单独一行「选N」，理由仅用于可解释性，
 *     解析失败/超时/限流一律回退本地 AI；
 *  5. API key / 模型 / 端点全部来自环境变量，绝不写进代码或提交 git：
 *       RIVO_API_KEY   必填，未设置则整个模块停用，机器人回退本地 AI（零影响）
 *       RIVO_BASE_URL  默认 https://api.rivoapi.com/v1
 *       RIVO_MODEL     默认 gpt-5.6-sol
 *       RIVO_TIMEOUT   默认 6000 ms
 *       RIVO_PLAY      设为 1 才让 LLM 参与出牌（默认只参与叫主/扣底）
 */
var E = require('./public/engine.js');
var Bot = require('./bot.js');
var Brief = require('./briefing.js');

var API_KEY = process.env.RIVO_API_KEY || '';
var BASE_URL = (process.env.RIVO_BASE_URL || 'https://api.rivoapi.com/v1').replace(/\/$/, '');
var MODEL = process.env.RIVO_MODEL || 'gpt-5.6-sol';
var TIMEOUT = Number(process.env.RIVO_TIMEOUT) || 6000;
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

// 调用 LLM，返回文本；失败返回 null。opts 可覆盖 maxTokens / reasoningEffort / timeout。
async function callLLM(system, user, opts) {
    if (!API_KEY) return null;
    opts = opts || {};
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, opts.timeout || TIMEOUT);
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
                max_tokens: opts.maxTokens || 96,
                reasoning_effort: opts.reasoningEffort || 'low',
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

// 从「理由 + 选N」两段式文本中解析候选序号（0-based）；兼容旧的纯数字输出
function parseIndex(text, max) {
    if (!text) return -1;
    var m = text.match(/(?:选\s*择?|pick\s*[:：]?|option\s*[:：]?)\s*(\d+)/i)
        || text.match(/第\s*(\d+)\s*个/)
        || text.match(/(\d+)\s*(?:个|号)?\s*$/m)
        || text.match(/(\d+)/);
    if (!m) return -1;
    var n = parseInt(m[1], 10);
    if (/第\s*\d+\s*个/.test(m[0])) n -= 1; // "第4个" 是 1-based
    if (!isFinite(n) || n < 0 || n >= max) return -1;
    return n;
}

var SYSTEM = [
    '你是"升级/拖拉机"扑克牌高手，正在打四人两副牌的 2v2 对局。',
    '规则：80分不升级，每多40分升1级；抠底末墩翻倍；跟牌须同门同结构，主牌可将吃副牌；',
    '甩牌被同门同结构更大牌管住即失败，收回全部甩牌、强制改出最小被管组件并按张罚10分。',
    '队伍原则：庄家方守庄（不让闲家拿到80分），闲家方抢分争上台并争取末墩抠底；',
    '保护对家、不抢队友已领先的墩、对手领先时不垫分牌、能用小牌赢就不用大牌。',
    '我会给出公开局面（含记牌、断门、分差）与若干合法选项并编号。',
    '回答格式：第一行用不超过40字说明战术理由，第二行单独输出"选N"（N为选项编号，从0开始）。',
    '必须只给一个编号，不要解释选项列表。',
].join('\n');

function briefText(game, seat) {
    try {
        return Brief.build(game, seat).text;
    } catch (e) {
        return '';
    }
}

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
    if (usable.length <= 1) return localOpt;
    var cands = usable.map(function (o) {
        return { opt: o, desc: o.label + '（力度' + o.priority + '）' };
    });
    cands.push({ opt: null, desc: '不亮/不反' });
    var localIdx = cands.findIndex(function (c) { return c.opt === localOpt; });
    if (localIdx < 0) localIdx = cands.length - 1;

    var brief = briefText(game, seat);
    var user = [
        brief,
        '我的手牌：' + handText(hand),
        best ? '当前已有人亮主：' + best.label + '（力度' + best.priority + '）' : '目前无人亮主',
        '可选（编号:说明）：',
        cands.map(function (c, i) { return i + ': ' + c.desc; }).join('\n'),
        '先写一句战术理由，再单独一行输出"选N"。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user, { maxTokens: 160, reasoningEffort: 'low' });
    var idx = parseIndex(txt, cands.length);
    return idx >= 0 ? cands[idx].opt : localOpt;
}

/* ---------------- 扣底 ---------------- */
async function chooseBury(game, seat, localIds) {
    if (!API_KEY) return localIds;
    var ctx = Bot.ctxOf(game);
    var hand = game.hands[seat] || [];
    // 候选：本地方案 + 若干「把分牌换进底」/「多保主牌」变体，均为 8 张且来自手牌
    var variants = [localIds.slice()];
    var seen = {};
    seen[localIds.slice().sort().join(',')] = true;
    function addVariant(v) {
        if (v.length !== 8) return;
        var k = v.slice().sort().join(',');
        if (seen[k]) return;
        seen[k] = true;
        variants.push(v);
    }
    var pointCards = hand.filter(function (id) {
        var c = E.parseCard(id);
        return c.rank === 5 || c.rank === 10 || c.rank === 13;
    });
    var nonTrumpLow = hand.filter(function (id) {
        var c = E.parseCard(id);
        return !E.isTrump(c, ctx) && c.rank < 10;
    });
    for (var i = 0; i < Math.min(3, pointCards.length); i++) {
        var v = localIds.slice();
        var pos = v.indexOf(pointCards[i]);
        if (pos < 0 && nonTrumpLow.length) {
            var swap = nonTrumpLow.find(function (id) { return v.indexOf(id) >= 0; });
            if (swap != null) { v[v.indexOf(swap)] = pointCards[i]; addVariant(v); }
        }
    }
    // 保主变体：把本地要扣的主牌换成一张非主小牌
    var localTrumps = localIds.filter(function (id) { return E.isTrump(E.parseCard(id), ctx); });
    if (localTrumps.length && nonTrumpLow.length) {
        var v2 = localIds.slice();
        v2[v2.indexOf(localTrumps[0])] = nonTrumpLow[0];
        addVariant(v2);
    }
    if (variants.length <= 1) return localIds;

    var brief = briefText(game, seat);
    var user = [
        brief,
        '我的手牌：' + handText(hand),
        '可选的扣底方案（编号:牌，均为8张）：',
        variants.map(function (v, i) { return i + ': ' + handText(v); }).join('\n'),
        '原则：保主牌/王/级牌/对子，少扣分牌进底被对手抠底翻倍；同时别把能成型的牌拆散。',
        '先写一句战术理由，再单独一行输出"选N"。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user, { maxTokens: 160, reasoningEffort: 'low' });
    var idx = parseIndex(txt, variants.length);
    return idx >= 0 ? variants[idx] : localIds;
}

// 按「牌面」去重：两副牌同花色同点数的单张是两个不同 id，但作为出牌动作等价，
// 只保留一个代表，避免候选列表出现重复编号浪费模型注意力。
function dedupeByFace(cands) {
    var seen = {};
    var out = [];
    for (var i = 0; i < cands.length; i++) {
        var face = cands[i].ids.map(function (id) {
            var c = E.parseCard(id);
            return c.suit + (E.RANK_TEXT[c.rank] || String(c.rank));
        }).sort().join('+');
        var key = (cands[i].pattern ? cands[i].pattern.type : 'x') + '|' + face;
        if (seen[key]) continue;
        seen[key] = true;
        out.push(cands[i]);
    }
    return out;
}

/* ---------------- 出牌候选标注 ---------------- */
function annotateCandidates(game, seat, ctx, cands) {
    var lead = !game.trick;
    var trick = game.trick;
    var bestOther = -1;
    if (!lead) {
        trick.plays.forEach(function (p) {
            var sc = E.playScore(p, trick, ctx);
            if (sc > bestOther) bestOther = sc;
        });
    }
    return cands.slice(0, lead ? 28 : 20).map(function (c, i) {
        var ids = c.ids;
        var tags = [];
        var pts = E.cardsPoints(ids);
        if (pts > 0) tags.push('带' + pts + '分');
        var isTrump = ids.some(function (id) { return E.isTrump(E.parseCard(id), ctx); });
        if (isTrump) tags.push('含主牌');
        if (lead) {
            var t = c.pattern ? c.pattern.type : 'single';
            tags.unshift(t === 'throw' ? '甩牌' : t === 'tractor' ? '连对' : t === 'pair' ? '对子' : '单张');
            if (c.penalty > 0) tags.push('甩牌可能被管' + c.penalty + '张(罚' + (c.penalty * 10) + '分)');
        } else {
            var myScore = E.playScore({ seat: seat, cards: ids }, trick, ctx);
            tags.unshift(myScore > bestOther ? '能赢本墩' : '赢不了');
        }
        return { ids: ids, line: i + ': ' + handText(ids) + '（' + tags.join('，') + '）' };
    });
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
    // 唯一合法出法：直接跳过 LLM，省时省 token
    if (cands.length <= 1) return localIds;

    // 按本地评分排序，保证高质量候选在前，再截取标注
    var lead = !game.trick;
    cands = cands.slice().sort(function (a, b) {
        var sa = lead ? Bot.scoreLead(a, game, seat, ctx, game.hands) : Bot.scoreFollow(a.ids, game, seat, ctx);
        var sb = lead ? Bot.scoreLead(b, game, seat, ctx, game.hands) : Bot.scoreFollow(b.ids, game, seat, ctx);
        return sb - sa;
    });
    cands = dedupeByFace(cands);
    var use = annotateCandidates(game, seat, ctx, cands);
    if (use.length <= 1) return localIds;

    // 分级：领出 / 带分墩 = 深思档；普通跟牌 = 快答档
    var trickPts = game.trick ? E.cardsPoints(game.trick.plays.reduce(function (acc, p) { return acc.concat(p.cards); }, [])) : 0;
    var deep = lead || trickPts >= 10;
    var brief = briefText(game, seat);
    var trickDesc = game.trick
        ? '当前墩已出：' + game.trick.plays.map(function (p) { return p.seat + '号=' + handText(p.cards); }).join('；')
        : '我领出（牌权在我）';
    var user = [
        brief,
        '我的手牌：' + handText(hand),
        trickDesc,
        '合法出牌选项（编号:牌，含客观标注）：',
        use.map(function (u) { return u.line; }).join('\n'),
        deep ? '这是关键决策，请结合记牌与队伍目标仔细权衡。' : '跟牌只需按队策快速选择。',
        '先写一句战术理由，再单独一行输出"选N"。',
    ].join('\n');
    var txt = await callLLM(SYSTEM, user, {
        maxTokens: deep ? 160 : 96,
        reasoningEffort: 'low',
        timeout: deep ? Math.max(TIMEOUT, 9000) : TIMEOUT,
    });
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
    parseIndex: parseIndex,
};
