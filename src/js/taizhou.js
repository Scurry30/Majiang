/*!
 *  路桥麻将 —— 对局页控制器
 *
 *  引擎在 majiang-taizhou 包里；这里只做「把状态画出来 + 把点击变成决策」。
 *  人类固定坐 0 号位，其余三家由引擎的 AI 策略驱动。
 *  牌谱走 record_game 记录、replay_game 回放，localStorage 用 Taizhou.*。
 */
"use strict";

const Taizhou = require('majiang-taizhou');

const rule = Taizhou.rule();
const ai   = Taizhou.create_policy();
const NAME = ['东', '南', '西', '北'];

let game = null;
let seed = (Date.now() ^ 0x5a5a) >>> 0;
let pending = null;
let lastRecord = null;
let result = null;
let replayStates = null;
let replayStep = 0;

let tipsOn = localStorage.getItem('Taizhou.tips') !== '0';
let speed = +localStorage.getItem('Taizhou.speed') || 450;

function qs(sel) { return document.querySelector(sel) }
function $$(sel) { return [...document.querySelectorAll(sel)] }

function tile_img(p, cls = '') {
    return `<img class="pai ${cls}" src="img/${p}.gif" alt="${p}" data-tile="${p}">`;
}
function backs(n) {
    let s = '';
    for (let i = 0; i < n; i++) s += '<span class="pai back"></span>';
    return s;
}
function seat_sel(l) {
    return ['#tz-seat-bottom', '#tz-seat-right', '#tz-seat-top', '#tz-seat-left'][l];
}

/* ---------- 玩家决策：把点击变成 Promise ---------- */

function ask(kind, ctx, extra = {}) {
    return new Promise(resolve => {
        pending = Object.assign({ kind, ctx, resolve }, extra);
        render();
    });
}

const human = {
    dapai:     (h, c)      => ask('dapai', c, { list: h.dapai_list.slice() }),
    hu_zimo:   (h, c)      => ask('hu_zimo', c),
    hu_rong:   (h, t, c)   => ask('hu_rong', c, { tile: t }),
    pon:       (h, t, c)   => ask('pon', c, { tile: t }),
    gang:      (h, t, c)   => ask('gang', c, { tile: t }),
    chi:       (h, o, t, c) => ask('chi', c, { options: o, tile: t }),
    self_gang: (h, c) => {
        const opts = h.kakan_options().map(t => ({ type: 'kakan', tile: t }))
            .concat(h.angang_options().map(t => ({ type: 'angang', tile: t })));
        if (! opts.length) return null;
        return ask('self_gang', c, { options: opts });
    },
};

/* ctx.player 决定走人类还是 AI；顺手把 game 存下来供渲染 */
function route(name, h, c, ...rest) {
    game = c && c.game ? c.game : game;
    const fn = c && c.player === 0 ? human[name] : ai[name];
    return fn ? fn(h, c, ...rest) : null;
}

const policy = {
    dapai:     (h, c)         => route('dapai', h, c),
    hu_zimo:   (h, c)         => route('hu_zimo', h, c),
    hu_rong:   (h, t, c)      => route('hu_rong', h, t, c),
    pon:       (h, t, c)      => route('pon', h, t, c),
    gang:      (h, t, c)      => route('gang', h, t, c),
    chi:       (h, o, t, c)   => route('chi', h, o, t, c),
    self_gang: (h, c)         => route('self_gang', h, c),
};

/* ---------- 渲染 ---------- */

function currentView() {
    if (replayStates) return replayStates[replayStep];
    return game ? Taizhou.state_of(game) : null;
}

function joker_cls(p) {
    if (! p) return '';
    if (p === (currentView() && currentView().joker)) return 'tz-joker';
    if (p === 'z5') return 'tz-baiban';
    return '';
}

function render_seats(v) {
    for (let l = 0; l < 4; l++) {
        const el = qs(seat_sel(l));
        if (! el) continue;
        const h = v.hands[l];
        const tiles = l === 0 ? h.pai.map(p => tile_img(p, joker_cls(p))).join('')
                              : backs(h.pai.length);
        const fulou = h.fulou.map(m =>
            `<span class="tz-fulou">${(m.tiles || []).map(t => tile_img(t, joker_cls(t))).join('')}</span>`).join('');
        el.innerHTML = `<div class="tz-seat-name">${NAME[v.menfeng[l]]}${l === 0 ? '（你）' : ''}</div>`
            + `<div class="tz-tiles">${tiles}${fulou}</div>`;
    }
}

function render_he(v) {
    const el = qs('#tz-he');
    if (! el) return;
    el.innerHTML = v.he.map((h, l) =>
        `<div class="tz-he-row"><span>${NAME[v.menfeng[l]]}：</span>${h.map(p => tile_img(p)).join('')}</div>`).join('');
}

