/**
 * 升级（拖拉机）网页版服务端 v2
 *
 * 单端口 HTTP：静态页面 + JSON API + 长轮询同步。
 * 规则全部在服务端执行（引擎复用 public/engine.js），每个玩家只拿到自己的手牌，
 * 观战者拿到全部手牌与底牌。房间状态放内存，附带 JSON 落盘兜底（重启可恢复）。
 *
 * 流程：建房/加入 → 大厅选座（决定队友）→ 各自准备 → 4 人全部准备自动发牌 → 出牌 → 结算
 *
 * 接口：
 *   POST /api/create  { name }                    → { code, token, seat }
 *   POST /api/join    { code, name, token? }      → { seat, token } | { error, spectate?, reason? }
 *   POST /api/action  { code, token, action }     → { ok, version } | { ok:false, error }
 *   GET  /api/state   ?code=&token=&role=&since=  → 长轮询，version 变了才返回
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const E = require('./public/engine.js');
const Bot = require('./bot.js');
const AI = require('./ai.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = process.env.SHENGJI_DATA || path.join(__dirname, 'data', 'rooms.json');
const LOG_DIR = path.join(path.dirname(DATA_FILE), 'logs');
const NO_PERSIST = process.env.SHENGJI_NO_PERSIST === '1';
const ROOM_TTL = 3 * 60 * 60 * 1000;
const POLL_TIMEOUT = 20000;
const MAX_BODY = 64 * 1024;
const MAX_MEMBERS = 4;
// 亮主阶段：发牌后无人亮主的等待时间；有人亮牌后留给其他人反主的时间；埋底超时
const BID_FIRST_MS = 15000;
const BID_REVERSE_MS = 10000;
const BURY_MS = 20000;
// 机器人按座位使用固定方位名（东/南/西/北），避免"机器人1/2/3"这种编号
const BOT_NAMES = ['东方', '南方', '西方', '北方'];

const rooms = new Map();

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
};

function clone(x) {
    return JSON.parse(JSON.stringify(x));
}

function randomToken() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function randomCode() {
    let code;
    do {
        code = String(Math.floor(Math.random() * 900000) + 100000);
    } while (rooms.has(code));
    return code;
}

function seatViews(room) {
    const arr = [];
    for (let i = 0; i < 4; i++) {
        const m = room.members.find((x) => x.seat === i);
        arr.push({
            seat: i,
            name: m ? m.name : '',
            uid: m ? 'u' + i : '',
            ready: !!(m && m.ready),
            isBot: !!(m && m.isBot),
        });
    }
    return arr;
}

function waitingGame(room) {
    const seats = seatViews(room);
    const g = E.createGame({
        seatNames: seats.map((s, i) => s.name || '玩家' + (i + 1)),
    });
    g.phase = 'waiting';
    return g;
}

/* ---------------- 落盘兜底 ---------------- */

let saveTimer = null;

function scheduleSave() {
    if (NO_PERSIST || saveTimer) return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        saveNow();
    }, 400);
    if (saveTimer.unref) saveTimer.unref();
}

function saveNow() {
    if (NO_PERSIST) return;
    try {
        fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
        const arr = [];
        for (const r of rooms.values()) {
            arr.push({
                code: r.code,
                version: r.version,
                status: r.status,
                createdAt: r.createdAt,
                updatedAt: r.updatedAt,
                members: r.members,
                game: r.game,
                log: r.log,
                deadline: r.deadline || null,
            });
        }
        fs.writeFileSync(DATA_FILE, JSON.stringify(arr));
    } catch (e) {
        // 落盘失败不影响游戏
    }
}

// 每局结束把完整日志单独存一份（含发牌快照与每一步操作，可离线复盘）
function saveLogFile(room) {
    if (NO_PERSIST) return;
    try {
        fs.mkdirSync(LOG_DIR, { recursive: true });
        const file = path.join(LOG_DIR, room.code + '.json');
        fs.writeFileSync(
            file,
            JSON.stringify({
                code: room.code,
                savedAt: Date.now(),
                seats: seatViews(room),
                log: room.log,
            })
        );
    } catch (e) {
        // 忽略
    }
}

