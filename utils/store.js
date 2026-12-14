/**
 * 房间数据层入口。
 *
 * 两种模式由 config.js 的 cloudEnv 决定：
 *   local（默认，cloudEnv 为空）：本机试玩，房间状态存在本机 storage，
 *       四个座位在同一台设备上轮流操作，用于验证规则与观战交互。
 *   cloud（填了 cloudEnv）：联机，走微信云开发，见 utils/cloud.js。
 */

var config = require('../config.js');
var E = require('./engine.js');

var STORAGE_KEY = 'shengji_room_v1';
var MODE = config.cloudEnv && typeof wx !== 'undefined' && wx.cloud ? 'cloud' : 'local';

function pad(n, len) {
    var s = '' + n;
    while (s.length < len) s = '0' + s;
    return s;
}

function randomCode() {
    return pad(Math.floor(Math.random() * 900000) + 100000, 6);
}

function loadRoom() {
    try {
        var raw = wx.getStorageSync(STORAGE_KEY);
        if (!raw) return null;
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
        return null;
    }
}

function saveRoom(room) {
    try {
        wx.setStorageSync(STORAGE_KEY, JSON.stringify(room));
    } catch (e) {
        // 存储失败不阻断游戏
    }
    return room;
}

function commit(room) {
    room.version = (room.version || 0) + 1;
    room.updatedAt = Date.now();
    return saveRoom(room);
}

var DEMO_NAMES = ['我', '下家', '对家', '上家'];

function createRoom(profile) {
    var seats = [];
    for (var i = 0; i < 4; i++) {
        seats.push({
            seat: i,
            name: i === 0 && profile && profile.name ? profile.name : DEMO_NAMES[i],
            openid: 'local-' + i,
        });
    }
    var game = E.createGame();
    game.seatNames = seats.map(function (s) {
        return s.name;
    });
    E.dealRound(game);

    var room = {
        code: randomCode(),
        mode: MODE,
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        seats: seats,
        spectators: [],
        game: game,
    };
    return saveRoom(room);
}

function getRoom() {
    return loadRoom();
}

function clearRoom() {
    try {
        wx.removeStorageSync(STORAGE_KEY);
    } catch (e) {
        // ignore
    }
}

function setSeatName(room, seat, name) {
    if (!room.seats[seat]) return room;
    room.seats[seat].name = name;
    room.game.seatNames = room.seats.map(function (s) {
        return s.name;
    });
    return commit(room);
}

module.exports = {
    mode: MODE,
    createRoom: createRoom,
    getRoom: getRoom,
    commit: commit,
    clearRoom: clearRoom,
    setSeatName: setSeatName,
};
