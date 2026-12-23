/* 升级 · 拖拉机 网页版前端（1920×1080 舞台）：单页应用，状态由服务端长轮询推送 */
(function () {
    'use strict';

    var E = window.Engine;
    var V = window.View;

    var stage = document.getElementById('stage');
    var toastEl = document.getElementById('toast');
    var toastTimer = null;

    var S = {
        screen: 'home',
        nickname: '',
        joinCode: '',
        code: '',
        token: '',
        role: 'player',
        seat: -1,
        room: null,
        version: 0,
        selected: [],
        revealed: [],
        globalView: false,
        vm: null,
        busy: false,
        lastPhase: '',
        advanceTimer: null,
        advanceKey: '',
        pollGen: 0,
        replay: null,
        replayTimer: null,
        stats: null,
        cssFs: false,
        // 发牌动画：按 0.5s/张逐张揭示，用绝对时间驱动，DOM 重建也不重播
        dealRound: -1,
        dealStartAt: 0,
        dealTimer: null,
        dealDone: false,
        now: Date.now(),
        hideRotateHint: false,
        lastThrowFailKey: '',
    };

    /* ---------------- 舞台自适应 / 全屏 ---------------- */

    var lastFit = '';
    function fitStage() {
        // 视口尺寸：优先 visualViewport（移动端地址栏伸缩时更准），再退回 innerWidth/innerHeight
        var vv = window.visualViewport;
        var w = vv && vv.width ? vv.width : window.innerWidth;
        var h = vv && vv.height ? vv.height : window.innerHeight;
        var s = Math.min(w / 1920, h / 1080);
        var x = (w - 1920 * s) / 2;
        var y = (h - 1080 * s) / 2;
        var key = w + 'x' + h + ':' + (vv ? vv.offsetTop : 0);
        if (key === lastFit) return;
        lastFit = key;
        stage.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
        updateRotateHint(w, h);
    }

    // 手机竖屏时舞台会缩得很小，给出「旋转到横屏」引导（可关闭，不影响游戏）
    function updateRotateHint(w, h) {
        var hint = document.getElementById('rotate-hint');
        if (!hint) return;
        var portrait = h > w && w < 900 && !S.hideRotateHint;
        hint.classList.toggle('show', !!portrait);
    }
    window.addEventListener('resize', fitStage);
    window.addEventListener('orientationchange', fitStage);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', fitStage);
    if (typeof ResizeObserver !== 'undefined') {
        try {
            new ResizeObserver(fitStage).observe(document.documentElement);
        } catch (e) {}
    }
    // 兜底：个别环境（如后台标签页、嵌入的 WebView）不派发 resize，定时校准一次
    setInterval(fitStage, 600);
    // 倒计时数字：每 500ms 只更新相应的 DOM 文本，不整页重渲染
    setInterval(function () {
        S.now = Date.now();
        var nodes = document.querySelectorAll('[data-countdown]');
        if (!nodes.length) return;
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            var at = Number(el.getAttribute('data-at'));
            var left = Math.max(0, Math.ceil((at - S.now) / 1000));
            var unit = el.getAttribute('data-unit') || '秒';
            el.textContent = left + unit;
        }
    }, 500);

    // 全屏：优先浏览器原生全屏；被嵌入环境拦截时退回 CSS 沉浸全屏
    function fsActive() {
        return !!(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
    }
    function fsLabel() {
        return fsActive() || S.cssFs ? '退出全屏' : '全屏';
    }
    function refit() {
        lastFit = '';
        fitStage();
    }
    function enableCssFs() {
        S.cssFs = true;
        document.body.classList.add('css-fs');
        refit();
        render();
    }
    function onFullscreen() {
        if (fsActive() || S.cssFs) {
            if (fsActive()) {
                var exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
                if (exit) {
                    try {
                        var p = exit.call(document);
                        if (p && p.catch) p.catch(function () {});
                    } catch (e) {}
                }
            }
            if (S.cssFs) {
                S.cssFs = false;
                document.body.classList.remove('css-fs');
                refit();
                render();
            }
            return;
        }
        var el = document.documentElement;
        var req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
        if (req) {
            try {
                var q = req.call(el);
                if (q && q.catch) q.catch(function () { enableCssFs(); });
            } catch (e) {
                enableCssFs();
            }
        } else enableCssFs();
    }
    function onFsChange() {
        refit();
        render();
    }
    ['fullscreenchange', 'webkitfullscreenchange', 'msfullscreenchange'].forEach(function (ev) {
        document.addEventListener(ev, onFsChange);
    });
    var rotateClose = document.getElementById('rotate-hint-close');
    if (rotateClose) {
        rotateClose.addEventListener('click', function () {
            S.hideRotateHint = true;
            lastFit = '';
            fitStage();
        });
    }

    /* ---------------- 小工具 ---------------- */

    function toast(text) {
        if (!text) return;
        toastEl.textContent = text;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toastEl.classList.remove('show');
        }, 1900);
    }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function lsGet(k) {
        try {
            return localStorage.getItem(k) || '';
        } catch (e) {
            return '';
        }
    }
    function lsSet(k, v) {
        try {
            localStorage.setItem(k, v);
        } catch (e) {}
    }

    function api(path, body) {
        return fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {}),
        })
            .then(function (r) {
                return r.json();
            })
            .catch(function () {
                return { error: '网络异常，请重试' };
            });
    }

    /* ---------------- 牌面渲染 ---------------- */

    function cardInner(c, opts) {
        var cls = 'card';
        if (opts.size) cls += ' ' + opts.size;
        if (c.red) cls += ' red';
        if (c.trump) cls += ' trump';
        if (c.selected) cls += ' sel';
        if (c.kitty) cls += ' kit';
        if (opts.extraCls) cls += ' ' + opts.extraCls;
        // data-id 始终保留（便于识别牌），只有可操作时才挂 data-act
        var act = ' data-id="' + esc(c.id) + '"' + (opts.interactive ? ' data-act="card"' : '');
        var p = E.parseCard(c.id);
        if (c.joker) {
            var big = p.rank === 17;
            return (
                '<div class="' +
                cls +
                ' joker"' +
                act +
                '><div class="joker-text">' +
                (big ? '大王' : '小王') +
                '</div><div class="joker-sub">JOKER</div></div>'
            );
        }
        var suit = E.SUIT_TEXT[p.suit];
        var rank = E.RANK_TEXT[p.rank] || String(p.rank);
        return (
            '<div class="' +
            cls +
            '"' +
            act +
            '>' +
            '<div class="corner tl"><span class="cr">' +
            rank +
            '</span><span class="cs">' +
            suit +
            '</span></div>' +
            '<div class="center-pip"><span class="big-rank">' +
            rank +
            '</span><span class="big-suit">' +
            suit +
            '</span></div>' +
            '<div class="corner br"><span class="cr">' +
            rank +
            '</span><span class="cs">' +
            suit +
            '</span></div>' +
            (c.pts ? '<div class="pts-badge">' + c.pts + '</div>' : '') +
            '</div>'
        );
    }

    // 手牌外面包一层固定尺寸的 .hcard：选中上浮后点击原位置仍能命中并取消选中
    // dealDelay 为发牌动画的绝对延迟（秒，可为负）：负值让浏览器直接跳到该帧，
    // 因此任何 DOM 重建（机器人行动触发的重渲染）都不会让动画从头重播。
    function handCard(c, selectable, dealDelay) {
        var inner = cardInner(c, { interactive: selectable });
        var act = selectable ? ' data-act="card" data-id="' + esc(c.id) + '"' : '';
        var anim = typeof dealDelay === 'number';
        var cls = 'hcard' + (c.selected ? ' sel' : '') + (anim ? ' deal-anim' : '');
        var sty = anim ? ' style="--deal-delay:' + dealDelay.toFixed(3) + 's"' : '';
        return '<div class="' + cls + '"' + sty + act + '>' + inner + '</div>';
    }
    function smCard(c, extra) {
        return cardInner(c, { size: 'sm', extraCls: extra || '' });
    }
    function mdCard(c, extra) {
        return cardInner(c, { size: 'md', extraCls: extra || '' });
    }
    function xsCard(c) {
        return cardInner(c, { size: 'xs' });
    }

    /* ---------------- 首页 ---------------- */

    function renderHome() {
        var backHint = '';
        if (S.joinCode && lsGet('sj_tok_' + S.joinCode)) {
            backHint = '<p class="tip warn">检测到你之前进过这间房，点「加入」直接回到原来的座位 / 准备状态。</p>';
        }
        stage.innerHTML =
            '<div class="home">' +
            '<div class="home-left">' +
            '<div class="suits"><span class="suit black">♠</span><span class="suit red">♥</span><span class="suit red">♦</span><span class="suit black">♣</span></div>' +
            '<h1 class="hero-title">升级 · 拖拉机</h1>' +
            '<p class="hero-sub">四人两副牌 · 选座组队 · 观战可翻任意玩家手牌</p>' +
            '<div class="rules">' +
            '<div class="rules-title">本局规则</div>' +
            '<div class="rule">两副牌 108 张，每人 25 张，底牌 8 张</div>' +
            '<div class="rule">亮主：单张级牌 → 一对级牌 → 一对小王 → 一对大王</div>' +
            '<div class="rule">牌型：单张、对子、连对、甩牌；跟牌先跟花色、对子、连对（级牌从副牌中挖掉）</div>' +
            '<div class="rule">甩牌：任何人都能甩；被同花色同结构更大牌管住即失败，收回全部甩牌并强制改出最小的被管组件，每张罚 10 分</div>' +
            '<div class="rule">计分：5 = 5 分，10 / K = 10 分，闲家满 80 分上台（换庄）</div>' +
            '<div class="rule">守庄：闲家 0 分庄家升 3 级，1~35 分升 2 级，40~75 分升 1 级</div>' +
            '<div class="rule">上台：80 分不升级，每多 40 分升 1 级（过 A 不可跳过）</div>' +
            '<div class="rule">换庄：庄家方守庄成功由搭档坐庄，闲家上台由庄家下家坐庄</div>' +
            '<div class="rule">抠底：末轮被闲家赢走，底牌分按最大牌型翻倍（单张×2、对子×4、两连对×8…）</div>' +
            '<div class="rule">过 A：庄家方打 A 守庄成功即获胜</div>' +
            '</div>' +
            '</div>' +
            '<div class="home-right">' +
            '<div class="card-panel">' +
            '<label class="field-label" for="nick">你的昵称</label>' +
            '<input id="nick" class="field-input" maxlength="8" placeholder="输入昵称" value="' +
            esc(S.nickname) +
            '" />' +
            '</div>' +
            '<button class="btn-primary" data-act="create">创建房间</button>' +
            '<div class="home-tools"><button class="btn ghost" data-act="fullscreen">' +
            fsLabel() +
            '</button></div>' +
            '<div class="card-panel">' +
            '<label class="field-label" for="code">房间号加入</label>' +
            '<div class="join-row">' +
            '<input id="code" class="field-input code-input" inputmode="numeric" maxlength="6" placeholder="6 位房间号" value="' +
            esc(S.joinCode) +
            '" />' +
            '<button class="btn-mini" data-act="join">加入</button>' +
            '<button class="btn-mini ghost" data-act="spectate">观战</button>' +
            '</div>' +
            '<p class="tip">输入好友发来的 6 位房间号：点「加入」进房选座准备；点「观战」以观众身份进房。房间坐满或已开局后，点「加入」会自动转为观战。</p>' +
            backHint +
            '</div>' +
            '<p class="home-foot">观战模式：点玩家头像查看该玩家手牌，开启「全局观战」可同时查看 4 家手牌，并可查看底牌。每局结束后支持逐步复盘。</p>' +
            '</div>' +
            '</div>';
    }

    /* ---------------- 大厅：选座 + 准备 ---------------- */

    function renderLobby() {
        var room = S.room;
        var isSpec = S.role === 'spectator';
        var seats = room.seats || [];
        var seated = 0;
        var readyN = 0;
        var cards = '';
        for (var i = 0; i < 4; i++) {
            var st = seats[i] || { seat: i, name: '', uid: '', ready: false };
            var taken = !!st.uid;
            if (taken) seated++;
            if (taken && st.ready) readyN++;
            var mine = !isSpec && S.seat === i;
            var teamCls = i % 2 === 0 ? 'a' : 'b';
            var teamName = i % 2 === 0 ? '甲队' : '乙队';
            var partner = ((i + 2) % 4) + 1;
            var isBot = !!st.isBot;
            var botTag = isBot ? '<span class="pc-bot-tag">AI</span>' : '';
            var botOp = '';
            if (!isSpec) {
                if (isBot) {
                    botOp =
                        '<button class="pc-bot-btn" data-act="removebot" data-seat="' +
                        i +
                        '">移除机器人</button>';
                } else if (!taken) {
                    botOp =
                        '<button class="pc-bot-btn add" data-act="addbot">＋加机器人</button>';
                }
            }
            cards +=
                '<div class="pick-card team-' +
                teamCls +
                (taken ? ' taken' : '') +
                (mine ? ' mine' : '') +
                (isBot ? ' bot' : '') +
                '"' +
                (taken || isSpec ? '' : ' data-act="sit" data-seat="' + i + '"') +
                '">' +
                '<div class="pc-top"><span class="pc-seat">座位 ' +
                (i + 1) +
                '</span><span class="pc-team">' +
                teamName +
                botTag +
                '</span></div>' +
                (mine ? '<div class="pc-badge-me">我</div>' : '') +
                (taken
                    ? '<div class="pc-avatar' +
                      (isBot ? ' bot' : '') +
                      '">' +
                      esc(String(st.name || '玩').slice(0, 1)) +
                      '</div><div class="pc-name">' +
                      esc(st.name) +
                      '</div><div class="pc-state' +
                      (st.ready ? ' ready' : '') +
                      '">' +
                      (isBot ? '自动托管' : st.ready ? '已准备' : '未准备') +
                      '</div>'
                    : '<div class="pc-avatar empty">空位</div><div class="pc-name" style="color:#5d7367;font-size:28px">点击入座</div>') +
                botOp +
                '<div class="pc-partner">对家：座位 ' +
                partner +
                '（' +
                teamName +
                '）</div>' +
                '</div>';
        }

        var waiting = (room.members || [])
            .filter(function (m) {
                return m.seat < 0;
            })
            .map(function (m) {
                return esc(m.name);
            });

        var myReady = !isSpec && S.seat >= 0 && seats[S.seat] && seats[S.seat].ready;
        var btnHtml;
        if (isSpec) {
            btnHtml = '<div class="lobby-status">观战中 · 等 4 人入座并全部准备后自动发牌</div>';
        } else if (S.seat < 0) {
            btnHtml = '<button class="btn big" disabled>先选一个座位</button>';
        } else {
            btnHtml =
                '<button class="btn big ' +
                (myReady ? 'ghost' : 'gold') +
                '" data-act="ready">' +
                (myReady ? '取消准备' : '准备') +
                '</button>';
        }

        stage.innerHTML =
            '<div class="lobby">' +
            '<div class="lobby-head">' +
            '<div class="lh-left"><span class="lh-label">房 间 号</span><span class="lh-code">' +
            esc(room.code) +
            '</span></div>' +
            '<div class="lh-right">' +
            '<button class="btn ghost" data-act="fullscreen">' +
            fsLabel() +
            '</button>' +
            '<button class="btn" data-act="copy">复制邀请链接</button>' +
            '<button class="btn ghost" data-act="leave">' +
            (isSpec ? '退出观战' : '离开房间') +
            '</button>' +
            '</div>' +
            '</div>' +
            '<div class="lobby-sub">点空位坐下决定队友（甲队：座位 1·3 ／ 乙队：座位 2·4）· 人不够可点空位「＋加机器人」补位 · 4 个座位就位后自动发牌</div>' +
            '<div class="seats-pick">' +
            cards +
            '</div>' +
            '<div class="lobby-mid">' +
            '<div class="lobby-status">已入座 <b>' +
            seated +
            '/4</b> · 已准备 <b>' +
            readyN +
            '/4</b></div>' +
            btnHtml +
            '</div>' +
            '<div class="lobby-members">' +
            (waiting.length ? '已进房未入座：' + waiting.join('、') : '') +
            '</div>' +
            '</div>';
    }

    /* ---------------- 牌桌 ---------------- */

    function seatBox(seat, replay) {
        if (!seat) return '';
        var played = '';
        if (seat.played && seat.played.length) {
            played =
                '<div class="played">' +
                seat.played
                    .map(function (c) {
                        return mdCard(c, seat.isWinner ? 'win' : '');
                    })
                    .join('') +
                '</div>';
        }
        var av =
            '<div class="avatar' +
            (seat.isTurn ? ' turn' : '') +
            (seat.isRevealed ? ' rev' : '') +
            (seat.isBot ? ' bot' : '') +
            '"' +
            (replay ? '' : ' data-act="avatar" data-seat="' + seat.seat + '"') +
            '>' +
            (seat.isBot ? '<span class="av-bot">AI</span>' : '') +
            '<span class="av-name">' +
            esc(seat.shortName) +
            '</span>' +
            '<span class="av-count">' +
            seat.count +
            '</span>' +
            (seat.isBanker ? '<span class="av-banker">庄</span>' : '') +
            (seat.bidMark
                ? '<span class="av-bid-cards' + (seat.bidMark.red ? ' red' : '') + '" title="该玩家亮主">' +
                  (seat.bidMark.cards && seat.bidMark.cards.length
                      ? seat.bidMark.cards
                            .map(function (c) {
                                return xsCard(c);
                            })
                            .join('')
                      : '<b>' + esc(seat.bidMark.text) + '</b>') +
                  '</span>'
                : '') +
            '</div>';
        var col =
            '<div class="seat-col">' + av + '<div class="seat-name">' + esc(seat.name) + '</div></div>';
        if (seat.rel === 'top') return '<div class="seat top">' + col + played + '</div>';
        if (seat.rel === 'bottom') return '<div class="seat bottom">' + played + col + '</div>';
        if (seat.rel === 'left') return '<div class="seat left">' + col + played + '</div>';
        return '<div class="seat right">' + col + played + '</div>';
    }

    // 手牌展开成 2 行（每行最多 13 张），牌与牌之间留空隙、互不遮挡
    function splitRows(cards) {
        var list = cards || [];
        var half = Math.ceil(list.length / 2);
        return [list.slice(0, half), list.slice(half)].filter(function (a) {
            return a.length;
        });
    }

    function handRowsHtml(cards, rowCls) {
        return splitRows(cards)
            .map(function (arr) {
                return (
                    '<div class="' +
                    rowCls +
                    '">' +
                    arr
                        .map(function (c) {
                            return smCard(c);
                        })
                        .join('') +
                    '</div>'
                );
            })
            .join('');
    }

    // 观战：把被翻开的玩家手牌做成贴在头像旁的小面板（2 行，每行最多 13 张）
    function seatHandHtml(p, rel) {
        var rows = handRowsHtml(p.cards || [], 'sh-row');
        return (
            '<div class="seat-hand pos-' +
            rel +
            '"><span class="sh-tag">座位 ' +
            (p.seat + 1) +
            ' · ' +
            esc(p.name) +
            ' · ' +
            p.count +
            ' 张</span><div class="sh-cards">' +
            rows +
            '</div></div>'
        );
    }

    function tableHtml(vm, replay, centerOverride, actionsHtml) {
        var phaseText = centerOverride ? centerOverride.phase : vm.phaseText;
        var hint = centerOverride ? centerOverride.hint : vm.actHint;
        var trick = '';
        if (vm.trick && vm.trick.done) {
            trick =
                '<div class="center-trick"><span>本轮 ' +
                vm.trick.points +
                ' 分</span><span>' +
                esc(vm.trick.winnerName) +
                ' 收</span>' +
                (vm.trick.penaltyPoints
                    ? '<span class="pen">甩牌失败：被管 ' +
                      vm.trick.penaltyCount +
                      ' 张，罚 ' +
                      vm.trick.penaltyPoints +
                      ' 分</span>'
                    : '') +
                '</div>';
        }
        var deadlineHtml = '';
        if (!replay && vm.deadline && vm.deadline.at) {
            var dsec = Math.max(0, Math.ceil((vm.deadline.at - S.now) / 1000));
            var dtype = vm.deadline.type === 'bury' ? '庄家扣底' : '亮主 / 反主';
            deadlineHtml =
                '<div class="center-deadline' +
                (dsec <= 5 ? ' urgent' : '') +
                '">' +
                dtype +
                ' <b data-countdown data-at="' +
                vm.deadline.at +
                '">' +
                dsec +
                '秒</b>' +
                (vm.deadline.type === 'bury' ? ' · 超时自动扣底' : ' · 超时自动结算') +
                '</div>';
        }
        var throwFailHtml = '';
        if (!replay && vm.trick && vm.trick.throwFail && !vm.trick.done) {
            var tf = vm.trick.throwFail;
            throwFailHtml =
                '<div class="center-throwfail">' +
                '<div class="tf-title">甩牌失败！' +
                esc(tf.seatName) +
                ' 收回 ' +
                tf.thrownCount +
                ' 张</div>' +
                '<div class="tf-forced">强制出 ' +
                tf.forcedCards.map(xsCard).join('') +
                '</div>' +
                '<div class="tf-pen">罚扣 ' +
                tf.penaltyPoints +
                ' 分（被管 ' +
                tf.penaltyCount +
                ' 张）</div>' +
                '</div>';
        }
        var actions = actionsHtml ? '<div class="center-actions">' + actionsHtml + '</div>' : '';
        var hands = '';
        if (!replay && vm.spectator && vm.revealPanels && vm.revealPanels.length) {
            hands = vm.revealPanels
                .map(function (p) {
                    return seatHandHtml(p, V.relOf(p.seat, vm.viewerSeat));
                })
                .join('');
        }
        return (
            seatBox(vm.topSeat, replay) +
            seatBox(vm.leftSeat, replay) +
            seatBox(vm.rightSeat, replay) +
            seatBox(vm.bottomSeat, replay) +
            hands +
            '<div class="center">' +
            '<div class="center-phase">' +
            esc(phaseText) +
            '</div>' +
            '<div class="center-hint">' +
            esc(hint) +
            '</div>' +
            deadlineHtml +
            throwFailHtml +
            trick +
            actions +
            '</div>'
        );
    }

    function sidebarHtml(vm) {
        var room = S.room;
        var g = room.game;
        var isSpec = vm.spectator;
        var html = '';

        // 牌局：得分 + 庄家/主牌（亮主阶段显示亮主情况），合成一个区块省空间
        var lines = [];
        if (vm.bankerTeam === null) {
            lines.push('闲家得分 <b>0</b> 分');
        } else if (isSpec) {
            lines.push(
                '闲家（' + (vm.defenderTeam === 0 ? '甲队 1·3' : '乙队 2·4') + '）得分 <b>' + vm.defenderPoints + '</b> 分'
            );
        } else {
            var myTeam = S.seat % 2;
            lines.push(
                (myTeam === vm.defenderTeam ? '我方' : '对方') + '（闲家）得分 <b>' + vm.defenderPoints + '</b> 分'
            );
        }
        if (vm.phase === 'bidding') {
            lines.push(
                '亮主：<b>' + esc(vm.bidText) + '</b>' + (vm.bidActedText ? ' <span class="dim">（已表态：' + esc(vm.bidActedText) + '）</span>' : '')
            );
        } else {
            lines.push('庄家：<b>' + esc(vm.bankerName) + '</b> · 主牌：<b>' + esc(vm.trumpText) + '</b>');
        }
        html += '<div class="side-sec"><div class="side-title">牌局</div><div class="side-text">' + lines.join('<br/>') + '</div></div>';

        // 底牌：观战者可见；庄家埋底/出牌后可见自己拿到的底牌（服务端按视角下发）
        if (vm.kitty && vm.kitty.cards.length) {
            html +=
                '<div class="side-sec"><div class="side-title">' +
                esc(vm.kitty.label) +
                '<small>' +
                vm.kitty.points +
                ' 分</small></div>' +
                '<div class="kitty-cards">' +
                vm.kitty.cards
                    .map(function (c) {
                        return smCard(c);
                    })
                    .join('') +
                '</div></div>';
        }

        // 已出过的牌（每轮 4 家出牌 + 赢家 + 分数，最新一轮在最上面）
        if (vm.history && vm.history.length) {
            var histList = vm.history.slice().reverse();
            var histHtml = '';
            for (var hh = 0; hh < histList.length; hh++) {
                var tr = histList[hh];
                var playsHtml = '';
                for (var pp = 0; pp < tr.plays.length; pp++) {
                    var pl = tr.plays[pp];
                    playsHtml +=
                        '<div class="ht-play' +
                        (pl.isWinner ? ' win' : '') +
                        '"><span class="ht-seat">' +
                        (pl.seat + 1) +
                        '</span>' +
                        pl.cards
                            .map(function (c) {
                                return xsCard(c);
                            })
                            .join('') +
                        '</div>';
                }
                histHtml +=
                    '<div class="hist-trick"><div class="ht-head"><span>第 ' +
                    tr.no +
                    ' 轮</span><span>' +
                    (tr.points ? tr.points + ' 分 · ' : '') +
                    esc(tr.winnerName) +
                    ' 收' +
                    (tr.penaltyPoints
                        ? ' <span class="hp">甩牌罚 ' + (tr.penaltyPoints > 0 ? '+' : '') + tr.penaltyPoints + '</span>'
                        : '') +
                    '</span></div><div class="ht-plays">' +
                    playsHtml +
                    '</div></div>';
            }
            html +=
                '<div class="side-sec"><div class="side-title">已出牌<small>' +
                vm.history.length +
                ' 轮</small></div><div class="hist-list">' +
                histHtml +
                '</div></div>';
        }

        // 观战控制
        if (isSpec) {
            html +=
                '<div class="side-sec"><div class="side-title">观战</div>' +
                '<div class="switch' +
                (S.globalView ? ' on' : '') +
                '" data-act="toggleGlobal"><span class="switch-text">全局观战（同时看 4 家）</span><span class="track"><span class="knob"></span></span></div>' +
                '<div class="switch-hint">' +
                (S.globalView
                    ? '已开启：4 家手牌显示在各自头像旁，底牌见上方'
                    : '未开启：点玩家头像查看手牌，再点收起；底牌见上方') +
                '</div></div>';
        }

        // 座位（两列紧凑）
        var seatLines = '';
        for (var i = 0; i < 4; i++) {
            var st = room.seats[i] || {};
            seatLines +=
                '<div class="seat-line" title="' +
                (i + 1) +
                ' 号位 ' +
                esc(st.name || '') +
                '"><span class="sl-left"><span class="sl-dot' +
                (i % 2 ? ' b' : '') +
                '"></span>' +
                (i + 1) +
                ' ' +
                esc(st.name || '—') +
                '</span>' +
                (g.bankerSeat === i
                    ? '<span class="sl-tag banker">庄</span>'
                    : '<span class="sl-tag">' + (i % 2 ? '乙队' : '甲队') + '</span>') +
                '</div>';
        }
        html += '<div class="side-sec"><div class="side-title">座位</div><div class="seat-list">' + seatLines + '</div></div>';

        // 动态
        var logs = (g.log || [])
            .slice(0, isSpec ? 2 : 3)
            .map(function (l) {
                return '<div>' + esc(l.text) + '</div>';
            })
            .join('');
        if (logs) html += '<div class="side-sec"><div class="side-title">动态</div><div class="side-log">' + logs + '</div></div>';
        return html;
    }

    // 牌面上方的亮主按钮栏：大王/小王/♠/♥/♣/♦；能亮则彩色可点，否则灰色
    function bidBarHtml(vm) {
        if (vm.phase !== 'bidding' || vm.spectator) return '';
        var btns = (vm.bidButtons || [])
            .map(function (b) {
                return (
                    '<button class="bid-btn ' +
                    b.cls +
                    (b.enabled ? ' on' : '') +
                    '"' +
                    (b.enabled ? ' data-act="bidbtn" data-key="' + b.key + '"' : ' disabled') +
                    ' title="' +
                    esc(b.label) +
                    '"><span class="bb-sym">' +
                    esc(b.symbol) +
                    '</span></button>'
                );
            })
            .join('');
        var tip = vm.bidActed
            ? vm.canBid
                ? '可点彩色按钮继续反主（不能自己反自己）'
                : '你已表态，等待其他人'
            : vm.canBid
            ? '点彩色按钮亮主 / 反主，或选择不亮'
            : '等待亮主';
        return (
            '<div class="bid-bar"><span class="bid-bar-label">亮主</span>' +
            btns +
            '<button class="bid-pass" data-act="pass"' +
            (vm.bidActed ? ' disabled' : '') +
            '>不亮</button><span class="bid-bar-tip">' +
            esc(tip) +
            '</span></div>'
        );
    }

    function actionButtons(vm) {
        var html = '';
        // 亮主按钮已移到牌面上方的 .bid-bar，这里不再重复渲染
        if (vm.phase === 'bury' && vm.canBury) {
            html +=
                '<button class="btn gold" data-act="bury">扣底 ' + vm.selectedCount + '/8</button>';
        }
        if (vm.canPlay) {
            html += '<button class="btn gold" data-act="play">出牌 ' + vm.selectedCount + ' 张</button>';
        }
        if (vm.canAdvance) {
            html += '<button class="btn gold" data-act="advance">继续</button>';
        }
        return html;
    }

    function handzoneHtml(vm) {
        var isSpec = vm.spectator;
        if (!isSpec) {
            var n = vm.myHand.length;
            // 33 张（庄家扣底前）也要完整显示在 1848px 内：按张数动态压缩重叠间距
            var step = n > 1 ? Math.min(66, Math.floor((1848 - 104) / (n - 1))) : 66;
            var ml = step - 104;
            // 发牌动画：进入新一局时逐张揭示（0.5s/张）。用绝对时间算延迟，
            // 使每次重渲染都能接续当前进度，不会被机器人的频繁 bump 重置成从头播放。
            var dealing = !!vm.dealing;
            var dealElapsed = dealing ? Date.now() - S.dealStartAt : 0;
            var visibleCards = vm.myHand
                .map(function (c, i) {
                    // 第 i 张应在 i*500ms 开始；负值表示动画已进行到该帧，浏览器直接跳过
                    var delay = dealing ? (i * 500 - dealElapsed) / 1000 : undefined;
                    return handCard(c, vm.canSelect, delay);
                })
                .join('');
            var dealMask = dealing
                ? '<div class="deal-mask"><span class="deal-spinner"></span>发牌中…</div>'
                : '';
            return (
                '<div class="handzone">' +
                bidBarHtml(vm) +
                '<div class="hz-head">' +
                '<div class="hz-info">手牌 ' +
                vm.handCount +
                ' 张' +
                (vm.selectedCount ? ' · 已选 <b>' + vm.selectedCount + '</b> 张' : '') +
                ' · 庄家 ' +
                esc(vm.bankerName) +
                '</div>' +
                '<div class="hz-hint-inline">' +
                (vm.canSelect
                    ? vm.phase === 'bury'
                        ? '点牌选择 8 张扣底，再点一次取消'
                        : '点牌选择，再点一次取消；只能选规则允许的牌'
                    : '') +
                '</div>' +
                '</div>' +
                '<div class="hand" style="--hand-ml:' +
                ml +
                'px">' +
                visibleCards +
                dealMask +
                '</div>' +
                '</div>'
            );
        }
        var rows = vm.revealPanels || [];
        var info = S.globalView
            ? '全局观战 · 4 家手牌显示在各自头像旁'
            : rows.length
            ? '已翻开 ' + rows.length + ' 家 · 手牌显示在对应头像旁'
            : '观战视角 · 点玩家头像查看手牌';
        var hint = S.globalView
            ? '点某个玩家头像可关闭全局，只看该玩家'
            : '再点一次头像收起；也可开启右侧「全局观战」同时看 4 家';
        return (
            '<div class="handzone spec">' +
            '<div class="hz-head"><div class="hz-info">' +
            info +
            '</div><div class="hz-hint-inline">' +
            hint +
            '</div></div>' +
            '</div>'
        );
    }

    function resultHtml(vm) {
        if (!vm.result) return '';
        if (vm.phase !== 'result' && vm.phase !== 'gameover') return '';
        var r = vm.result;
        var title = r.gameOver ? '整局结束' : '第 ' + vm.round + ' 局结束';
        var who = vm.spectator ? '' : r.upTeamText + ' ';
        var upText;
        if (r.gameOver) {
            upText = who + '打 A 守庄成功，整局获胜';
        } else if (r.promoted) {
            upText =
                who +
                '上台' +
                (r.upCount > 0 ? '，升 ' + r.upCount + ' 级 → 打 ' + r.levelText : '（换庄），不升级 → 打 ' + r.levelText);
        } else {
            upText = who + '守庄成功，升 ' + r.upCount + ' 级 → 打 ' + r.levelText;
        }
        var scoreText = r.defenderPoints + ' 分';
        if (r.penaltyTotal || r.kittyBonus > 0) {
            scoreText +=
                '（抓分 ' +
                r.grabbed +
                (r.penaltyTotal ? ' + 甩牌罚 ' + (r.penaltyTotal > 0 ? '+' : '') + r.penaltyTotal : '') +
                (r.kittyBonus > 0 ? ' + 抠底 ' + r.kittyPoints + '×' + r.kittyMult + ' = ' + r.kittyBonus : '') +
                '）';
        }
        var kittyText;
        if (r.kittyBonus > 0) kittyText = r.kittyPoints + ' 分 · 闲家抠底 ×' + r.kittyMult + '，得 ' + r.kittyBonus + ' 分';
        else if (r.kittyPoints > 0) kittyText = r.kittyPoints + ' 分 · 庄家守住底牌，闲家不得分';
        else kittyText = '0 分';
        var row = function (l, v) {
            return '<div class="result-row"><span class="rl">' + l + '</span><span class="rv">' + v + '</span></div>';
        };
        var html =
            '<div class="mask"><div class="result-card"><div class="result-title">' +
            title +
            '</div>' +
            row('闲家得分', esc(scoreText)) +
            (r.penaltyTotal
                ? row('甩牌罚分', (r.penaltyTotal > 0 ? '+' : '') + r.penaltyTotal + ' 分（' + (r.penaltyTotal > 0 ? '庄家方甩牌失败，闲家受益' : '闲家甩牌失败，从闲家分中扣') + '）')
                : '') +
            row('底牌', esc(kittyText)) +
            row('升级', esc(upText)) +
            '<div class="result-summary">' +
            esc(r.summary) +
            '</div><div class="result-btns">';
        if (S.room.log && S.room.log.rounds && S.room.log.rounds.length) {
            html += '<button class="btn gold" data-act="replayOpen">复盘</button>';
            html += '<button class="btn gold" data-act="statsOpen">技术统计</button>';
        }
        if (!r.gameOver) {
            html += '<button class="btn gold" data-act="nextRound">继续下一局</button>';
        } else {
            html += '<button class="btn gold" data-act="restart">重新开一局</button>';
        }
        html += '<button class="btn ghost" data-act="leave">回到首页</button>';
        html += '</div></div></div>';
        return html;
    }

    function renderTable() {
        var room = S.room;
        var isSpec = S.role === 'spectator';
        var rows = isSpec ? (S.globalView ? [0, 1, 2, 3] : S.revealed) : [];
        var dealing = S.dealRound === (room && room.game ? room.game.round : -1) && !S.dealDone;
        var vm = V.buildView(room, {
            viewerSeat: S.seat >= 0 ? S.seat : 0,
            spectator: isSpec,
            selected: S.selected,
            revealed: rows,
            dealing: dealing,
        });
        S.vm = vm;
        var meta = vm.scoreText;
        var canReplay =
            !!(room.log && room.log.rounds && room.log.rounds.length) &&
            (isSpec || vm.phase === 'result' || vm.phase === 'gameover');

        var html = '<div class="room">';
        html +=
            '<div class="hdr">' +
            '<div class="hdr-left"><span class="hdr-code">房间 ' +
            esc(vm.code) +
            '</span><span class="hdr-meta">第 ' +
            vm.round +
            ' 局 · 打 ' +
            esc(vm.levelText) +
            ' · ' +
            esc(meta) +
            '</span></div>' +
            '<div class="hdr-right">' +
            '<div class="trump-chip' +
            (vm.trumpRed ? ' red' : '') +
            '">主 <b>' +
            esc(vm.trumpText) +
            '</b></div>' +
            (canReplay ? '<button class="btn" data-act="replayOpen">复盘</button>' : '') +
            (canReplay ? '<button class="btn" data-act="statsOpen">统计</button>' : '') +
            '<button class="btn ghost" data-act="fullscreen">' +
            fsLabel() +
            '</button>' +
            '<button class="btn ghost" data-act="leave">' +
            (isSpec ? '退出观战' : '退出') +
            '</button>' +
            '</div></div>';
        html +=
            '<div class="main">' +
            '<div class="table-wrap">' +
            tableHtml(vm, false, null, actionButtons(vm)) +
            '</div>' +
            '<div class="side">' +
            sidebarHtml(vm) +
            '</div></div>';
        html += handzoneHtml(vm);
        html += resultHtml(vm);
        html += '</div>';
        stage.innerHTML = html;
    }

    /* ---------------- 复盘 ---------------- */

    function replayRounds() {
        return (S.room && S.room.log && S.room.log.rounds) || [];
    }

    function applyReplayStep(g, st) {
        if (st.type === 'bid') E.applyBid(g, st.seat, st.option || null);
        else if (st.type === 'finishBid') E.finishBidding(g);
        else if (st.type === 'bury') E.applyBury(g, st.seat, st.ids);
        else if (st.type === 'play') E.applyPlay(g, st.seat, st.ids);
        else if (st.type === 'advance') E.advanceTrick(g);
    }

    function buildReplayGame(rd, stepIdx) {
        var g = JSON.parse(JSON.stringify(rd.deal));
        for (var i = 0; i <= stepIdx && i < rd.steps.length; i++) {
            applyReplayStep(g, rd.steps[i]);
        }
        return g;
    }

    function seatNameOf(seat) {
        var st = S.room.seats[seat];
        return (st && st.name) || '座位' + (seat + 1);
    }

    function cardTextOf(id) {
        return E.cardText(E.parseCard(id));
    }

    function replayStepLabel(rd, stepIdx) {
        if (stepIdx < 0) return '开局发牌 · 打 ' + E.levelText(rd.deal.levelRank);
        var st = rd.steps[stepIdx];
        var nm = seatNameOf(st.seat);
        if (st.type === 'bid') return nm + (st.option ? ' 亮主：' + st.option.label : ' 不亮');
        if (st.type === 'bury') return nm + ' 扣底 8 张';
        if (st.type === 'play') {
            return (
                '第 ' + st.trick + ' 轮 · ' + nm + ' 出牌 ' + st.ids.map(cardTextOf).join(' ')
            );
        }
        if (st.type === 'advance') {
            return '第 ' + st.trick + ' 轮 · ' + seatNameOf(st.winner) + ' 收轮，得 ' + st.points + ' 分';
        }
        return '';
    }

    function stopReplayTimer() {
        if (S.replayTimer) {
            clearInterval(S.replayTimer);
            S.replayTimer = null;
        }
    }

    function startReplayAuto() {
        stopReplayTimer();
        S.replayTimer = setInterval(function () {
            if (!S.replay) {
                stopReplayTimer();
                return;
            }
            var rounds = replayRounds();
            var rd = rounds[S.replay.roundIdx];
            if (!rd) {
                stopReplayTimer();
                return;
            }
            if (S.replay.stepIdx >= rd.steps.length - 1) {
                S.replay.auto = false;
                stopReplayTimer();
                render();
                return;
            }
            S.replay.stepIdx += 1;
            render();
        }, 1100);
    }

    function openReplay() {
        var rounds = replayRounds();
        if (!rounds.length) return toast('还没有可复盘的记录');
        stopReplayTimer();
        S.stats = null;
        S.replay = { roundIdx: rounds.length - 1, stepIdx: -1, auto: false };
        render();
    }

    function closeReplay() {
        stopReplayTimer();
        S.replay = null;
        render();
    }

    function renderReplay() {
        var rp = S.replay;
        var rounds = replayRounds();
        if (!rounds[rp.roundIdx]) {
            S.replay = null;
            render();
            return;
        }
        var rd = rounds[rp.roundIdx];
        var total = rd.steps.length;
        var stepIdx = Math.max(-1, Math.min(rp.stepIdx, total - 1));
        rp.stepIdx = stepIdx;
        var g = buildReplayGame(rd, stepIdx);
        var fakeRoom = { code: S.room.code, mode: 'cloud', version: 0, seats: S.room.seats, game: g };
        var vm = V.buildView(fakeRoom, { viewerSeat: 0, spectator: true, selected: [], revealed: [0, 1, 2, 3] });
        var label = replayStepLabel(rd, stepIdx);

        var roundsHtml = rounds
            .map(function (r, i) {
                return (
                    '<button class="chip' +
                    (i === rp.roundIdx ? ' on' : '') +
                    '" data-act="replayRound" data-index="' +
                    i +
                    '">第 ' +
                    r.round +
                    ' 局</button>'
                );
            })
            .join('');

        var maxTrick = 0;
        rd.steps.forEach(function (st) {
            if (st.trick > maxTrick) maxTrick = st.trick;
        });
        var trickChips =
            '<button class="chip' +
            (stepIdx < 0 ? ' on' : '') +
            '" data-act="replayStep" data-step="-1">开局</button>';
        for (var t = 1; t <= maxTrick; t++) {
            var last = -1;
            for (var k = 0; k < rd.steps.length; k++) {
                if (rd.steps[k].trick === t) last = k;
            }
            if (last < 0) continue;
            var on = stepIdx >= 0 && rd.steps[stepIdx].trick === t;
            trickChips +=
                '<button class="chip' +
                (on ? ' on' : '') +
                '" data-act="replayStep" data-step="' +
                last +
                '">' +
                t +
                ' 轮</button>';
        }

        var handsHtml = vm.revealPanels
            .map(function (p) {
                return (
                    '<div class="rp-hand">' +
                    '<div class="rp-hand-head"><span>座位 ' +
                    (p.seat + 1) +
                    ' · <b>' +
                    esc(p.name) +
                    '</b>' +
                    (g.bankerSeat === p.seat ? ' · 庄' : '') +
                    '</span><span>' +
                    p.count +
                    ' 张</span></div>' +
                    '<div class="rp-hand-cards">' +
                    handRowsHtml(p.cards, 'rp-hrow') +
                    '</div></div>'
                );
            })
            .join('');

        var kittyHtml = '';
        if (vm.kitty && vm.kitty.cards.length) {
            kittyHtml =
                '<div class="rp-kitty"><span class="rp-kitty-label">' +
                esc(vm.kitty.label) +
                ' · ' +
                vm.kitty.points +
                ' 分</span><div class="rp-kitty-cards">' +
                vm.kitty.cards
                    .map(function (c) {
                        return smCard(c);
                    })
                    .join('') +
                '</div></div>';
        }

        stage.innerHTML =
            '<div class="replay">' +
            '<div class="rp-head">' +
            '<div class="rp-head-left"><div class="rp-title">复盘 · 房间 ' +
            esc(S.room.code) +
            '</div><div class="rp-rounds">' +
            roundsHtml +
            '</div></div>' +
            '<div class="rp-step">' +
            esc(label) +
            '</div>' +
            '<button class="btn ghost" data-act="fullscreen">' +
            fsLabel() +
            '</button>' +
            '<button class="btn ghost" data-act="replayClose">关闭复盘</button>' +
            '</div>' +
            '<div class="rp-body">' +
            '<div class="rp-table">' +
            tableHtml(vm, true, {
                phase: '复盘回放',
                hint: '第 ' + rd.round + ' 局 · 打 ' + E.levelText(rd.deal.levelRank),
            }, '') +
            kittyHtml +
            '</div>' +
            '<div class="rp-hands">' +
            handsHtml +
            '</div>' +
            '</div>' +
            '<div class="rp-controls">' +
            '<div class="rp-row">' +
            '<button class="btn sm" data-act="replayStep" data-step="-1">回到开局</button>' +
            '<button class="btn sm" data-act="replayPrev">◀ 上一步</button>' +
            '<button class="btn sm" data-act="replayNext">下一步 ▶</button>' +
            '<button class="btn sm gold" data-act="replayAuto">' +
            (rp.auto ? '⏸ 暂停' : '▶ 自动播放') +
            '</button>' +
            '<span class="rp-counter">第 ' +
            (stepIdx + 2) +
            ' / ' +
            (total + 1) +
            ' 步</span>' +
            '</div>' +
            '<div class="rp-row"><span class="rp-label">轮</span><div class="rp-chips">' +
            trickChips +
            '</div></div>' +
            '</div>' +
            '</div>';
    }

    /* ---------------- 技术统计与表现评分 ---------------- */

    function openStats() {
        var rounds = replayRounds();
        if (!rounds.length) return toast('还没有可统计的记录');
        stopReplayTimer();
        S.replay = null;
        S.stats = { seat: S.seat >= 0 ? S.seat : 0 };
        render();
    }

    function closeStats() {
        S.stats = null;
        render();
    }

    function statsHtml() {
        var rounds = replayRounds();
        var names = (S.room.seats || []).map(function (s) { return s.name; });
        var data = window.Stats.compute({ rounds: rounds }, names);
        var sel = S.stats.seat;
        var rank = data.seats.slice().sort(function (a, b) { return b.score - a.score; });
        var cols = [
            ['pointsCaught', '抓分'], ['tricksWon', '赢轮'], ['ruffs', '将吃'],
            ['leads', '领出'], ['throwsOk', '甩成'], ['throwFails', '甩败'],
            ['dumpedPoints', '垫分'], ['overtook', '压队友'], ['kitty', '抠底'],
        ];
        var ths = cols.map(function (c) { return '<th>' + c[1] + '</th>'; }).join('');
        var rows = data.seats.map(function (s) {
            var tds = cols.map(function (c) { return '<td>' + s.metrics[c[0]] + '</td>'; }).join('');
            var cls = s.score > 0 ? 'pos' : s.score < 0 ? 'neg' : '';
            return '<tr class="' + (s.seat === sel ? 'sel ' : '') + 'st-row" data-act="statsSeat" data-seat="' + s.seat + '">' +
                '<td class="st-name">' + esc(s.name) + '</td>' +
                '<td class="st-score ' + cls + '">' + (s.score > 0 ? '+' : '') + s.score + '</td>' +
                tds + '</tr>';
        }).join('');
        var me = data.seats[sel];
        var reasons = (me.reasons || []).slice().reverse();
        var reasonHtml = reasons.length
            ? reasons.map(function (r) {
                var tag = r.round > 0 ? '第' + r.round + '轮' : '开局';
                var cls = r.delta > 0 ? 'pos' : 'neg';
                return '<div class="st-reason"><span class="st-rround">' + tag + '</span>' +
                    '<span class="st-rlabel">' + esc(r.label) + '</span>' +
                    '<span class="st-rdelta ' + cls + '">' + (r.delta > 0 ? '+' : '') + r.delta + '</span></div>';
            }).join('')
            : '<div class="st-empty">暂无评分明细</div>';
        var best = rank[0];
        var summary = '共 ' + data.totalRounds + ' 局 · 表现最佳：' + esc(best.name) + '（' + (best.score > 0 ? '+' : '') + best.score + '）';

        stage.innerHTML =
            '<div class="stats-panel">' +
            '<div class="st-head">' +
            '<div><div class="st-title">技术统计 · 表现评分</div><div class="st-sub">' + esc(summary) + '</div></div>' +
            '<div class="st-head-btns">' +
            '<button class="btn ghost" data-act="fullscreen">' + fsLabel() + '</button>' +
            '<button class="btn ghost" data-act="statsClose">关闭</button>' +
            '</div></div>' +
            '<div class="st-body">' +
            '<div class="st-table-wrap"><table class="st-table"><thead><tr>' +
            '<th>玩家</th><th>表现分</th>' + ths + '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<div class="st-detail"><div class="st-detail-title">' + esc(me.name) + ' 的评分明细（点表格行切换玩家）</div>' +
            '<div class="st-reasons">' + reasonHtml + '</div></div>' +
            '</div>' +
            '<div class="st-legend">表现分按决策质量加减：赢轮/抓分/将吃/甩牌成功/抠底加分；甩牌失败/垫分/压队友扣分。' +
            '黄色高亮为当前查看的玩家。</div>' +
            '</div>';
    }

    /* ---------------- 渲染入口 ---------------- */

    function render() {
        if (S.screen === 'room') {
            if (!S.room) {
                stage.innerHTML = '<div class="loading">正在进入房间…</div>';
                return;
            }
            if (S.stats) {
                renderStats();
                return;
            }
            if (S.replay) {
                renderReplay();
                return;
            }
            if (S.room.status === 'waiting') {
                renderLobby();
                return;
            }
            renderTable();
            return;
        }
        renderHome();
    }

    /* ---------------- 联机：长轮询 ---------------- */

    function enterRoom(code, token, role) {
        S.code = code;
        S.token = token || '';
        S.role = role;
        S.seat = role === 'spectator' ? 0 : -1;
        S.room = null;
        S.version = 0;
        S.selected = [];
        S.revealed = [];
        S.globalView = false;
        S.lastPhase = '';
        S.advanceKey = '';
        S.replay = null;
        S.stats = null;
        stopReplayTimer();
        stopDealAnim();
        S.dealRound = -1;
        S.dealStartAt = 0;
        S.dealDone = false;
        clearAdvance();
        if (role === 'player' && token) lsSet('sj_tok_' + code, token);
        S.screen = 'room';
        try {
            var p = new URLSearchParams(location.search);
            p.set('room', code);
            history.replaceState(null, '', location.pathname + '?' + p.toString());
        } catch (e) {}
        render();
        startPolling(code);
    }

    function startPolling(code) {
        S.pollGen += 1;
        var gen = S.pollGen;
        (function loop() {
            if (gen !== S.pollGen || S.code !== code) return;
            var q =
                'code=' +
                encodeURIComponent(code) +
                '&since=' +
                S.version +
                '&role=' +
                S.role +
                '&token=' +
                encodeURIComponent(S.token);
            fetch('/api/state?' + q)
                .then(function (r) {
                    return r.json().then(function (data) {
                        return { ok: r.ok, data: data };
                    });
                })
                .then(function (res) {
                    if (gen !== S.pollGen || S.code !== code) return;
                    if (!res.ok || res.data.error) {
                        toast(res.data.error || '连接已断开');
                        leaveRoom();
                        return;
                    }
                    if (res.data.version > S.version) applyRemote(res.data);
                    loop();
                })
                .catch(function () {
                    if (gen !== S.pollGen) return;
                    setTimeout(loop, 1500);
                });
        })();
    }

    function applyRemote(data) {
        S.room = data.room;
        S.version = data.version;
        if (data.you) {
            S.role = data.you.role;
            S.seat = data.you.seat;
        }
        var phase = S.room.game ? S.room.game.phase : '';
        if (S.lastPhase && S.lastPhase !== phase) S.selected = [];
        S.lastPhase = phase;
        if (S.room.status === 'waiting') {
            S.selected = [];
            S.revealed = [];
        }
        if (S.selected.length) {
            var hand = (S.room.game.hands[S.seat] || []).filter(Boolean);
            S.selected = S.selected.filter(function (id) {
                return hand.indexOf(id) >= 0;
            });
        }
        if (S.replay) {
            var rounds = replayRounds();
            if (!rounds[S.replay.roundIdx]) {
                S.replay = null;
                stopReplayTimer();
            }
        }
        maybeStartDealAnim();
        notifyThrowFail();
        render();
        scheduleAdvance();
    }

    function notifyThrowFail() {
        var g = S.room && S.room.game;
        var tf = g && g.trick && g.trick.throwFail;
        if (!tf) {
            S.lastThrowFailKey = '';
            return;
        }
        var key = g.round + ':' + g.history.length + ':' + tf.seat + ':' + (tf.thrownIds || []).length;
        if (key === S.lastThrowFailKey) return;
        S.lastThrowFailKey = key;
        var names = (S.room.seats || []).map(function (s, i) {
            return (s && s.name) || '玩家' + (i + 1);
        });
        toast(
            '甩牌失败！' +
                (names[tf.seat] || '') +
                ' 收回 ' +
                (tf.thrownIds || []).length +
                ' 张，强制出 ' +
                (tf.forcedIds || []).length +
                ' 张，罚扣 ' +
                (tf.penaltyPoints || 0) +
                ' 分'
        );
    }

    function leaveRoom() {
        S.pollGen += 1;
        clearAdvance();
        stopReplayTimer();
        stopDealAnim();
        S.code = '';
        S.token = '';
        S.room = null;
        S.version = 0;
        S.selected = [];
        S.revealed = [];
        S.globalView = false;
        S.lastPhase = '';
        S.replay = null;
        S.stats = null;
        S.screen = 'home';
        try {
            var p = new URLSearchParams(location.search);
            p.delete('room');
            history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p.toString() : ''));
        } catch (e) {}
        render();
    }

    /* ---------------- 发牌动画（0.5s / 张） ---------------- */

    function stopDealAnim() {
        if (S.dealTimer) {
            clearInterval(S.dealTimer);
            S.dealTimer = null;
        }
    }
    function maybeStartDealAnim() {
        var g = S.room && S.room.game;
        if (!g || S.room.status !== 'playing') {
            stopDealAnim();
            return;
        }
        // 新一局：局号变化才重新播放；已播过的局不重复。
        // 注意：这里不再因 phase 离开 bidding 而停止——机器人会在发牌阶段快速行动，
        // 动画应继续按绝对时间播完，而不是被重渲染反复重置。
        if (S.dealRound === g.round) return;
        stopDealAnim();
        S.dealRound = g.round;
        S.dealStartAt = Date.now();
        S.dealDone = false;
        var total = S.role === 'spectator' ? 0 : (g.hands[S.seat] || []).length;
        if (total <= 0) {
            S.dealDone = true;
            return;
        }
        // 只用一个定时器在全部发完后去掉蒙层；中途的 DOM 重建由绝对时间 delay 接续进度。
        var dealGame = g;
        S.dealTimer = setTimeout(function () {
            S.dealTimer = null;
            S.dealDone = true;
            if (S.screen === 'room' && S.room && S.room.game === dealGame && !S.replay) render();
        }, total * 500 + 400);
    }

    /* ---------------- 收轮推进 ---------------- */

    function clearAdvance() {
        if (S.advanceTimer) {
            clearTimeout(S.advanceTimer);
            S.advanceTimer = null;
        }
    }

    function scheduleAdvance() {
        var room = S.room;
        if (!room || !room.game) return;
        var g = room.game;
        if (g.phase !== 'play' || !g.trick || !g.trick.done) {
            clearAdvance();
            S.advanceKey = '';
            return;
        }
        var key = S.version + ':' + g.trick.winner;
        if (S.advanceKey === key) return;
        clearAdvance();
        S.advanceKey = key;
        var isWinner = S.role === 'player' && S.seat === g.trick.winner;
        var delay = isWinner ? 1800 : 5000;
        S.advanceTimer = setTimeout(function () {
            S.advanceTimer = null;
            var cur = S.room && S.room.game;
            if (!cur || cur.phase !== 'play' || !cur.trick || !cur.trick.done) return;
            if (S.role !== 'player') return;
            sendAction({ type: 'advance' }, true);
        }, delay);
    }

    /* ---------------- 操作 ---------------- */

    function sendAction(action, silent) {
        return api('/api/action', { code: S.code, token: S.token, action: action }).then(function (data) {
            if (!data.ok) {
                if (!silent) toast(data.error || '操作失败');
                return false;
            }
            return true;
        });
    }

    function onCreate() {
        if (S.busy) return;
        var name = (S.nickname || '').trim() || '玩家';
        S.busy = true;
        api('/api/create', { name: name }).then(function (data) {
            S.busy = false;
            if (data.error) return toast(data.error);
            lsSet('sj_name', name);
            enterRoom(data.code, data.token, 'player');
        });
    }

    function onJoin() {
        if (S.busy) return;
        var code = (S.joinCode || '').trim();
        if (!/^\d{6}$/.test(code)) return toast('请输入 6 位房间号');
        var name = (S.nickname || '').trim() || '玩家';
        S.busy = true;
        api('/api/join', { code: code, name: name, token: lsGet('sj_tok_' + code) }).then(function (data) {
            S.busy = false;
            if (data.error) {
                if (data.spectate) {
                    toast(data.reason === 'full' ? '房间已满，已以观战身份进入' : '这局已经开始，已以观战身份进入');
                    enterRoom(code, '', 'spectator');
                    return;
                }
                return toast(data.error);
            }
            lsSet('sj_name', name);
            enterRoom(code, data.token, 'player');
        });
    }

    function onSpectate() {
        if (S.busy) return;
        var code = (S.joinCode || '').trim();
        if (!/^\d{6}$/.test(code)) return toast('请输入 6 位房间号');
        S.busy = true;
        fetch('/api/state?code=' + encodeURIComponent(code) + '&since=0&role=spectator')
            .then(function (r) {
                return r.json();
            })
            .then(function (data) {
                S.busy = false;
                if (data.error) return toast(data.error);
                enterRoom(code, '', 'spectator');
            })
            .catch(function () {
                S.busy = false;
                toast('网络异常，请重试');
            });
    }

    function onSit(seat) {
        if (S.role !== 'player') return toast('观战者不能入座');
        if (!S.room || S.room.status !== 'waiting') return;
        if (S.seat === seat) return;
        var st = S.room.seats[seat];
        if (st && st.uid) return toast('这个座位已经有人了');
        sendAction({ type: 'sit', seat: seat });
    }

    function onReady() {
        if (S.role !== 'player' || !S.room) return;
        if (S.seat < 0) return toast('先选一个座位');
        var st = S.room.seats[S.seat];
        var cur = !!(st && st.ready);
        sendAction({ type: 'ready', value: !cur });
    }

    function onAddBot() {
        if (S.role !== 'player' || !S.room || S.room.status !== 'waiting') return;
        sendAction({ type: 'addBot' });
    }

    function onRemoveBot(seat) {
        if (S.role !== 'player' || !S.room || S.room.status !== 'waiting') return;
        sendAction({ type: 'removeBot', seat: seat });
    }

    function canSelectNow() {
        var g = S.room && S.room.game;
        if (!g || S.role !== 'player' || !S.room || S.room.status !== 'playing') return false;
        if (g.phase === 'bury') return g.bankerSeat === S.seat;
        if (g.phase === 'play') return g.turn === S.seat && !(g.trick && g.trick.done);
        return false;
    }

    function onCard(id) {
        if (S.role !== 'player' || !S.room) return;
        if (S.room.status !== 'playing') return;
        var g = S.room.game;
        if (!canSelectNow()) {
            if (g.phase === 'play' && g.turn !== S.seat && !(g.trick && g.trick.done)) toast('还没轮到你出牌');
            return;
        }
        var idx = S.selected.indexOf(id);
        var nextSel;
        if (idx >= 0) {
            nextSel = S.selected.slice();
            nextSel.splice(idx, 1);
        } else {
            if (g.phase === 'bury' && S.selected.length >= 8) return toast('最多选 8 张底牌');
            nextSel = S.selected.concat([id]);
        }
        var hand = (g.hands[S.seat] || []).filter(function (x) {
            return typeof x === 'string';
        });
        var ctx = { trumpSuit: g.trumpSuit, levelRank: g.levelRank };
        if (g.phase === 'play') {
            var chk = E.selectionFeasible(hand, nextSel, g.trick, ctx);
            if (!chk.ok) return toast(chk.message);
        }
        S.selected = nextSel;
        render();
    }

    function onBid(index) {
        var opt = S.vm && S.vm.bidOptions[index];
        if (!opt) return;
        sendAction({
            type: 'bid',
            option: { priority: opt.priority, suit: opt.suit, cards: opt.cards, label: opt.label },
        });
    }

    function onBidByKey(key) {
        var btns = (S.vm && S.vm.bidButtons) || [];
        var b = null;
        for (var i = 0; i < btns.length; i++) {
            if (btns[i].key === key) {
                b = btns[i];
                break;
            }
        }
        if (!b || !b.enabled || !b.option) return toast('当前无法亮这门花色');
        var o = b.option;
        sendAction({
            type: 'bid',
            option: { priority: o.priority, suit: o.suit, cards: o.cards, label: o.label },
        });
    }

    function onPass() {
        sendAction({ type: 'bid', option: null });
    }

    function onBury() {
        if (S.selected.length !== 8) return toast('请选择 8 张底牌');
        sendAction({ type: 'bury', ids: S.selected.slice() }).then(function (ok) {
            if (ok) {
                S.selected = [];
                render();
            }
        });
    }

    function onPlay() {
        if (!S.selected.length) return toast('先选牌');
        sendAction({ type: 'play', ids: S.selected.slice() }).then(function (ok) {
            if (ok) {
                S.selected = [];
                render();
            }
        });
    }

    function onAdvance() {
        clearAdvance();
        sendAction({ type: 'advance' });
    }

    function onNextRound() {
        sendAction({ type: 'nextRound' });
    }

    function onRestart() {
        if (!window.confirm('重新开一局？当前比分和级别都会清空，回到大厅重新准备。')) return;
        sendAction({ type: 'restart' });
    }

    function onAvatar(seat) {
        if (S.role !== 'spectator') return;
        if (S.globalView) {
            // 从全局视角切回单人查看
            S.globalView = false;
            S.revealed = [seat];
            render();
            return;
        }
        var idx = S.revealed.indexOf(seat);
        if (idx >= 0) S.revealed.splice(idx, 1);
        else S.revealed.push(seat);
        render();
    }

    function inviteUrl() {
        var p = new URLSearchParams(location.search);
        p.set('room', S.code);
        return location.origin + location.pathname + '?' + p.toString();
    }

    function onCopy() {
        var url = inviteUrl();
        var fallback = function () {
            var ta = document.createElement('textarea');
            ta.value = url;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try {
                document.execCommand('copy');
            } catch (e) {}
            document.body.removeChild(ta);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(url).then(
                function () {
                    toast('邀请链接已复制');
                },
                function () {
                    fallback();
                    toast('邀请链接已复制');
                }
            );
        } else {
            fallback();
            toast('邀请链接已复制');
        }
    }

    function onLeave() {
        if (S.role === 'player' && S.room && S.room.status === 'waiting') {
            // 大厅里离开 = 让出名额
            sendAction({ type: 'leaveRoom' }, true);
        }
        leaveRoom();
    }

    /* ---------------- 复盘操作 ---------------- */

    function replayJump(stepIdx) {
        if (!S.replay) return;
        stopReplayTimer();
        S.replay.auto = false;
        S.replay.stepIdx = stepIdx;
        render();
    }

    /* ---------------- 事件 ---------------- */

    stage.addEventListener('click', function (e) {
        var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
        if (!el) return;
        var act = el.getAttribute('data-act');
        if (act === 'create') return onCreate();
        if (act === 'join') return onJoin();
        if (act === 'spectate') return onSpectate();
        if (act === 'sit') return onSit(Number(el.getAttribute('data-seat')));
        if (act === 'ready') return onReady();
        if (act === 'addbot') return onAddBot();
        if (act === 'removebot') return onRemoveBot(Number(el.getAttribute('data-seat')));
        if (act === 'card') return onCard(el.getAttribute('data-id'));
        if (act === 'bid') return onBid(Number(el.getAttribute('data-index')));
        if (act === 'bidbtn') return onBidByKey(el.getAttribute('data-key'));
        if (act === 'pass') return onPass();
        if (act === 'bury') return onBury();
        if (act === 'play') return onPlay();
        if (act === 'advance') return onAdvance();
        if (act === 'nextRound') return onNextRound();
        if (act === 'restart') return onRestart();
        if (act === 'fullscreen') return onFullscreen();
        if (act === 'avatar') return onAvatar(Number(el.getAttribute('data-seat')));
        if (act === 'toggleGlobal') {
            S.globalView = !S.globalView;
            render();
            return;
        }
        if (act === 'copy') return onCopy();
        if (act === 'leave') return onLeave();
        if (act === 'replayOpen') return openReplay();
        if (act === 'replayClose') return closeReplay();
        if (act === 'statsOpen') return openStats();
        if (act === 'statsClose') return closeStats();
        if (act === 'statsSeat') {
            if (!S.stats) return;
            S.stats.seat = Number(el.getAttribute('data-seat'));
            render();
            return;
        }
        if (act === 'replayPrev') {
            if (!S.replay) return;
            return replayJump(Math.max(-1, S.replay.stepIdx - 1));
        }
        if (act === 'replayNext') {
            if (!S.replay) return;
            var rd = replayRounds()[S.replay.roundIdx];
            if (!rd) return;
            return replayJump(Math.min(rd.steps.length - 1, S.replay.stepIdx + 1));
        }
        if (act === 'replayStep') return replayJump(Number(el.getAttribute('data-step')));
        if (act === 'replayRound') {
            if (!S.replay) return;
            stopReplayTimer();
            S.replay.roundIdx = Number(el.getAttribute('data-index'));
            S.replay.stepIdx = -1;
            S.replay.auto = false;
            render();
            return;
        }
        if (act === 'replayAuto') {
            if (!S.replay) return;
            if (S.replay.auto) {
                S.replay.auto = false;
                stopReplayTimer();
            } else {
                var rd2 = replayRounds()[S.replay.roundIdx];
                if (rd2 && S.replay.stepIdx >= rd2.steps.length - 1) S.replay.stepIdx = -1;
                S.replay.auto = true;
                startReplayAuto();
            }
            render();
            return;
        }
    });

    stage.addEventListener('input', function (e) {
        var t = e.target;
        if (!t || !t.id) return;
        if (t.id === 'nick') {
            S.nickname = t.value;
            lsSet('sj_name', t.value);
        }
        if (t.id === 'code') {
            var clean = t.value.replace(/\D/g, '').slice(0, 6);
            if (t.value !== clean) t.value = clean;
            S.joinCode = clean;
        }
    });

    stage.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        var t = e.target;
        if (t && t.id === 'code') onJoin();
    });

    /* ---------------- 启动 ---------------- */

    function init() {
        fitStage();
        S.nickname = lsGet('sj_name');
        try {
            var params = new URLSearchParams(location.search);
            var room = params.get('room');
            if (room && /^\d{6}$/.test(room)) S.joinCode = room;
        } catch (e) {}
        render();
    }

    init();
})();