function loadRooms() {
    if (NO_PERSIST) return;
    try {
        const raw = fs.readFileSync(DATA_FILE, 'utf8');
        const arr = JSON.parse(raw);
        const now = Date.now();
        arr.forEach((r) => {
            if (!r || !r.code || !r.game || !Array.isArray(r.members)) return;
            if (now - (r.updatedAt || 0) > ROOM_TTL) return;
            r.waiters = new Set();
            if (!r.log || !Array.isArray(r.log.rounds)) r.log = { rounds: [] };
            resetBotState(r);
            // 恢复的房间若正处于亮主/埋底阶段但没有倒计时，补一个，避免卡死
            if (r.status === 'playing' && r.game) {
                if (r.game.phase === 'bidding' && !r.deadline) armBid(r, BID_FIRST_MS);
                else if (r.game.phase === 'bury' && !r.deadline) armBury(r, BURY_MS);
            }
            rooms.set(r.code, r);
        });
    } catch (e) {
        // 没有历史数据
    }
}

/* ---------------- 房间 / 大厅 ---------------- */

function createRoom(name) {
    const code = randomCode();
    const token = randomToken();
    const room = {
        code,
        version: 1,
        status: 'waiting',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        members: [{ token, name: name || '玩家', seat: -1, ready: false }],
        game: null,
        log: { rounds: [] },
        waiters: new Set(),
    };
    room.game = waitingGame(room);
    rooms.set(code, room);
    scheduleSave();
    return { code, token, seat: -1 };
}

function joinRoom(code, name, token) {
    const room = rooms.get(code);
    if (!room) return { error: '房间不存在，检查一下房间号' };

    // 老玩家重连：token 对得上就回原座位/原准备状态
    if (token) {
        const mine = room.members.find((m) => m.token && m.token === token);
        if (mine) return { seat: mine.seat, token: mine.token, rejoined: true };
    }
    if (room.status !== 'waiting') {
        return { error: '这局已经开始了，可以点「观战」', spectate: true, reason: 'started' };
    }
    if (room.members.length >= MAX_MEMBERS) {
        return { error: '房间已满，可以点「观战」', spectate: true, reason: 'full' };
    }

    const tk = randomToken();
    room.members.push({ token: tk, name: name || '玩家', seat: -1, ready: false });
    bump(room);
    return { seat: -1, token: tk };
}

/* ---------------- 阶段倒计时 ---------------- */
// room.deadline = { type:'bid'|'bury', at:<ms> }，随房间持久化；统一 tick 到点推进，重启可恢复

function armBid(room, ms) {
    room.deadline = { type: 'bid', at: Date.now() + ms };
}
function armBury(room, ms) {
    room.deadline = { type: 'bury', at: Date.now() + ms };
}
function clearDeadline(room) {
    room.deadline = null;
}

// 超时自动扣底：从庄家手牌里挑副牌（非主牌）中点数最小的 8 张；不足则再从主牌里从小到大补
function autoBuryIds(game) {
    const seat = game.bankerSeat;
    const ctx = { trumpSuit: game.trumpSuit, levelRank: game.levelRank };
    const hand = (game.hands[seat] || []).map(E.parseCard);
    const suitOrder = { S: 0, H: 1, C: 2, D: 3, J: 4 };
    hand.sort((a, b) => {
        const ta = E.isTrump(a, ctx) ? 1 : 0;
        const tb = E.isTrump(b, ctx) ? 1 : 0;
        if (ta !== tb) return ta - tb; // 副牌优先
        if (a.rank !== b.rank) return a.rank - b.rank; // 从小到大
        return suitOrder[a.suit] - suitOrder[b.suit];
    });
    return hand.slice(0, 8).map((c) => c.id);
}

