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

        sock.on('room', v => { S.room = v; render(); });
        sock.on('view', v => { S.view = v; if (S.room && S.room.status === 'playing') render_table(); });
        sock.on('ask', v => { S.ask = v; render_actions(); });
        sock.on('settle', v => { S.result = v; render_settle(); });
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
        const code = el('ol-code').value.replace(/\D/g, '').slice(0, 4);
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

    function render_table() {
        const v = S.view;
        const board = el('ol-board');
        if (!v || S.seat == null) {
            if (S.spectator) board.innerHTML = '<div class="center"><div class="big">观战中</div><div>手牌不可见</div></div>';
            return;
        }

        const me = S.seat;
        const rel = [null, null, null, null];
        rel[0] = me;
        rel[2] = (me + 2) % 4;

        /* 出牌逆时针：下家在左，上家在右 */
        rel[1] = (me + 1) % 4;
        rel[3] = (me + 3) % 4;

        const pos = { 0: 'me', 1: 'left', 2: 'top', 3: 'right' };

        const blocks = [0, 2, 1, 3].map(rel_seat => {
            const seat = rel[rel_seat];
            const p = pos[rel_seat];
            const h = v.hands[seat] || {};
            const name = `座位 ${seat + 1}`;
            const cnt = Array.isArray(h.pai) ? h.pai.length : (h.count || 0);
            const is_turn = v.turn === seat;

            const he = (v.he && v.he[seat]) || [];
            const last = he.length ? he[he.length - 1] : null;

            return `<div class="pl ${p} ${is_turn ? 'act' : ''}">
                <div class="nm">
                    <span>${name}</span>
                    <span class="cnt">${cnt} 张</span>
                </div>
                <div class="fu">${(h.fulou || []).map(f =>
                    (f.tiles || []).map(p2 => tile_img(p2, 'fu-pai')).join('')).join('')}</div>
                <div class="he">${he.map(p2 => tile_img(p2, p2 === last ? 'last' : '')).join('')}</div>
            </div>`;
        }).join('');

        const joker = v.joker ? `赖子 ${tile_name(v.joker)}` : '';
        const center = `<div class="center">
            <div class="big">牌墙 ${v.paishu}</div>
            <div>${v.jushu != null ? (['东', '南', '西', '北'][v.jushu % 4] + '风局') : ''}</div>
            <div>${joker}</div>
        </div>`;

        board.innerHTML = blocks + center;

        el('ol-round').textContent = S.room ? `第 ${S.room.round_no + 1} / ${S.room.rounds} 局` : '';
        el('ol-wall').textContent = `牌墙 ${v.paishu} 张`;
        el('ol-turn').textContent = v.turn != null
            ? (v.turn === me ? '轮到你' : `轮到 座位 ${v.turn + 1}`) : '';

        render_hand();
    }

    function render_hand() {
        const v = S.view;
        const box = el('ol-hand');
        if (!v || S.seat == null) { box.innerHTML = ''; return; }

        const h = v.hands[S.seat];
        if (!h || !Array.isArray(h.pai)) { box.innerHTML = ''; return; }

        const pai = h.pai.slice().sort((a, b) => sort_key(a) - sort_key(b));
        const drawn = pai.length % 3 === 2 ? pai[pai.length - 1] : null;
        const rest = drawn ? pai.slice(0, -1) : pai;

        const joker = v.joker;
        const html = rest.map(p => tile_img(p, (p === S.selected ? 'sel' : '') + (p === joker ? ' joker' : ''))).join('')
            + (drawn ? tile_img(drawn, 'drawn' + (drawn === S.selected ? ' sel' : '') + (drawn === joker ? ' joker' : '')) : '');

        box.innerHTML = html;
    }

    /* ---------- 决策 ---------- */

    function answer(value) {
        const a = S.ask;
        S.ask = null;
        S.selected = null;
        clearInterval(S.timer);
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
            return;
        }
        const t0 = Date.now();
        const tick = () => {
            const left = Math.max(0, a.timeout - (Date.now() - t0));
            t.textContent = Math.ceil(left / 1000) + ' 秒';
            if (left <= 0) clearInterval(S.timer);
        };
        tick();
        S.timer = setInterval(tick, 200);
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

        el('ol-rank').innerHTML = order.map((o, k) => {
            const tot = r.totals[o.i];
            return `<div class="rank">
                <span>${k + 1}. 座位 ${o.i + 1}</span>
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

    /* ---------- 事件绑定 ---------- */

    function init() {
        /* ?uid=xxx 指定身份，一台电脑开多个标签试四个人时用；
           同一浏览器多标签共用 localStorage，不指定会被当成同一人互相踢 */
        const forced = new URLSearchParams(location.search).get('uid');
        if (forced) { S.uid = forced; S.forced_uid = true; }

        el('ol-nick').value = S.nick;

        el('ol-create').addEventListener('click', create);
        el('ol-join').addEventListener('click', join_by_code);
        el('ol-claim').addEventListener('click', claim);

        el('ol-code').addEventListener('input', e => {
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