function render_center(v) {
    const el = qs('#tz-center');
    if (! el) return;
    el.innerHTML = `
        <div class="big">路桥麻将</div>
        <div>赖子 ${v.joker ? tile_img(v.joker, 'tz-joker') : '—'} ${v.joker || ''}</div>
        <div>指示牌 ${v.indicator ? tile_img(v.indicator) : '—'} ${v.indicator || ''}</div>
        <div>牌墙余 ${v.paishu} 张 / ${v.dun} 对</div>`;
}

function render_tips(v) {
    const el = qs('#tz-tips');
    if (! el) return;
    if (! tipsOn || ! game || replayStates) { el.innerHTML = ''; return; }
    const h = game.hands && game.hands[0];
    if (! h) return;
    const a = Taizhou.analyze(h, { joker: v.joker, game });
    const waits = a.waits.length ? a.waits.map(p => tile_img(p, 'tz-wait')).join('') : '—';
    const zf = rule['中发白出牌顺序提示']
        ? `<div class="tips-sub">路桥规矩：先红中、次发财、再白板</div>
           <div class="tile-list">${a.zhongfa.map(p => tile_img(p)).join('') || '手中暂无'}</div>`
        : '';
    el.innerHTML = `
        <div class="tips-head">牌效提示</div>
        <div class="tips-big">${a.shanten <= 0 ? '听牌' : a.shanten + ' 向听'}</div>
        <div>有效牌 ${a.useful} 张 / ${a.ukeire.size} 种</div>
        <div class="tips-sub">可听：${waits}</div>
        ${zf}`;
}

function render_actions() {
    const el = qs('#tz-actions');
    if (! el) return;
    if (replayStates) {
        el.innerHTML = `<button data-act="replay-prev">上一手</button>
            <button data-act="replay-next">下一手</button>
            <span>回放 ${replayStep + 1}/${replayStates.length}</span>
            <button data-act="replay-exit">退出回放</button>`;
        return;
    }
    if (! pending) { el.innerHTML = ''; return; }
    const btn = (act, label, extra = '') =>
        `<button data-act="${act}" ${extra}>${label}</button>`;
    let html = '';
    switch (pending.kind) {
        case 'dapai':   html = '<span>轮到你出牌：点手牌打出</span>'; break;
        case 'hu_zimo': html = '<span>可以自摸</span>' + btn('yes', '自摸和') + btn('no', '跳过'); break;
        case 'hu_rong': html = `<span>可以荣和 ${tile_img(pending.tile)}</span>` + btn('yes', '荣和') + btn('no', '跳过'); break;
        case 'pon':     html = `<span>可以碰 ${tile_img(pending.tile)}</span>` + btn('yes', '碰') + btn('no', '过'); break;
        case 'gang':    html = `<span>可以杠 ${tile_img(pending.tile)}</span>` + btn('yes', '杠') + btn('no', '过'); break;
        case 'chi':
            html = '<span>可以吃：</span>' + pending.options.map((o, i) =>
                btn('chi', `${tile_img(o[0])}${tile_img(o[1])}`, `data-i="${i}"`)).join('')
                + btn('no', '过');
            break;
        case 'self_gang':
            html = '<span>可以自杠：</span>' + pending.options.map((o, i) =>
                btn('selfgang', `${o.type === 'kakan' ? '加杠' : '暗杠'} ${tile_img(o.tile)}`,
                    `data-i="${i}"`)).join('') + btn('no', '过');
            break;
    }
    el.innerHTML = html;
}

function render_status(v) {
    const el = qs('#tz-status');
    if (! el) return;
    const last = game && game.log[game.log.length - 1];
    const who = last && last.player !== null && last.player !== undefined
        ? NAME[v.menfeng[last.player]] + '家' : '';
    el.innerHTML = `seed=${seed}　${last ? `${who} ${last.action} ${last.detail}` : '准备开局'}`
        + (pending ? '　·　等待你的决定' : '');
}