function fireDeadline(room) {
    const d = room.deadline;
    if (!d || room.status !== 'playing') return;
    const g = room.game;
    if (d.type === 'bid' && g.phase === 'bidding') {
        // 无人亮主 → 直接无主结算庄家；有人亮牌但无人反 → 锁定当前亮主
        E.finishBidding(g);
        const cur = room.log.rounds[room.log.rounds.length - 1];
        if (cur) cur.steps.push({ type: 'finishBid', seat: null, trick: 0 });
        armBury(room, BURY_MS);
        bump(room);
    } else if (d.type === 'bury' && g.phase === 'bury') {
        const ids = autoBuryIds(g);
        const res = E.applyBury(g, g.bankerSeat, ids);
        if (res.ok) {
            const cur = room.log.rounds[room.log.rounds.length - 1];
            if (cur) cur.steps.push({ type: 'bury', seat: g.bankerSeat, ids, trick: 0, auto: true });
        }
        clearDeadline(room);
        bump(room);
    } else {
        clearDeadline(room);
    }
}

function startGame(room) {
    const seats = seatViews(room);
    room.game.seatNames = seats.map((s, i) => s.name || '玩家' + (i + 1));
    E.dealRound(room.game);
    room.status = 'playing';
    room.log = { rounds: [{ round: room.game.round, deal: clone(room.game), steps: [] }] };
    resetBotState(room);
    armBid(room, BID_FIRST_MS);
}

/* ---------------- 动作分发 ---------------- */

function handleLobbyAction(room, member, action) {
    const type = action.type;

    if (type === 'sit') {
        const seat = Number(action.seat);
        if (!(seat >= 0 && seat < 4)) return { ok: false, message: '座位无效' };
        const occ = room.members.find((m) => m.seat === seat && m !== member);
        if (occ) return { ok: false, message: '这个座位已经有人了' };
        if (member.seat === seat) return { ok: true };
        member.seat = seat;
        member.ready = false;
        return { ok: true };
    }

    if (type === 'ready') {
        if (member.seat < 0) return { ok: false, message: '先选一个座位' };
        member.ready = !!action.value;
        maybeStartWhenReady(room);
        return { ok: true };
    }

    // 手动添加一个机器人到空座位（房主或任意玩家均可添加）
    if (type === 'addBot') {
        const taken = room.members.filter((m) => m.seat >= 0).map((m) => m.seat);
        // 从后往前占空位，给真人留出前面的座位（尤其 0 号"我"位）
        let seat = -1;
        for (let s = MAX_MEMBERS - 1; s >= 0; s--) {
            if (taken.indexOf(s) < 0) {
                seat = s;
                break;
            }
        }
        if (seat < 0) return { ok: false, message: '没有空座位了' };
        // 按座位分配固定方位名，移除再添加不会重名
        room.members.push({
            token: randomToken(),
            name: BOT_NAMES[seat],
            seat: seat,
            ready: true,
            isBot: true,
        });
        maybeStartWhenReady(room);
        return { ok: true };
    }

    // 移除一个机器人（只在大厅、且该座位确为机器人时）
    if (type === 'removeBot') {
        const seat = Number(action.seat);
        const bot = room.members.find((m) => m.isBot && m.seat === seat);
        if (!bot) return { ok: false, message: '这个座位不是机器人' };
        room.members = room.members.filter((m) => m !== bot);
        return { ok: true };
    }

    if (type === 'leaveRoom') {
        room.members = room.members.filter((m) => m !== member);
        room.game = waitingGame(room);
        return { ok: true };
    }

    return { ok: false, message: '牌局还没开始，先选座准备' };
}

// 4 个座位都被占满（真人或机器人）且全部准备时自动开局
function maybeStartWhenReady(room) {
    if (room.members.length !== MAX_MEMBERS) return;
    const occupied = room.members.filter((m) => m.seat >= 0);
    if (occupied.length !== MAX_MEMBERS) return;
    if (!room.members.every((m) => m.seat >= 0 && m.ready)) return;
    startGame(room);
    scheduleBotTurn(room);
}

