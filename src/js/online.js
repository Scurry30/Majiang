/*
 *  麻将联机客户端
 *
 *  与服务端的分工：服务端权威，这里只渲染下发的 view、把点击变成 answer。
 *  本地不跑引擎，也不推导牌局——所以断线重连只需要重渲染当前 phase。
 */
"use strict";

(function () {

    const LS_UID  = 'MajiangOnline.uid';
    const LS_NICK = 'MajiangOnline.nick';

    const S = {
        uid:  localStorage.getItem(LS_UID) || '',
        nick: localStorage.getItem(LS_NICK) || '',
        forced_uid: false,
        code: null,
        seat: null,
        spectator: false,
        room: null,
        view: null,
        ask: null,
        selected: null,
        result: null,
        shown_code: false,
        timer: null,
        live: new Map(),        // askId -> {seat, timeout, at}，别人正在思考
        hist: null,             // 战绩页数据
        rp: null,               // 回放：{data, i, playing}
    };

    let sock = null;

    /* ---------- 小工具 ---------- */

    const el = id => document.getElementById(id);
    const qs = s => document.querySelector(s);

    const TILE_NAME = { z1: '东', z2: '南', z3: '西', z4: '北', z5: '白', z6: '发', z7: '中' };

    function tile_name(p) {
        if (!p) return '';
        const suit = { m: '万', p: '筒', s: '条' }[p[0]];
        return suit ? (p.slice(1) + suit) : (TILE_NAME[p] || p);
    }

    function tile_img(p, cls = '') {
        return `<img class="pai ${cls}" src="img/${p}.gif" alt="${tile_name(p)}" data-tile="${p}">`;
    }

    function sort_key(p) {
        const suit = { m: 0, p: 1, s: 2, z: 3 }[p[0]];
        return (suit == null ? 4 : suit) * 10 + Number(p.slice(1));
    }

    let toast_timer = null;
    function toast(msg) {
        const t = el('ol-toast');
        t.textContent = msg;
        t.classList.add('on');
        clearTimeout(toast_timer);
        toast_timer = setTimeout(() => t.classList.remove('on'), 2200);
    }

    function send(ev, data) {
        return new Promise(res => {
            if (!sock) return res({ ok: false, code: 'NO_SOCKET', message: '还没连上服务' });

            const do_emit = () => sock.emit(ev, data, r => res(r || { ok: false }));

            if (sock.connected) return do_emit();

            /* 刚打开页面就连点：等这一轮连接完成再发，别让用户莫名其妙失败 */
            const timer = setTimeout(() => {
                sock.off('connect', on_connect);
                res({ ok: false, code: 'OFFLINE', message: '连不上服务，确认和电脑在同一个 WiFi' });
            }, 8000);

            const on_connect = () => {
                clearTimeout(timer);
                do_emit();
            };
            sock.once('connect', on_connect);
        });
    }

    function show(name) {
        for (const s of document.querySelectorAll('section')) s.classList.remove('on');
        const target = el('ol-' + name);
        if (target) target.classList.add('on');
    }

    /* ---------- 连接 ---------- */

    function save_uid(uid) {
        S.uid = uid;
        /* 用 ?uid= 指定过身份就不写本地，方便一台电脑开多个标签试四个人 */
        if (!S.forced_uid) localStorage.setItem(LS_UID, uid);
    }

    function connect() {
        sock = io({ transports: ['websocket'] });

        sock.on('connect', () => {
            /* 断线重连：带着 uid 和房号回到原座位 */
            if (S.code && S.uid) join({ room: S.code, uid: S.uid, nick: S.nick });
        });

        sock.on('disconnect', () => {
            toast('连接断开，正在重连…');
            el('ol-acts').innerHTML = '';
        });

        sock.on('room', v => {
            S.room = v;
            if (v.status !== 'playing') { S.live.clear(); clear_hint(); }
            render();
        });
        sock.on('view', v => { S.view = v; if (S.room && S.room.status === 'playing') render_table(); });
        sock.on('ask', v => { S.ask = v; render_actions(); });
        sock.on('settle', v => { S.result = v; S.live.clear(); clear_hint(); render_settle(); });
        sock.on('progress', p => {
            if (!p || p.seat == null) return;
            if (p.kind == null) S.live.delete(p.askId);
            else S.live.set(p.askId, { seat: p.seat, timeout: p.timeout, at: Date.now() });
            render_rings();
        });
        sock.on('host', v => toast(`房主已转给 ${v.nick}`));
        sock.on('error', v => toast(v.message || '操作失败'));
        sock.on('bye', v => {
            toast(v.reason || '房间已解散');
            S.code = null;
            location.hash = '';
            show('lobby');
        });
    }

    /* ---------- 入口 ---------- */

    async function create() {
        const nick = el('ol-nick').value.trim();
        if (nick) { S.nick = nick; localStorage.setItem(LS_NICK, nick); }

        const r = await send('create', {
            uid: S.uid || undefined, nick: S.nick || undefined,
            rule_id: 'taizhou', rounds: 4, timeout: 'standard',
        });
        if (!r.ok) return toast(r.message || '建房失败');

        save_uid(r.uid);
        S.code = r.code;
        S.seat = r.seat;
        S.room = r.room;
        if (r.recovery_code) S.shown_code = false;

        location.hash = '#/r/' + r.code;
        show('room');
        render();
    }

    async function join(p) {
        const r = await send('join', {
            room: (p && p.room) || S.code,
            uid: (p && p.uid) || S.uid || undefined,
            nick: S.nick || undefined,
            mode: 'play',
        });
        if (!r.ok) {
            toast(r.message || '加入失败');
            if (r.code === 'NO_ROOM') { S.code = null; location.hash = ''; show('lobby'); }
            return;
        }

        save_uid(r.uid);
        S.code = r.code;
        S.seat = r.seat;
        S.spectator = !!r.spectator;
        S.room = r.room;

        location.hash = '#/r/' + r.code;
        render();
    }

    async function join_by_code() {
        const code = el('ol-join-code').value.replace(/\D/g, '').slice(0, 4);
        if (code.length !== 4) return toast('请输入 4 位房号');
        await join({ room: code });
    }

    async function claim() {
        const code = el('ol-reclaim').value;
        const r = await send('claim', { code });
        if (!r.ok) return toast(r.message || '恢复码不对');
        save_uid(r.uid);
        if (r.nick) { S.nick = r.nick; localStorage.setItem(LS_NICK, r.nick); el('ol-nick').value = r.nick; }
        toast(`已找回身份：${r.nick}`);
    }

    /* ---------- 房间 ---------- */

    async function ready(on) {
        const r = await send('ready', { on });
        if (!r.ok) toast(r.message || '操作失败');
    }

    async function start() {
        const r = await send('start', {});
        if (!r.ok) toast(r.why || r.message || '还不能开始');
    }

    async function next_round() {
        const r = await send('next', {});
        if (!r.ok) toast(r.code === 'ROUNDS_DONE' ? '局数已打完，回房间开新的一桌' : (r.message || '操作失败'));
    }

    async function back_to_room() {
        const r = await send('reset', {});
        if (!r.ok) return toast(r.message || '操作失败');
        S.result = null;
        show('room');
    }

    function render() {
        const v = S.room;
        if (!v) return;

        if (v.status === 'playing') { show('table'); render_table(); return; }

        if (v.status === 'result') {
            /* 结算浮层由 settle 事件填充；还没收到就先停在牌桌 */
            if (S.result) { show('result'); render_settle(); }
            else { show('table'); render_table(); }
            return;
        }

        show('room');
        render_room();
    }

    function render_room() {
        const v = S.room;

        el('ol-code').textContent = '房号 ' + v.code;
        el('ol-meta').textContent = `${v.rule_name} · ${v.rounds} 局 · ${timeout_name(v.timeout)}`;

        el('ol-seats').innerHTML = v.seats.map(s => {
            if (!s.uid) {
                return `<div class="seat empty">座位 ${s.seat + 1} · 等待加入</div>`;
            }
            const tags = [];
            if (s.uid === v.host) tags.push('<span class="tag host">房主</span>');
            if (s.online === false) tags.push('<span class="tag off">离线</span>');
            else if (s.auto) tags.push('<span class="tag">托管</span>');

            return `<div class="seat ${s.ready ? 'ready' : ''}">
                <div class="who">
                    <span class="av">${(s.nick || '?').slice(0, 1)}</span>
                    <span class="nm">${esc(s.nick)}</span>
                    ${tags.join('')}
                </div>
                <div class="st">${s.ready ? '已准备' : '未准备'}</div>
            </div>`;
        }).join('');

        const link = `http://${location.host}/#/r/${v.code}`;
        el('ol-link').value = link;

        /* 恢复码：默认打码，点了才亮 */
        const code = v.my && v.my.code;
        el('ol-mycode').textContent = code
            ? (S.shown_code ? code : '●●●●●●')
            : '—';
        el('ol-showcode').textContent = S.shown_code ? '隐藏' : '显示';
        el('ol-showcode').style.display = code ? '' : 'none';

        const is_host = v.my && v.my.is_host;
        el('ol-ready').style.display = (v.my && v.my.seat >= 0 && !is_host) ? '' : 'none';
        el('ol-start').style.display = is_host ? '' : 'none';

        const me = v.my && v.my.seat >= 0 ? v.seats[v.my.seat] : null;
        el('ol-ready').textContent = me && me.ready ? '取消准备' : '准备';
        el('ol-start').disabled = !(v.can && v.can.start);
        el('ol-why').textContent = (v.can && !v.can.start) ? (v.why.start || '') : '';
    }

    function timeout_name(t) {
        return { compact: '紧凑', standard: '标准', relaxed: '宽松', unlimited: '不限时' }[t] || '标准';
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    /* ---------- 对局 ---------- */

    function nick_of(seat) {
        const s = S.room && S.room.seats && S.room.seats[seat];
        return (s && s.nick) || `座位 ${seat + 1}`;
    }

    function auto_at(v, seat, index) {
        return (v.autos || []).some(a => a.seat === seat && a.index === index);
    }

    /** 超时自动打出的那张牌带一个「自」角标，别让人以为是自己打的 */
    function tile_cell(p, cls, auto) {
        if (!auto) return tile_img(p, cls);
        return `<span class="pai-wrap">${tile_img(p, cls)}<i class="auto">自</i></span>`;
    }

    /** 牌桌与回放共用：四家围坐 + 中央牌墙。me 是视角座位 */
    function board_html(v, me, opt) {
        opt = opt || {};
        const rel = [me, (me + 1) % 4, (me + 2) % 4, (me + 3) % 4];
        const pos = { 0: 'me', 1: 'left', 2: 'top', 3: 'right' };

        const blocks = [0, 2, 1, 3].map(k => {
            const seat = rel[k];
            const h = v.hands[seat] || {};
            const cnt = Array.isArray(h.pai) ? h.pai.length : (h.count || 0);
            const he = (v.he && v.he[seat]) || [];
            const last = he.length ? he[he.length - 1] : null;
            const act = opt.live && v.turn === seat;

            return `<div class="pl ${pos[k]} ${act ? 'act' : ''}">
                <div class="nm">
                    <span>${esc(nick_of(seat))}</span>
                    <span class="ring" data-ring="${seat}"></span>
                    <span class="cnt">${cnt} 张</span>
                </div>
                <div class="fu">${(h.fulou || []).map(f =>
                    `<span class="fu-set">${(f.tiles || []).map(t => tile_img(t, 'fu-pai')).join('')}</span>`).join('')}</div>
                <div class="he">${he.map((t, i) =>
                    tile_cell(t, t === last ? 'last' : '', auto_at(v, seat, i))).join('')}</div>
            </div>`;
        }).join('');

        const joker = v.joker ? `赖子 ${tile_name(v.joker)}` : '';
        const center = `<div class="center">
            <div class="big">牌墙 ${v.paishu}</div>
            <div>${v.jushu != null ? (['东', '南', '西', '北'][v.jushu % 4] + '风局') : ''}</div>
            <div>${joker}</div>
        </div>`;
        return blocks + center;
    }

    function hand_html(v, seat) {
        const h = v.hands && v.hands[seat];
        if (!h || !Array.isArray(h.pai)) return '';
        const pai = h.pai.slice().sort((a, b) => sort_key(a) - sort_key(b));
        const drawn = pai.length % 3 === 2 ? pai[pai.length - 1] : null;
        const rest = drawn ? pai.slice(0, -1) : pai;
        const joker = v.joker;
        return rest.map(p => tile_img(p, (p === S.selected ? 'sel' : '') + (p === joker ? ' joker' : ''))).join('')
            + (drawn ? tile_img(drawn, 'drawn' + (drawn === S.selected ? ' sel' : '') + (drawn === joker ? ' joker' : '')) : '');
    }

    function render_table() {
        const v = S.view;
        const board = el('ol-board');
        if (!v || S.seat == null) {
            if (S.spectator) board.innerHTML = '<div class="center"><div class="big">观战中</div><div>手牌不可见</div></div>';
            return;
        }

        board.innerHTML = board_html(v, S.seat, { live: true });
        fit_board();

        el('ol-round').textContent = S.room ? `第 ${S.room.round_no + 1} / ${S.room.rounds} 局` : '';
        el('ol-turn').textContent = v.turn != null
            ? (v.turn === S.seat ? '轮到你' : `轮到 ${nick_of(v.turn)}`) : '';

        render_rings();
        render_hand();
    }

    /**
     * 牌桌平时有 62vh 上限（不然空牌河会把四个区域拉成空盒子），
     * 但四组副露 + 长牌河挤在窄格里会顶到 399px，溢出后牌河直接压到手牌上。
     * 装不下就放开上限，宁可让整页滚一点，也不能遮住手牌。
     */
    function fit_board() {
        const b = el('ol-board');
        if (!b) return;
        /* 先摘掉 grow 再量，否则 max-height:none 量不出上限；宁可多一次重排也别抖 */
        b.classList.remove('grow');
        const cap = parseFloat(getComputedStyle(b).maxHeight);
        /* 横屏 max-height 是 none，parseFloat 得 NaN，那边另有压缩规则，不用管 */
        if (isFinite(cap) && b.scrollHeight > cap + 1) b.classList.add('grow');
    }

    function render_hand() {
        const h = el('ol-hand');
        h.innerHTML = (S.view && S.seat != null) ? hand_html(S.view, S.seat) : '';
        /* 手机上按屏宽均分：<=7 张一行，多了就两行对半，别出现「9 张 + 5 张」那种歪行 */
        const n = h.children.length;
        const cols = n <= 7 ? Math.max(n, 1) : Math.ceil(n / 2);
        h.style.setProperty('--cols', cols);
    }

    /* ---------- 进度环（别人在思考） ---------- */

    function live_of(seat, now) {
        let best = null;
        for (const [id, a] of S.live) {
            if (a.seat !== seat) continue;
            /* 过期条目顺手清掉，避免断线时环一直亮着 */
            if (a.timeout && now - a.at > a.timeout + 1500) { S.live.delete(id); continue; }
            if (!best || a.at > best.at) best = a;
        }
        return best;
    }

    function render_rings() {
        const now = Date.now();
        for (const span of document.querySelectorAll('[data-ring]')) {
            const seat = Number(span.dataset.ring);
            const live = live_of(seat, now);
            /* 自己的倒计时在操作区显示精确秒数，这里不画环 */
            const show = !!live && seat !== S.seat;
            span.classList.toggle('on', show);
            if (!show) continue;

            span.classList.toggle('wait', !live.timeout);
            if (live.timeout) {
                const pct = Math.max(0, 100 * (1 - (now - live.at) / live.timeout));
                span.style.setProperty('--p', pct.toFixed(1));
                span.classList.toggle('low', pct < 25);
            } else {
                span.style.setProperty('--p', 100);
                span.classList.remove('low');
            }
        }
    }

    function clear_hint() {
        const box = el('ol-autohint');
        if (box) box.textContent = '';
    }

    /* ---------- 决策 ---------- */

    function answer(value) {
        const a = S.ask;
        S.ask = null;
        S.selected = null;
        clearInterval(S.timer);
        clear_hint();
        el('ol-acts').innerHTML = '';
        el('ol-hand').innerHTML = '';
        render_table();
        if (a) sock.emit('answer', { askId: a.askId, value }, r => {
            if (r && !r.ok) toast(r.code === 'INVALID_ANSWER' ? '这张打不出去，再选一次' : '这一步没生效');
        });
    }

    function render_actions() {
        const a = S.ask;
        const box = el('ol-acts');
        box.innerHTML = '';
        if (!a) return;

        const mk = (label, fn, extra = '') => {
            const b = document.createElement('button');
            b.innerHTML = label;
            b.className = extra;
            b.addEventListener('click', fn);
            box.appendChild(b);
            return b;
        };

        if (a.kind === 'dapai') {
            const play = mk('打出', () => { if (S.selected) answer(S.selected); }, 'go');
            play.disabled = true;
            play.id = 'ol-play';

            mk('收回', () => { S.selected = null; render_hand(); play.disabled = true; });

        } else if (a.kind === 'chi') {
            (a.options || []).forEach(o => {
                mk(o.map(p => tile_img(p)).join(''), () => answer(o));
            });
            mk('过', () => answer(null));

        } else if (a.kind === 'self_gang') {
            (a.options || []).forEach(o => {
                mk(`${o.type === 'kakan' ? '加杠' : '暗杠'} ${tile_img(o.tile)}`, () => answer(o));
            });
            mk('不杠', () => answer(null));

        } else if (a.kind === 'pon' || a.kind === 'gang' || a.kind === 'hu_rong' || a.kind === 'hu_zimo') {
            const label = { pon: '碰', gang: '杠', hu_rong: '和', hu_zimo: '自摸' }[a.kind];
            mk(a.tile ? `${label} ${tile_img(a.tile)}` : label, () => answer(true));
            mk(a.kind === 'hu_zimo' || a.kind === 'hu_rong' ? '不要' : '过', () => answer(false));
        }

        /* 倒计时：以「收到时刻 + timeout」为准，不用服务端的 deadline（时钟可能差几分钟） */
        const t = document.createElement('span');
        t.className = 'timer';
        box.appendChild(t);

        clearInterval(S.timer);
        if (!a.timeout) {
            t.textContent = '不限时';
            el('ol-autohint').textContent = '不限时 · 别人可以发起跳过';
            return;
        }

        const t0 = Date.now();
        const tick = () => {
            const left = Math.max(0, a.timeout - (Date.now() - t0));
            t.textContent = Math.ceil(left / 1000) + ' 秒';
            t.classList.toggle('low', left <= 5000);
            show_hint(a, left);
            if (left <= 0) clearInterval(S.timer);
        };
        tick();
        S.timer = setInterval(tick, 200);
    }

    /* 剩 3 秒必须预告：牌不能无声无息被替打 */
    function show_hint(a, left) {
        const box = el('ol-autohint');
        if (!box) return;
        if (left <= 3000) {
            box.textContent = a.kind === 'dapai' ? '3 秒后自动打出' : '3 秒后自动「过」';
        } else if (a.first_turn && left > a.timeout - (a.bonus || 0)) {
            box.textContent = `首巡加时 +${Math.round((a.bonus || 0) / 1000)} 秒`;
        } else {
            box.textContent = '';
        }
    }

    /* ---------- 结算 ---------- */

    function render_settle() {
        const r = S.result;
        if (!r) return;
        show('result');

        const delta = r.result.delta;
        const order = delta.map((d, i) => ({ d, i })).sort((a, b) => b.d - a.d);

        el('ol-result-title').textContent = r.done
            ? `四局打完 · 总分`
            : `第 ${r.round_no} 局结算`;

        /* 谁怎么和的：结算页只有排名太干，补一句结果 */
        const res = r.result || {};
        const nm_of = i => {
            const s = S.room && S.room.seats && S.room.seats[i];
            return (s && s.nick) || `座位 ${i + 1}`;
        };
        const sub = el('ol-result-sub');
        if (res.type === 'hule' && res.winner != null) {
            const w = res.winner;
            const d = (res.delta && res.delta[w]) || 0;
            sub.textContent = `${nm_of(w)} ${res.zimo ? '自摸' : '和牌'} · ${d > 0 ? '+' : ''}${d}`;
            sub.className = 'settle-sub win';
        } else {
            sub.textContent = '流局 · 无人和牌';
            sub.className = 'settle-sub';
        }

        el('ol-rank').innerHTML = order.map((o, k) => {
            const tot = r.totals[o.i];
            const s = S.room && S.room.seats && S.room.seats[o.i];
            const nm = (s && s.nick) || `座位 ${o.i + 1}`;
            return `<div class="rank">
                <span>${k + 1}. ${esc(nm)}</span>
                <span class="${o.d > 0 ? 'plus' : (o.d < 0 ? 'minus' : '')}">${o.d > 0 ? '+' : ''}${o.d}</span>
                <span>总分 ${tot > 0 ? '+' : ''}${tot}</span>
            </div>`;
        }).join('');

        const is_host = S.room && S.room.my && S.room.my.is_host;
        el('ol-next').style.display = is_host ? '' : 'none';
        el('ol-next').disabled = !!r.done;
        el('ol-back').style.display = is_host ? '' : 'none';
        el('ol-back').textContent = r.done ? '开新的一桌' : '回房间';
    }

    /* ---------- 战绩 ---------- */

    function fmt_time(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const p = n => String(n).padStart(2, '0');
        return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    async function open_history() {
        const r = await send('history', {});
        if (!r.ok) return toast(r.message || '取不到战绩');
        S.hist = r;
        show('history');
        render_history();
    }

    function render_history() {
        const h = S.hist || { stats: [], records: [] };

        el('ol-hist-stats').innerHTML = h.stats.length
            ? `<div class="rank head"><span>玩家</span><span>局数</span><span>胜</span><span>总分</span></div>`
              + h.stats.map(s => `<div class="rank${s.uid === S.uid ? ' me' : ''}">
                    <span>${esc(s.nick || '—')}</span>
                    <span>${s.games}</span>
                    <span>${s.wins}</span>
                    <span class="${s.total > 0 ? 'plus' : (s.total < 0 ? 'minus' : '')}">${s.total > 0 ? '+' : ''}${s.total}</span>
                </div>`).join('')
            : '<div class="hint">还没有打完的对局</div>';

        el('ol-hist-list').innerHTML = h.records.length
            ? `<div class="rank head"><span>我的牌谱</span><span>本局</span></div>`
              + h.records.map(r => `<div class="rank rec" data-id="${r.id}">
                    <span>${r.completed ? '已完成' : '中断'} · ${fmt_time(r.ended_at)}</span>
                    <span class="${r.delta > 0 ? 'plus' : (r.delta < 0 ? 'minus' : '')}">${r.delta > 0 ? '+' : ''}${r.delta}</span>
                </div>`).join('')
            : '<div class="hint">还没有可回放的牌谱</div>';
    }

    /* ---------- 回放 ---------- */

    async function open_record(id) {
        toast('正在还原牌谱…');
        const r = await send('record', { id });
        if (!r.ok) return toast(r.message || '牌谱打不开');

        S.selected = null;
        S.rp = { data: r, i: 0, playing: false, timer: null };
        show('replay');
        render_replay();
    }

    function render_replay() {
        const rp = S.rp;
        if (!rp) return;
        const r = rp.data;
        const f = r.frames[rp.i];
        if (!f) return;

        el('ol-rp-title').textContent = `${r.rule_name} · ${fmt_time(r.ended_at)}`;
        el('ol-rp-step').textContent = `第 ${rp.i + 1} / ${r.frames.length} 步`;

        const s = r.summary || {};
        el('ol-rp-info').textContent = s.type === 'hule' ? `和牌：${nick_of(s.winner)}` : '流局';

        el('ol-rp-board').innerHTML = board_html(f, r.seat, { live: false });
        el('ol-rp-hand').innerHTML = hand_html(f, r.seat);

        el('ol-rp-prev').disabled = rp.i === 0;
        el('ol-rp-next').disabled = rp.i >= r.frames.length - 1;
        el('ol-rp-play').textContent = rp.playing ? '暂停' : '播放';
    }

    function rp_step(d) {
        const rp = S.rp;
        if (!rp) return;
        rp.i = Math.max(0, Math.min(rp.data.frames.length - 1, rp.i + d));
        render_replay();
    }

    function rp_toggle() {
        const rp = S.rp;
        if (!rp) return;
        rp.playing = !rp.playing;
        clearInterval(rp.timer);
        if (rp.playing) {
            rp.timer = setInterval(() => {
                if (!S.rp) return;
                if (S.rp.i >= S.rp.data.frames.length - 1) {
                    S.rp.playing = false;
                    clearInterval(rp.timer);
                    render_replay();
                    return;
                }
                S.rp.i++;
                render_replay();
            }, 350);
        }
        render_replay();
    }

    function rp_close() {
        if (S.rp && S.rp.timer) clearInterval(S.rp.timer);
        S.rp = null;
        render();
    }

    /* ---------- 事件绑定 ---------- */

    function init() {
        /* ?uid=xxx 指定身份，一台电脑开多个标签试四个人时用；
           同一浏览器多标签共用 localStorage，不指定会被当成同一人互相踢 */
        const forced = new URLSearchParams(location.search).get('uid');
        if (forced) { S.uid = forced; S.forced_uid = true; }

        /* 别覆盖用户已经敲进去的名字（清缓存后首屏抢输入时会撞上） */
        if (!el('ol-nick').value) el('ol-nick').value = S.nick;
        /* 边敲边存：刷新、切横竖屏、被系统回收后再回来，名字还在 */
        el('ol-nick').addEventListener('input', e => {
            S.nick = e.target.value.trim();
            localStorage.setItem(LS_NICK, S.nick);
        });

        el('ol-create').addEventListener('click', create);
        el('ol-join').addEventListener('click', join_by_code);
        el('ol-claim').addEventListener('click', claim);

        el('ol-join-code').addEventListener('input', e => {
            e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
            if (e.target.value.length === 4) join_by_code();
        });

        el('ol-copy').addEventListener('click', async () => {
            const v = el('ol-link').value;
            try {
                await navigator.clipboard.writeText(v);
                el('ol-copy').textContent = '已复制';
                setTimeout(() => { el('ol-copy').textContent = '复制'; }, 2000);
            } catch (e) {
                el('ol-link').select();
                toast('请手动复制链接');
            }
        });

        el('ol-showcode').addEventListener('click', () => {
            S.shown_code = !S.shown_code;
            render_room();
            if (S.shown_code) {
                clearTimeout(show_timer);
                show_timer = setTimeout(() => { S.shown_code = false; render_room(); }, 30000);
            }
        });

        el('ol-ready').addEventListener('click', () => {
            const me = S.room && S.room.my && S.room.my.seat >= 0 ? S.room.seats[S.room.my.seat] : null;
            ready(!(me && me.ready));
        });
        el('ol-start').addEventListener('click', start);
        el('ol-next').addEventListener('click', next_round);
        el('ol-back').addEventListener('click', back_to_room);

        /* 战绩与回放 */
        el('ol-history-btn').addEventListener('click', open_history);
        el('ol-history-btn2').addEventListener('click', open_history);
        el('ol-hist-back').addEventListener('click', () => render());
        el('ol-hist-list').addEventListener('click', e => {
            const row = e.target.closest('.rec');
            if (row) open_record(Number(row.dataset.id));
        });
        el('ol-rp-prev').addEventListener('click', () => rp_step(-1));
        el('ol-rp-next').addEventListener('click', () => rp_step(1));
        el('ol-rp-play').addEventListener('click', rp_toggle);
        el('ol-rp-close').addEventListener('click', rp_close);

        /* 进度环要自己走，不能只靠 view 刷新（别人思考时状态是不变的） */
        setInterval(() => {
            if (S.room && S.room.status === 'playing') render_rings();
        }, 200);

        /* 手牌点击：选中 → 再点同张打出 */
        el('ol-hand').addEventListener('click', e => {
            const img = e.target.closest('img.pai');
            if (!img || !S.ask || S.ask.kind !== 'dapai') return;

            const p = img.dataset.tile;
            if (S.selected === p) { answer(p); return; }

            S.selected = p;
            render_hand();
            const play = el('ol-play');
            if (play) play.disabled = false;
        });

        connect();

        /* 直接打开带房号的链接 */
        const m = location.hash.match(/#\/r\/(\d{4})/);
        if (m) { S.code = m[1]; join({ room: m[1] }); }
    }

    let show_timer = null;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