function render_result() {
    const el = qs('#tz-result');
    if (! el) return;
    if (! result || replayStates) { el.classList.add('hide'); el.innerHTML = ''; return; }
    const r = result;
    const s = r.score;
    const head = r.type === 'hule'
        ? `${NAME[r.menfeng[r.winner]]}家${r.zimo ? '自摸' : '荣和'}　${s.hutou} 胡 × 2^${s.fan} = ${s.defen} 点${s.capped ? '（辣子）' : ''}`
        : '流局　按基础胡数结算';
    const rows = r.players.map((p, i) => {
        const d = r.delta[i];
        const cls = d > 0 ? 'tz-income' : (d < 0 ? 'tz-outgo' : '');
        const sign = d > 0 ? '+' : '';
        const mf = (i - r.zhuang + 4) % 4;
        return `<tr><td>${NAME[mf]}${i === 0 ? '（你）' : ''}</td>
            <td>${p.defen}${p.capped ? ' 辣子' : ''}</td>
            <td class="${cls}">${sign}${d}</td></tr>`;
    }).join('');
    const fan = s && s.fan_list && s.fan_list.length
        ? s.fan_list.map(f => `${f.name}+${f.fan}`).join('　') : '无番';
    el.innerHTML = `<div class="card"><h2>${head}</h2>
        <div class="tz-fan">${fan}</div>
        <table><tr><th>座位</th><th>牌点</th><th>净额</th></tr>${rows}</table>
        <button data-act="again">再来一局</button>
        <button data-act="replay">回放这局</button></div>`;
    el.classList.remove('hide');
}

function render() {
    const v = currentView();
    if (! v) return;
    render_seats(v);
    render_he(v);
    render_center(v);
    render_tips(v);
    render_actions();
    render_status(v);
    render_result();
    const ver = qs('#tz-ver');
    if (ver) ver.textContent = `seed=${seed}`;
    const slider = qs('#tz-replay-step');
    if (slider) slider.value = replayStep;
}

/* ---------- 开局 / 回放 ---------- */

function new_game() {
    seed = (seed + 0x9E3779B9) >>> 0;
    game = null; pending = null; result = null;
    replayStates = null; replayStep = 0;
    qs('#tz-result').classList.add('hide');
    Taizhou.record_game(rule, policy, { seed, dealer: 0 }).then(({ record, result: r, game: g }) => {
        game = g; lastRecord = record; result = r;
        pending = null;
        render();
    }).catch(e => { console.error(e); const st = qs('#tz-status'); if (st) st.textContent = '错误：' + e.message; });
}

function start_replay() {
    if (! lastRecord) return;
    replayStates = null;
    Taizhou.replay_game(lastRecord).then(({ states }) => {
        replayStates = states;
        replayStep = 0;
        pending = null;
        render();
    }).catch(e => { const st = qs('#tz-status'); if (st) st.textContent = '回放失败：' + e.message; });
}

/* ---------- 交互 ---------- */

function answer(value) {
    if (! pending) return;
    const p = pending;
    pending = null;
    p.resolve(value);
    render();
}

function handle_action(act, el) {
    if (act === 'again') return new_game();
    if (act === 'replay') return start_replay();
    if (act === 'replay-prev') { replayStep = Math.max(0, replayStep - 1); return render(); }
    if (act === 'replay-next') { replayStep = Math.min(replayStates.length - 1, replayStep + 1); return render(); }
    if (act === 'replay-exit') { replayStates = null; replayStep = 0; return render(); }
    if (! pending) return;
    if (act === 'yes') return answer(true);
    if (act === 'no')  return answer(pending.kind === 'self_gang' ? null : (pending.kind === 'chi' ? null : false));
    if (act === 'chi') return answer(pending.options[+el.getAttribute('data-i')]);
    if (act === 'selfgang') return answer(pending.options[+el.getAttribute('data-i')]);
}

document.addEventListener('DOMContentLoaded', () => {
    const speedSel = qs('#tz-speed');
    if (speedSel) {
        speedSel.value = String(speed);
        speedSel.addEventListener('change', () => {
            speed = +speedSel.value;
            localStorage.setItem('Taizhou.speed', String(speed));
        });
    }
    const tipsBox = qs('#tz-tips-on');
    if (tipsBox) {
        tipsBox.checked = tipsOn;
        tipsBox.addEventListener('change', () => {
            tipsOn = tipsBox.checked;
            localStorage.setItem('Taizhou.tips', tipsOn ? '1' : '0');
            render();
        });
    }

    qs('#tz-new').addEventListener('click', new_game);

    qs('#tz-board').addEventListener('click', ev => {
        const img = ev.target.closest ? ev.target.closest('[data-tile]') : null;
        if (! img || ! pending || pending.kind !== 'dapai') return;
        const t = img.getAttribute('data-tile');
        if (pending.list.includes(t)) answer(t);
    });

    qs('#tz-actions').addEventListener('click', ev => {
        const b = ev.target.closest ? ev.target.closest('[data-act]') : null;
        if (b) handle_action(b.getAttribute('data-act'), b);
    });

    qs('#tz-result').addEventListener('click', ev => {
        const b = ev.target.closest ? ev.target.closest('[data-act]') : null;
        if (b) handle_action(b.getAttribute('data-act'), b);
    });

    new_game();
});