function handleGameAction(room, member, action) {
    const g = room.game;
    const seat = member.seat;
    const type = action.type;

    if (type === 'leaveRoom') return { ok: true };
    if (seat < 0) return { ok: false, message: '你没有座位' };

    const curRound = () => room.log.rounds[room.log.rounds.length - 1];

    if (type === 'bid') {
        let opt = null;
        if (action.option) {
            const ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
            const opts = E.bidOptions(g.hands[seat], ctx);
            const o = action.option;
            opt = opts.find((x) => x.priority === o.priority && x.suit === o.suit && x.label === o.label);
            if (!opt) return { ok: false, message: '亮主选项无效' };
        }
        const wasBidding = g.phase === 'bidding';
        const res = E.applyBid(g, seat, opt);
        if (!res.ok) return res;
        curRound().steps.push({
            type: 'bid',
            seat,
            option: opt ? { priority: opt.priority, suit: opt.suit, cards: opt.cards, label: opt.label } : null,
            trick: 0,
        });
        // 有人亮/反主成功：给还没表态的人 10 秒反主窗口；若已进埋底则改为 20 秒扣底倒计时
        if (wasBidding && g.phase === 'bury') armBury(room, BURY_MS);
        else if (opt && g.phase === 'bidding') armBid(room, BID_REVERSE_MS);
        return { ok: true };
    }

    if (type === 'bury') {
        const ids = (action.ids || []).slice();
        const res = E.applyBury(g, seat, ids);
        if (!res.ok) return res;
        curRound().steps.push({ type: 'bury', seat, ids, trick: 0 });
        clearDeadline(room);
        return { ok: true };
    }

    if (type === 'play') {
        const ids = (action.ids || []).slice();
        // 墩号必须在出牌前算：第 4 张出完引擎会立刻把这一墩记进 history
        const trickNo = g.history.length + 1;
        const res = E.applyPlay(g, seat, ids);
        if (!res.ok) return res;
        // 甩牌失败时引擎会收回全部甩牌、强制改出最小被管组件，日志记录实际打出的牌
        const step = { type: 'play', seat, ids: res.playedIds || ids, trick: trickNo };
        if (res.throwFail) step.throwFail = res.throwFail;
        curRound().steps.push(step);
        return { ok: true, throwFail: res.throwFail || null };
    }

    if (type === 'advance') {
        if (!g.trick || !g.trick.done) return { ok: false, message: '这一墩还没打完' };
        const winner = g.trick.winner;
        const points = g.trick.points;
        const trickNo = g.history.length;
        const res = E.advanceTrick(g);
        if (!res.ok) return res;
        curRound().steps.push({ type: 'advance', seat, winner, points, trick: trickNo });
        return { ok: true };
    }

    if (type === 'nextRound') {
        if (!g.result) return { ok: false, message: '本局还没结束' };
        if (g.result.gameOver) return { ok: false, message: '整局已结束' };
        E.nextRound(g);
        room.log.rounds.push({ round: g.round, deal: clone(g), steps: [] });
        resetBotState(room);
        if (g.phase === 'bidding') armBid(room, BID_FIRST_MS);
        else clearDeadline(room);
        return { ok: true };
    }

    if (type === 'restart') {
        // 回到大厅：保留座位，重置准备状态，重新选座/准备后开新一局
        room.status = 'waiting';
        room.members.forEach((m) => {
            m.ready = false;
        });
        room.game = waitingGame(room);
        room.log = { rounds: [] };
        clearDeadline(room);
        return { ok: true };
    }

    return { ok: false, message: '未知操作' };
}

/* ---------------- 机器人自动行动 ---------------- */
// 机器人走与玩家完全相同的引擎动作，只是决策由本地 AI 给出。
// 通过 250ms 的 tick 轮询驱动，带 BOT_THINK_MS 思考延时，重启后可恢复。

const BOT_THINK_MS = 550;

function botMemberAt(room, seat) {
    return room.members.find((m) => m.isBot && m.seat === seat);
}

function roomHasBot(room) {
    return room.members.some((m) => m.isBot);
}

function resetBotState(room) {
    room.botBidDone = {};
    room.botActionAt = 0;
}

// 返回当前应当执行的机器人动作，没有则 null
function nextBotAction(room) {
    if (room.status !== 'playing') return null;
    const g = room.game;
    if (!g) return null;

    if (g.phase === 'bidding') {
        if (!room.botBidDone) room.botBidDone = {};
        for (let s = 0; s < 4; s++) {
            if (botMemberAt(room, s) && !room.botBidDone[s]) return { seat: s, type: 'bid' };
        }
        return null;
    }

    if (g.phase === 'bury') {
        if (g.bankerSeat != null && botMemberAt(room, g.bankerSeat)) {
            return { seat: g.bankerSeat, type: 'bury' };
        }
        return null;
    }

    if (g.phase === 'play') {
        if (g.trick && g.trick.done) {
            if (botMemberAt(room, g.trick.winner)) {
                return { seat: g.trick.winner, type: 'advance' };
            }
            return null;
        }
        if (botMemberAt(room, g.turn)) return { seat: g.turn, type: 'play' };
        return null;
    }

    return null;
}

