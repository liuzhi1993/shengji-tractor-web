var E = require('../../utils/engine.js');
var store = require('../../utils/store.js');
var cloud = require('../../utils/cloud.js');
var view = require('../../utils/view.js');

Page({
    data: {
        v: {
            code: '',
            phase: '',
            phaseText: '',
            actHint: '',
            seats: [],
            myHand: [],
            bidOptions: [],
            revealPanels: [],
            trick: { done: false },
            result: null,
            isDemo: false,
            online: false,
            seatedCount: 0,
            mySeat: 0,
            handCount: 0,
            selectedCount: 0,
            round: 1,
            levelText: '2',
            trumpText: '未定',
            myTeamText: '',
            bankerName: '',
            bidText: '',
            bidActedText: '',
            spectator: false,
        },
        viewerSeat: 0,
        spectator: false,
        selected: [],
        revealed: [],
        showResult: false,
    },

    onLoad(options) {
        options = options || {};
        if (store.mode === 'cloud' && options.code) {
            this.initCloud(String(options.code), options.role === 'spectator' ? 'spectator' : 'player');
            return;
        }
        if (store.mode === 'cloud') {
            wx.redirectTo({ url: '/pages/index/index' });
            return;
        }
        this.room = store.getRoom();
        if (!this.room) {
            wx.redirectTo({ url: '/pages/index/index' });
            return;
        }
        this.render();
    },

    onShow() {
        if (!this.room) {
            if (this.cloudCode) {
                this.reloadCloud();
            } else if (store.mode !== 'cloud') {
                this.room = store.getRoom();
            }
        }
        if (this.room) this.render();
    },

    onUnload() {
        this.clearTimer();
        this.closeWatch();
    },

    clearTimer() {
        if (this.advanceTimer) {
            clearTimeout(this.advanceTimer);
            this.advanceTimer = null;
        }
    },

    /* ---------- 联机：进入房间、实时同步 ---------- */

    initCloud(code, role) {
        var that = this;
        this.cloudCode = code;
        this.uid = cloud.getUid();
        this.role = role;
        if (wx.showLoading) wx.showLoading({ title: '进入房间', mask: true });
        cloud.fetchRoom(code).then(function (room) {
            if (wx.hideLoading) wx.hideLoading();
            if (!room) {
                that.leaveWithToast('房间不存在，检查一下房间号');
                return;
            }
            var seat = -1;
            for (var i = 0; i < room.seats.length; i++) {
                if (room.seats[i] && room.seats[i].uid === that.uid) seat = room.seats[i].seat;
            }
            if (role !== 'spectator' && seat < 0) {
                that.leaveWithToast('你不在这个房间里，请重新加入');
                return;
            }
            that.room = room;
            that.setData(
                {
                    spectator: role === 'spectator',
                    viewerSeat: seat >= 0 ? seat : 0,
                    selected: [],
                    revealed: [],
                },
                function () {
                    that.render();
                }
            );
            that.startWatch();
        });
    },

    leaveWithToast(text) {
        wx.showToast({ title: text, icon: 'none' });
        setTimeout(function () {
            wx.redirectTo({ url: '/pages/index/index' });
        }, 900);
    },

    startWatch() {
        var that = this;
        if (!wx.cloud || !cloud.watchRoom) return;
        this.closeWatch();
        this.watcher = cloud.watchRoom(this.cloudCode, {
            onChange: function (room) {
                if (!that.room) return;
                // 本地已提交、watch 回包滞后时，用版本号丢弃旧快照
                if (room.version <= that.room.version) return;
                that.room = room;
                that.render();
            },
            onError: function () {
                // 监听断开：回到页面时用 reloadCloud 兜底
            },
        });
    },

    closeWatch() {
        if (this.watcher) {
            try {
                this.watcher.close();
            } catch (e) {}
            this.watcher = null;
        }
    },

    reloadCloud() {
        var that = this;
        if (!this.cloudCode) return;
        cloud.fetchRoom(this.cloudCode).then(function (room) {
            if (!room) return;
            if (that.room && room.version <= that.room.version) return;
            that.room = room;
            that.render();
        });
    },

    /* ---------- 渲染 ---------- */

    render() {
        if (!this.room) return;
        this.autoFocus();
        this.clearStaleSelection();
        var vm = view.buildView(this.room, {
            viewerSeat: this.data.viewerSeat,
            spectator: this.data.spectator,
            selected: this.data.selected,
            revealed: this.data.revealed,
        });
        this.lastPhase = this.room.game.phase;
        this.setData({
            v: vm,
            showResult: vm.phase === 'result' || vm.phase === 'gameover',
        });
        this.scheduleAdvance(vm);
    },

    // 本机试玩：自动把视角切到该行动的座位，省去手动换座
    autoFocus() {
        if (!this.room || this.room.mode !== 'local') return;
        if (this.data.spectator) return;
        var g = this.room.game;
        var target = null;
        if (g.phase === 'play') target = g.turn;
        else if (g.phase === 'bury') target = g.bankerSeat;
        if (target === null || target === this.data.viewerSeat) return;
        this.setData({ viewerSeat: target, selected: [] });
    },

    // 阶段切换时清掉上一阶段残留的选牌
    clearStaleSelection() {
        if (!this.room) return;
        var phase = this.room.game.phase;
        if (this.lastPhase && this.lastPhase !== phase && this.data.selected.length) {
            this.setData({ selected: [] });
        }
    },

    scheduleAdvance(vm) {
        var that = this;
        if (!vm.trick || !vm.trick.done || this.advanceTimer) return;
        var delay = 1800;
        if (this.room.mode === 'cloud') {
            // 联机：由收墩者（下一墩先出的人）推进，避免四个人同时写
            var isWinner = !this.data.spectator && this.data.viewerSeat === vm.trick.winnerSeat;
            if (!isWinner) delay = 5000; // 收墩者掉线时，其他人兜底补位
        }
        this.advanceTimer = setTimeout(function () {
            that.advanceTimer = null;
            if (!that.room || !that.room.game.trick || !that.room.game.trick.done) return;
            var res = E.advanceTrick(that.room.game);
            if (res.ok) that.commit();
        }, delay);
    },

    commit() {
        if (!this.room) return;
        if (this.room.mode !== 'cloud') {
            this.room = store.commit(this.room);
            this.render();
            return;
        }
        var that = this;
        var room = this.room;
        this.render();
        cloud.commitRoom(room).then(function (res) {
            if (res && res.ok) return;
            wx.showToast({ title: '同步冲突，已刷新', icon: 'none' });
            cloud.fetchRoom(room.code).then(function (fresh) {
                if (!fresh) return;
                that.room = fresh;
                that.render();
            });
        });
    },

    /* ---------- 选牌 ---------- */

    maxSelect() {
        var g = this.room.game;
        if (g.phase === 'bury') return 8;
        if (g.phase === 'play' && g.trick) return g.trick.size;
        return 25;
    },

    onSelectCard(event) {
        if (!this.room || this.data.spectator) return;
        var id = event.currentTarget.dataset.id;
        var sel = this.data.selected.slice();
        var idx = sel.indexOf(id);
        if (idx >= 0) {
            sel.splice(idx, 1);
        } else {
            var max = this.maxSelect();
            if (sel.length >= max) {
                wx.showToast({ title: '最多选 ' + max + ' 张', icon: 'none' });
                return;
            }
            sel.push(id);
        }
        var that = this;
        this.setData({ selected: sel }, function () {
            that.render();
        });
    },

    /* ---------- 出牌 / 埋底 ---------- */

    onPlay() {
        var res = E.applyPlay(this.room.game, this.data.viewerSeat, this.data.selected.slice());
        if (!res.ok) {
            wx.showToast({ title: res.message, icon: 'none' });
            return;
        }
        this.setData({ selected: [] });
        this.commit();
    },

    onBury() {
        if (this.data.selected.length !== 8) {
            wx.showToast({ title: '请选择 8 张底牌', icon: 'none' });
            return;
        }
        var res = E.applyBury(this.room.game, this.data.viewerSeat, this.data.selected.slice());
        if (!res.ok) {
            wx.showToast({ title: res.message, icon: 'none' });
            return;
        }
        this.setData({ selected: [] });
        this.commit();
    },

    onAdvance() {
        this.clearTimer();
        var res = E.advanceTrick(this.room.game);
        if (res.ok) this.commit();
    },

    /* ---------- 亮主 ---------- */

    onBid(event) {
        var idx = Number(event.currentTarget.dataset.index);
        var opt = this.data.v.bidOptions[idx];
        if (!opt) return;
        var res = E.applyBid(this.room.game, this.data.viewerSeat, opt);
        if (!res.ok) {
            wx.showToast({ title: res.message, icon: 'none' });
            return;
        }
        this.commit();
    },

    onPass() {
        var res = E.applyBid(this.room.game, this.data.viewerSeat, null);
        if (!res.ok) {
            wx.showToast({ title: res.message, icon: 'none' });
            return;
        }
        this.commit();
    },

    onPassRest() {
        var g = this.room.game;
        for (var s = 0; s < 4; s++) {
            if (g.phase !== 'bidding') break;
            if (g.bid.acted.indexOf(s) >= 0) continue;
            E.applyBid(g, s, null);
        }
        this.commit();
    },

    /* ---------- 观战 ---------- */

    onAvatar(event) {
        if (!this.data.spectator) return;
        var seat = Number(event.currentTarget.dataset.seat);
        var rev = this.data.revealed.slice();
        var idx = rev.indexOf(seat);
        if (idx >= 0) rev.splice(idx, 1);
        else rev.push(seat);
        var that = this;
        this.setData({ revealed: rev }, function () {
            that.render();
        });
    },

    onCloseReveal(event) {
        var seat = Number(event.currentTarget.dataset.seat);
        var rev = this.data.revealed.filter(function (s) {
            return s !== seat;
        });
        var that = this;
        this.setData({ revealed: rev }, function () {
            that.render();
        });
    },

    onCloseAllReveal() {
        var that = this;
        this.setData({ revealed: [] }, function () {
            that.render();
        });
    },

    /* ---------- 视角 ---------- */

    onSwitchSeat(event) {
        if (this.room && this.room.mode === 'cloud') return;
        var seat = Number(event.currentTarget.dataset.seat);
        var that = this;
        this.setData({ viewerSeat: seat, spectator: false, selected: [], revealed: [] }, function () {
            that.render();
        });
    },

    onSpectate() {
        if (this.room && this.room.mode === 'cloud') return;
        var that = this;
        this.setData({ spectator: true, selected: [], revealed: [] }, function () {
            that.render();
        });
    },

    /* ---------- 局间 ---------- */

    onNextRound() {
        var g = this.room.game;
        if (!g.result) return;
        if (g.result.gameOver) {
            wx.showToast({ title: '整局已结束', icon: 'none' });
            return;
        }
        E.nextRound(g);
        this.setData({ selected: [], revealed: [], showResult: false });
        this.commit();
    },

    onRestartGame() {
        var that = this;
        wx.showModal({
            title: '重新开一局？',
            content: '当前比分和级别都会清空。',
            success: function (res) {
                if (!res.confirm) return;
                if (that.room.mode === 'cloud') {
                    var names = that.room.seats.map(function (s) {
                        return (s && s.name) || '';
                    });
                    var g = E.createGame({ seatNames: names });
                    E.dealRound(g);
                    that.room.game = g;
                    that.setData({ selected: [], revealed: [], showResult: false });
                    that.commit();
                    return;
                }
                store.clearRoom();
                store.createRoom({ name: '我' });
                that.room = store.getRoom();
                that.setData({ viewerSeat: 0, spectator: false, selected: [], revealed: [] });
                that.commit();
            },
        });
    },

    onLeave() {
        this.clearTimer();
        this.closeWatch();
        wx.navigateBack();
    },

    onShareAppMessage() {
        var code = this.room ? this.room.code : '';
        return {
            title: '升级拖拉机 · 房间 ' + code + '，点进来一起打',
            path: '/pages/index/index?code=' + code,
        };
    },
});
