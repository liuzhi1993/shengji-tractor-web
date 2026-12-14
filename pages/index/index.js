var store = require('../../utils/store.js');
var cloud = require('../../utils/cloud.js');

Page({
    data: {
        nickname: '',
        joinCode: '',
        hasSave: false,
        saveCode: '',
        cloudReady: false,
        busy: false,
    },

    onLoad(options) {
        options = options || {};
        if (options.code) {
            this.setData({ joinCode: '' + options.code });
        }
    },

    onShow() {
        var cloudReady = store.mode === 'cloud';
        this.setData({ cloudReady: cloudReady });
        if (cloudReady) {
            this.refreshCloudSave();
            return;
        }
        var room = store.getRoom();
        var patch = {
            hasSave: !!room,
            saveCode: room ? room.code : '',
        };
        if (!this.data.nickname && room && room.seats && room.seats[0]) {
            patch.nickname = room.seats[0].name === '我' ? '' : room.seats[0].name;
        }
        this.setData(patch);
    },

    refreshCloudSave() {
        var that = this;
        var code = cloud.getLastCode();
        if (!code) {
            this.setData({ hasSave: false, saveCode: '' });
            return;
        }
        cloud.fetchRoom(code).then(function (room) {
            if (!room) {
                cloud.clearLastCode();
                that.setData({ hasSave: false, saveCode: '' });
                return;
            }
            var uid = cloud.getUid();
            var mine = null;
            for (var i = 0; i < room.seats.length; i++) {
                if (room.seats[i] && room.seats[i].uid === uid) mine = room.seats[i];
            }
            if (!mine) {
                that.setData({ hasSave: false, saveCode: '' });
                return;
            }
            var patch = { hasSave: true, saveCode: code };
            if (!that.data.nickname && mine.name) patch.nickname = mine.name;
            that.setData(patch);
        });
    },

    onNick(event) {
        this.setData({ nickname: event.detail.value });
    },

    onCode(event) {
        this.setData({ joinCode: event.detail.value });
    },

    onCreate() {
        var that = this;
        var name = (this.data.nickname || '').trim() || '玩家';

        if (store.mode !== 'cloud') {
            var go = function () {
                store.createRoom({ name: name });
                wx.navigateTo({ url: '/pages/room/room' });
            };
            if (this.data.hasSave) {
                wx.showModal({
                    title: '开始新的一局？',
                    content: '本机现有的牌局会被覆盖。',
                    confirmText: '重新开始',
                    success: function (res) {
                        if (res.confirm) go();
                    },
                });
                return;
            }
            go();
            return;
        }

        if (this.data.busy) return;
        this.setData({ busy: true });
        cloud.createRoom(name).then(function (res) {
            that.setData({ busy: false });
            if (!res.ok) {
                wx.showToast({ title: res.message || '建房失败', icon: 'none' });
                return;
            }
            wx.navigateTo({ url: '/pages/room/room?code=' + res.room.code + '&role=player' });
        });
    },

    onResume() {
        if (store.mode === 'cloud') {
            if (!this.data.saveCode) return;
            wx.navigateTo({ url: '/pages/room/room?code=' + this.data.saveCode + '&role=player' });
            return;
        }
        wx.navigateTo({ url: '/pages/room/room' });
    },

    readJoinCode() {
        var code = (this.data.joinCode || '').trim();
        if (!/^\d{6}$/.test(code)) {
            wx.showToast({ title: '请输入 6 位房间号', icon: 'none' });
            return '';
        }
        return code;
    },

    onJoin() {
        if (store.mode !== 'cloud') {
            wx.showToast({ title: '联机还没启用，先在本机试玩', icon: 'none' });
            return;
        }
        var code = this.readJoinCode();
        if (!code || this.data.busy) return;
        var that = this;
        var name = (this.data.nickname || '').trim() || '玩家';
        this.setData({ busy: true });
        cloud.joinRoom(code, name).then(function (res) {
            that.setData({ busy: false });
            if (!res.ok) {
                wx.showToast({ title: res.message || '加入失败', icon: 'none' });
                return;
            }
            wx.navigateTo({ url: '/pages/room/room?code=' + code + '&role=player' });
        });
    },

    onSpectate() {
        if (store.mode !== 'cloud') {
            wx.showToast({ title: '联机还没启用，先在本机试玩', icon: 'none' });
            return;
        }
        var code = this.readJoinCode();
        if (!code || this.data.busy) return;
        var that = this;
        this.setData({ busy: true });
        cloud.fetchRoom(code).then(function (room) {
            that.setData({ busy: false });
            if (!room) {
                wx.showToast({ title: '房间不存在，检查一下房间号', icon: 'none' });
                return;
            }
            wx.navigateTo({ url: '/pages/room/room?code=' + code + '&role=spectator' });
        });
    },
});