// 执行一步机器人动作（复用引擎与日志，行为与玩家一致）
// LLM 增强层（若配置了 RIVO_API_KEY）只从合法候选里挑选，失败自动回退本地 AI。
async function runBotAction(room, act) {
    const g = room.game;
    const seat = act.seat;
    const mem = botMemberAt(room, seat);
    if (!mem) return;
    const curRound = () => room.log.rounds[room.log.rounds.length - 1];

    if (act.type === 'bid') {
        const ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
        const localOpt = Bot.chooseBid(g, seat);
        const opt = await AI.chooseBid(g, seat, localOpt);
        const wasBidding = g.phase === 'bidding';
        const res = E.applyBid(g, seat, opt);
        if (!res.ok) return;
        if (!room.botBidDone) room.botBidDone = {};
        room.botBidDone[seat] = true;
        curRound().steps.push({
            type: 'bid',
            seat,
            option: opt ? { priority: opt.priority, suit: opt.suit, cards: opt.cards, label: opt.label } : null,
            trick: 0,
        });
        if (wasBidding && g.phase === 'bury') armBury(room, BURY_MS);
        else if (opt && g.phase === 'bidding') armBid(room, BID_REVERSE_MS);
    } else if (act.type === 'bury') {
        const localIds = Bot.chooseBury(g, seat);
        const ids = await AI.chooseBury(g, seat, localIds);
        const res = E.applyBury(g, seat, ids);
        if (!res.ok) return;
        curRound().steps.push({ type: 'bury', seat, ids, trick: 0 });
        clearDeadline(room);
    } else if (act.type === 'play') {
        const localIds = Bot.choosePlay(g, seat);
        const ids = await AI.choosePlay(g, seat, localIds);
        if (!ids) return;
        const trickNo = g.history.length + 1;
        const res = E.applyPlay(g, seat, ids);
        if (!res.ok) return;
        const step = { type: 'play', seat, ids: res.playedIds || ids, trick: trickNo };
        if (res.throwFail) step.throwFail = res.throwFail;
        curRound().steps.push(step);
    } else if (act.type === 'advance') {
        const winner = g.trick.winner;
        const points = g.trick.points;
        const trickNo = g.history.length;
        const res = E.advanceTrick(g);
        if (!res.ok) return;
        curRound().steps.push({ type: 'advance', seat, winner, points, trick: trickNo });
    }

    if (g.phase === 'result' || g.phase === 'gameover') saveLogFile(room);
}

// 由 tick 调用：安排并执行机器人的下一步（带思考延时）
function scheduleBotTurn(room) {
    if (!roomHasBot(room) || room.status !== 'playing') return;
    if (room.botBusy || room.botActionAt) return; // 已在思考/执行/等待 LLM
    const act = nextBotAction(room);
    if (!act) return;
    room.botActionAt = Date.now() + BOT_THINK_MS;
    const timer = setTimeout(async () => {
        if (room.botBusy) return;
        room.botBusy = true;
        room.botActionAt = 0;
        try {
            if (room.status !== 'playing') return;
            const cur = nextBotAction(room); // 重新取，避免期间状态变化导致动作失效
            if (!cur) return;
            try {
                await runBotAction(room, cur);
            } catch (e) {
                // 机器人出错不应卡死牌局：清掉该步状态，让 tick 重试或交给倒计时
                if (cur.type === 'bid' && room.botBidDone) room.botBidDone[cur.seat] = true;
            }
        } finally {
            room.botBusy = false;
            bump(room);
        }
    }, BOT_THINK_MS);
    if (timer.unref) timer.unref();
}

