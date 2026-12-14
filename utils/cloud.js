/**
 * 微信云开发数据层（rooms 集合）。
 *
 * 一间房 = 一条文档：
 *   {
 *     _id: '482913',            // 6 位房间号直接当主键，按房间号直取
 *     code: '482913',
 *     status: 'waiting' | 'playing',
 *     version: 3,               // 乐观锁，每次写入 +1
 *     seats: [{ seat, name, uid }, ...],
 *     state: { ...game },       // engine.js 的整局状态
 *     createdAt, updatedAt
 *   }
 *
 * 身份用本机持久化的 uid（存 storage），不依赖云函数取 openid。
 * 观战者只读：只 watch 不写，所以不进 seats。
 */

var E = require('./engine.js');

var COLLECTION = 'rooms';
var UID_KEY = 'shengji_uid';
var LAST_CODE_KEY = 'shengji_last_code';

function db() {
    return wx.cloud.database();
}

function getUid() {
    var uid = '';
    try {
        uid = wx.getStorageSync(UID_KEY);
    } catch (e) {}
    if (!uid) {
        uid = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        try {
            wx.setStorageSync(UID_KEY, uid);
        } catch (e) {}
    }
    return uid;
}

function saveLastCode(code) {
    try {
        wx.setStorageSync(LAST_CODE_KEY, code);
    } catch (e) {}
}

function getLastCode() {
    try {
        return wx.getStorageSync(LAST_CODE_KEY) || '';
    } catch (e) {
        return '';
    }
}

function clearLastCode() {
    try {
        wx.removeStorageSync(LAST_CODE_KEY);
    } catch (e) {}
}

function randomCode() {
    return '' + (Math.floor(Math.random() * 900000) + 100000);
}

function emptySeats() {
    var arr = [];
    for (var i = 0; i < 4; i++) arr.push({ seat: i, name: '', uid: '' });
    return arr;
}

function seatNames(seats) {
    return seats.map(function (s, i) {
        return (s && s.name) || '玩家' + (i + 1);
    });
}

function waitingGame(seats) {
    var g = E.createGame({ seatNames: seatNames(seats) });
    g.phase = 'waiting';
    return g;
}

function normalize(doc) {
    if (!doc) return null;
    return {
        code: doc.code || doc._id,
        mode: 'cloud',
        version: doc.version || 0,
        status: doc.status || 'waiting',
        seats: doc.seats || emptySeats(),
        game: doc.state || doc.game,
        createdAt: doc.createdAt || 0,
        updatedAt: doc.updatedAt || 0,
    };
}

/* ---------------- 房间操作 ---------------- */

// 建房：房间号当 _id，撞号自动换一个重试
function createRoom(name) {
    var uid = getUid();
    var tries = 0;

    function attempt() {
        var code = randomCode();
        var seats = emptySeats();
        seats[0] = { seat: 0, name: name || '玩家1', uid: uid };
        var doc = {
            _id: code,
            code: code,
            status: 'waiting',
            version: 1,
            seats: seats,
            state: waitingGame(seats),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        return db()
            .collection(COLLECTION)
            .add({ data: doc })
            .then(function () {
                saveLastCode(code);
                return { ok: true, room: normalize(doc) };
            })
            .catch(function (err) {
                tries++;
                if (tries < 5) return attempt();
                return { ok: false, message: '建房失败：' + ((err && err.errMsg) || '请稍后再试') };
            });
    }

    return attempt();
}

function fetchRoom(code) {
    return db()
        .collection(COLLECTION)
        .doc(code)
        .get()
        .then(function (res) {
            return normalize(res && res.data);
        })
        .catch(function () {
            return null;
        });
}

// 加入：已在座直接返回原座位；空位坐下；坐满第 4 人时顺带发牌开局（一次写入完成，天然不会重复发牌）
function joinRoom(code, name) {
    var uid = getUid();
    var tries = 0;

    function attempt() {
        return fetchRoom(code).then(function (room) {
            if (!room) return { ok: false, message: '房间不存在，检查一下房间号' };

            for (var i = 0; i < room.seats.length; i++) {
                if (room.seats[i] && room.seats[i].uid === uid) {
                    saveLastCode(code);
                    return { ok: true, room: room, seat: room.seats[i].seat };
                }
            }
            if (room.status !== 'waiting') return { ok: false, message: '这局已经开始了，可以点「观战」' };

            var free = -1;
            for (var j = 0; j < 4; j++) {
                if (!room.seats[j] || !room.seats[j].uid) {
                    free = j;
                    break;
                }
            }
            if (free < 0) return { ok: false, message: '房间已满，可以点「观战」' };

            var seats = room.seats.slice();
            seats[free] = { seat: free, name: name || '玩家' + (free + 1), uid: uid };
            var game = room.game;
            game.seatNames = seatNames(seats);

            var status = room.status;
            var full = seats.every(function (s) {
                return s && s.uid;
            });
            if (full) {
                E.dealRound(game);
                status = 'playing';
            }

            var nextVersion = room.version + 1;
            return db()
                .collection(COLLECTION)
                .where({ _id: code, version: room.version })
                .update({
                    data: {
                        seats: seats,
                        state: game,
                        status: status,
                        version: nextVersion,
                        updatedAt: Date.now(),
                    },
                })
                .then(function (res) {
                    if (res && res.stats && res.stats.updated === 1) {
                        room.seats = seats;
                        room.game = game;
                        room.status = status;
                        room.version = nextVersion;
                        saveLastCode(code);
                        return { ok: true, room: room, seat: free };
                    }
                    tries++;
                    if (tries < 4) return attempt();
                    return { ok: false, message: '加入的人有点多，再点一次' };
                });
        });
    }

    return attempt();
}

// 提交整局状态：带版本号比对，返回 { ok:false, conflict:true } 表示别人先写了
function commitRoom(room) {
    var nextVersion = room.version + 1;
    return db()
        .collection(COLLECTION)
        .where({ _id: room.code, version: room.version })
        .update({
            data: {
                seats: room.seats,
                state: room.game,
                status: room.status,
                version: nextVersion,
                updatedAt: Date.now(),
            },
        })
        .then(function (res) {
            if (res && res.stats && res.stats.updated === 1) {
                room.version = nextVersion;
                return { ok: true, version: nextVersion };
            }
            return { ok: false, conflict: true };
        })
        .catch(function (err) {
            return { ok: false, error: (err && err.errMsg) || 'sync failed' };
        });
}

// 实时监听：返回 watcher，页面卸载时调用 close()
function watchRoom(code, handlers) {
    return db()
        .collection(COLLECTION)
        .doc(code)
        .watch({
            onChange: function (snapshot) {
                var doc = snapshot && snapshot.docs && snapshot.docs[0];
                if (doc && handlers && handlers.onChange) handlers.onChange(normalize(doc));
            },
            onError: function (err) {
                if (handlers && handlers.onError) handlers.onError(err);
            },
        });
}

module.exports = {
    COLLECTION: COLLECTION,
    getUid: getUid,
    getLastCode: getLastCode,
    clearLastCode: clearLastCode,
    createRoom: createRoom,
    fetchRoom: fetchRoom,
    joinRoom: joinRoom,
    commitRoom: commitRoom,
    watchRoom: watchRoom,
    waitingGame: waitingGame,
    seatNames: seatNames,
};