// 按视角裁剪：玩家只看到自己的手牌（别人手牌长度保留、内容置空），观战者看全部
// 日志：观战者随时可看；玩家要等本局结束（result/gameover）才下发，避免提前泄露底牌
function viewOf(room, role, seat) {
    const g = clone(room.game);
    if (role !== 'spectator') {
        for (let s = 0; s < 4; s++) {
            if (s === seat) continue;
            g.hands[s] = (g.hands[s] || []).map(() => null);
        }
        // 底牌：庄家在埋底/出牌后可以看底（埋底前是拿到的 8 张底牌，埋底后是自己扣的 8 张）；
        // 亮主阶段（含第 2 局起庄家已确定时）仍不可见，避免提前泄露
        const bankerCanSee =
            g.bankerSeat === seat &&
            (g.phase === 'bury' || g.phase === 'play' || g.phase === 'result' || g.phase === 'gameover');
        if (!bankerCanSee) g.kitty = (g.kitty || []).map(() => null);
        // 甩牌失败时收回的牌回到甩牌者手牌：除本人外不泄露具体牌 id（只保留长度供提示）
        const tf = g.trick && g.trick.throwFail;
        if (tf && tf.seat !== seat) tf.thrownIds = (tf.thrownIds || []).map(() => null);
    }
    const out = {
        code: room.code,
        mode: 'cloud',
        version: room.version,
        status: room.status,
        seats: seatViews(room),
        members: room.members.map((m) => ({ name: m.name, seat: m.seat, ready: !!m.ready, isBot: !!m.isBot })),
        game: g,
        deadline: room.deadline
            ? { type: room.deadline.type, at: room.deadline.at, serverNow: Date.now() }
            : null,
    };
    const phase = room.game && room.game.phase;
    const canSeeLog = role === 'spectator' || phase === 'result' || phase === 'gameover';
    if (canSeeLog && room.log && room.log.rounds.length) out.log = room.log;
    return out;
}

function bump(room) {
    room.version += 1;
    room.updatedAt = Date.now();
    notify(room);
    scheduleSave();
}

/* ---------------- 长轮询 ---------------- */

function notify(room) {
    for (const w of Array.from(room.waiters)) {
        if (room.version > w.since) finishWaiter(room, w);
    }
}

function statePayload(room, viewer) {
    return {
        version: room.version,
        room: viewOf(room, viewer.role, viewer.seat),
        you: viewer,
    };
}

// 长轮询返回时必须按「此刻」的成员表重新定位视角：
// 等待期间玩家可能刚入座/换座，不能沿用发起请求时的旧座位号
function viewerOf(room, role, token) {
    if (role === 'spectator') return { role: 'spectator', seat: 0 };
    const mine = token ? room.members.find((m) => m.token && m.token === token) : null;
    return { role: 'player', seat: mine ? mine.seat : -1 };
}

function finishWaiter(room, w) {
    if (w.done) return;
    w.done = true;
    clearTimeout(w.timer);
    room.waiters.delete(w);
    sendJson(w.res, 200, statePayload(room, viewerOf(room, w.role, w.token)));
}

/* ---------------- HTTP ---------------- */

function sendJson(res, status, obj) {
    if (res.writableEnded) return;
    const body = JSON.stringify(obj);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
    });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => {
            size += c.length;
            if (size > MAX_BODY) {
                req.destroy();
                return;
            }
            chunks.push(c);
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (e) {
                resolve({});
            }
        });
        req.on('error', () => resolve({}));
    });
}

function resolveViewer(room, url) {
    const role = url.searchParams.get('role') === 'spectator' ? 'spectator' : 'player';
    if (role === 'spectator') return { role, seat: 0 };
    const token = url.searchParams.get('token') || '';
    const mine = token ? room.members.find((m) => m.token && m.token === token) : null;
    if (!mine) return null;
    return { role: 'player', seat: mine.seat };
}

function handleApi(req, res, url) {
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/state') {
        const code = url.searchParams.get('code') || '';
        const room = rooms.get(code);
        if (!room) return sendJson(res, 404, { error: '房间不存在' });
        const viewer = resolveViewer(room, url);
        if (!viewer) return sendJson(res, 403, { error: '你不在这个房间里' });
        const since = Number(url.searchParams.get('since') || 0);

        if (room.version > since) {
            return sendJson(res, 200, statePayload(room, viewer));
        }
        const w = {
            res,
            role: viewer.role,
            token: url.searchParams.get('token') || '',
            since,
            done: false,
            timer: null,
        };
        w.timer = setTimeout(() => {
            if (!w.done) finishWaiter(room, w);
        }, POLL_TIMEOUT);
        if (w.timer.unref) w.timer.unref();
        room.waiters.add(w);
        req.on('close', () => {
            if (w.done) return;
            w.done = true;
            clearTimeout(w.timer);
            room.waiters.delete(w);
        });
        return;
    }

    if (req.method === 'POST' && pathname === '/api/create') {
        return readBody(req).then((body) => {
            const name = String(body.name || '').trim().slice(0, 8);
            sendJson(res, 200, createRoom(name));
        });
    }

    if (req.method === 'POST' && pathname === '/api/join') {
        return readBody(req).then((body) => {
            const code = String(body.code || '').trim();
            const name = String(body.name || '').trim().slice(0, 8);
            const token = String(body.token || '');
            sendJson(res, 200, joinRoom(code, name, token));
        });
    }

    if (req.method === 'POST' && pathname === '/api/action') {
        return readBody(req).then((body) => {
            const room = rooms.get(String(body.code || ''));
            if (!room) return sendJson(res, 404, { ok: false, error: '房间不存在' });
            const token = String(body.token || '');
            const member = token ? room.members.find((m) => m.token && m.token === token) : null;
            if (!member) return sendJson(res, 403, { ok: false, error: '你不在这个房间里' });

            const action = body.action || {};
            const result =
                room.status === 'waiting'
                    ? handleLobbyAction(room, member, action)
                    : handleGameAction(room, member, action);
            if (!result.ok) {
                return sendJson(res, 200, { ok: false, error: result.message || '操作失败' });
            }
            bump(room);
            if (room.status === 'playing' && (room.game.phase === 'result' || room.game.phase === 'gameover')) {
                saveLogFile(room);
            }
            sendJson(res, 200, { ok: true, version: room.version });
        });
    }

    sendJson(res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.join(PUBLIC_DIR, path.normalize(rel));
    if (file.indexOf(PUBLIC_DIR) !== 0) {
        res.writeHead(403);
        return res.end('forbidden');
    }
    fs.readFile(file, (err, buf) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            return res.end('not found');
        }
        const ext = path.extname(file).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            // 代码/样式每次都校验，避免发布新版本后用户仍拿到浏览器缓存的旧文件
            'Cache-Control': 'no-cache',
        });
        res.end(buf);
    });
}

let tickStarted = false;
function startDeadlineTick() {
    if (tickStarted) return;
    tickStarted = true;
    const timer = setInterval(() => {
        const now = Date.now();
        for (const room of rooms.values()) {
            if (room.status !== 'playing') continue;
            if (room.deadline && now >= room.deadline.at) {
                try {
                    fireDeadline(room);
                } catch (e) {
                    clearDeadline(room);
                }
            }
            // 机器人行动：在阶段无倒计时约束时也可推进（如轮到机器人出牌）
            if (roomHasBot(room)) {
                try {
                    scheduleBotTurn(room);
                } catch (e) {
                    room.botActionAt = 0;
                }
            }
        }
    }, 250);
    if (timer.unref) timer.unref();
}

function createApp() {
    startDeadlineTick();
    return http.createServer((req, res) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname.indexOf('/api/') === 0) {
            Promise.resolve(handleApi(req, res, url)).catch(() => sendJson(res, 500, { error: 'server error' }));
            return;
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405);
            return res.end();
        }
        serveStatic(req, res, url);
    });
}

function sweep() {
    const now = Date.now();
    let removed = 0;
    for (const [code, room] of rooms.entries()) {
        if (now - room.updatedAt > ROOM_TTL && room.waiters.size === 0) {
            rooms.delete(code);
            removed++;
        }
    }
    if (removed) scheduleSave();
}

if (require.main === module) {
    loadRooms();
    setInterval(sweep, 10 * 60 * 1000).unref();
    createApp().listen(PORT, '0.0.0.0', () => {
        console.log('shengji web listening on ' + PORT);
    });
}

module.exports = { createApp, rooms, createRoom, joinRoom };
