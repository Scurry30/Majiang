/*!
 *  路桥麻将 —— 对局页控制器
 *
 *  引擎在 majiang-taizhou 包里；这里只做「把状态画出来 + 把点击变成决策」。
 *  人类固定坐 0 号位，其余三家由引擎的 AI 策略驱动。
 *  牌谱走 record_game 记录、replay_game 回放，localStorage 用 Taizhou.*。
 *
 *  界面布局与温岭麻将（wenling.pug / wenling.js）保持一致：
 *  绿色牌桌 + 四家围坐，弃牌落在各自座位内侧，中央显示赖子与牌墙。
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

function tile_img(p, cls = '') {
    return `<img class="pai ${cls}" src="img/${p}.gif" alt="${p}" data-tile="${p}">`;
}
function backs(n) {
    return '<span class="pai back"></span>'.repeat(n);
}
function btn(label, act, extra = '') {
    return `<button data-act="${act}" ${extra}>${label}</button>`;
}
function tile_name(p) {
    if (! p) return '';
    const suit = { m: '万', p: '筒', s: '条' }[p[0]];
    if (suit) return p[1] + suit;
    return { z1: '东', z2: '南', z3: '西', z4: '北', z5: '白', z6: '发', z7: '中' }[p] || p;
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

function joker_cls(p, joker) {
    if (! p) return '';
    if (p === joker) return 'tz-joker';
    if (p === 'z5') return 'tz-baiban';
    return '';
}

/* 中央那行提示：现在轮到谁 / 刚打了什么 */
function turn_text(v) {
    if (replayStates) return `回放 ${replayStep + 1}/${replayStates.length}`;
    if (pending && pending.kind === 'dapai') return '轮到你出牌';
    const last = game && game.log[game.log.length - 1];
    if (! last) return '';
    const who = last.action === '开局' || last.player === null || last.player === undefined
        ? '' : (last.player === 0 ? '你' : NAME[v.menfeng[last.player]] + '家');
    if (last.action === '打') return `${who} 打出 ${tile_name(last.detail)}`;
    if (last.action === '和牌') return '本局结束';
    if (last.action === '流局') return '流局';
    return who ? `${who} ${last.action}` : last.action;
}

function seat_html(l, v) {
    const h = v.hands[l];
    const name = NAME[v.menfeng[l]] + (l === v.zhuang ? '（庄）' : '') + (l === 0 ? '（你）' : '');
    const last = ! replayStates && game ? game.log[game.log.length - 1] : null;
    const acting = last && last.action === '打' && last.player === l;

    /* 手牌按牌种排序，摸打后位置稳定；轮到自己出牌时最后一张为摸牌 */
    const tiles = h.pai.slice().sort((a, b) => Taizhou.Pai.sort_key(a) - Taizhou.Pai.sort_key(b));
    const my_turn = l === 0 && pending && pending.kind === 'dapai';
    const drawn = my_turn ? h.pai[h.pai.length - 1] : null;
    const drawn_i = drawn ? tiles.lastIndexOf(drawn) : -1;

    const hand = l === 0
        ? tiles.map((p, i) => {
              const cls = [joker_cls(p, v.joker)];
              if (pending && pending.kind === 'dapai') {
                  if (pending.list && pending.list.includes(p)) cls.push('selectable');
                  else cls.push('disabled');
              }
              if (i === drawn_i) cls.push('drawn');
              return tile_img(p, cls.filter(Boolean).join(' '));
          }).join('')
        : backs(h.pai.length);

    const melds = h.fulou.map(m =>
        (m.tiles || []).map(t => tile_img(t, joker_cls(t, v.joker))).join('')).join(' ');

    const he = v.he[l].map((p, i) =>
        tile_img(p, acting && i === v.he[l].length - 1 ? 'just' : '')).join('');

    return `<div class="label ${acting ? 'acting' : ''}">${acting ? '▶ ' : ''}${name}${l === 0 ? '' : ' · ' + h.pai.length + ' 张'}</div>
            <div class="hand">${hand}</div>
            <div class="melds">${melds}</div>
            <div class="he">${he}</div>`;
}

function render_board(v) {
    const el = qs('#tz-board');
    if (! el) return;
    el.innerHTML = `
        <div class="seat top">${seat_html(2, v)}</div>
        <div class="seat left">${seat_html(3, v)}</div>
        <div class="seat right">${seat_html(1, v)}</div>
        <div class="center">
            <div class="joker">${v.indicator ? tile_img(v.indicator) : ''}</div>
            <div class="cap">赖子 ${v.joker || '—'}</div>
            <div class="wall">${NAMES_JUSHU(v.jushu)}${v.changbang ? ' ' + v.changbang + ' 本场' : ''}</div>
            <div class="wall">牌墙 ${v.paishu} 张</div>
            <div class="turn">${turn_text(v)}</div>
        </div>
        <div class="seat bottom">${seat_html(0, v)}</div>`;
}

function NAMES_JUSHU(j) {
    return NAME[(j || 0) % 4] + '风局';
}

function render_tips(v) {
    const el = qs('#tz-tips');
    if (! el) return;
    if (! tipsOn || ! game || replayStates) { el.innerHTML = ''; return; }
    const h = game.hands && game.hands[0];
    if (! h) return;
    const a = Taizhou.analyze(h, { joker: v.joker, game });
    const waits = a.waits.length
        ? a.waits.map(p => `<span class="item">${tile_img(p, 'tz-wait')}</span>`).join('')
        : '—';
    const zf = rule['中发白出牌顺序提示']
        ? `<div class="tips-sub">路桥规矩：先红中、次发财、再白板</div>
           <div class="tile-list">${a.zhongfa.map(p => `<span class="item">${tile_img(p)}</span>`).join('') || '手中暂无'}</div>`
        : '';
    el.innerHTML = `
        <div class="tips-head">牌效提示</div>
        <div class="tips-big">${a.shanten <= 0 ? '听牌' : a.shanten + ' 向听'}</div>
        <div>有效牌 <b>${a.useful}</b> 张 / ${a.ukeire.size} 种</div>
        <div class="tips-sub">可听：</div>
        <div class="tile-list">${waits}</div>
        ${zf}`;
}

function render_actions() {
    const el = qs('#tz-actions');
    if (! el) return;
    if (replayStates) {
        el.innerHTML = `${btn('上一手', 'replay-prev')}
            <span class="hint">回放 ${replayStep + 1}/${replayStates.length}</span>
            ${btn('下一手', 'replay-next')}${btn('退出回放', 'replay-exit')}`;
        return;
    }
    if (! pending) { el.innerHTML = ''; return; }
    let html = '';
    switch (pending.kind) {
        case 'dapai':   html = '<span class="hint">点击你要打出的牌</span>'; break;
        case 'hu_zimo': html = '<span class="hint">可以自摸</span>' + btn('自摸和', 'yes') + btn('过', 'no'); break;
        case 'hu_rong': html = `<span class="hint">可以荣和</span>` + btn(`和牌 ${tile_img(pending.tile)}`, 'yes') + btn('过', 'no'); break;
        case 'pon':     html = btn(`碰 ${tile_img(pending.tile)}`, 'yes') + btn('过', 'no'); break;
        case 'gang':    html = btn(`杠 ${tile_img(pending.tile)}`, 'yes') + btn('过', 'no'); break;
        case 'chi':
            html = pending.options.map((o, i) =>
                btn(`吃 ${tile_img(o[0])}${tile_img(o[1])}${tile_img(pending.tile)}`, 'chi', `data-i="${i}"`)).join('')
                + btn('过', 'no');
            break;
        case 'self_gang':
            html = pending.options.map((o, i) =>
                btn(`${o.type === 'kakan' ? '加杠' : '暗杠'} ${tile_img(o.tile)}`, 'selfgang',
                    `data-i="${i}"`)).join('') + btn('过', 'no');
            break;
    }
    el.innerHTML = html;
}

function render_result() {
    const el = qs('#tz-result');
    if (! el) return;
    if (! result || replayStates) { el.classList.add('hide'); el.innerHTML = ''; return; }
    const r = result;
    const s = r.score;
    let body = '';

    if (r.type === 'hule') {
        const who = `${NAME[r.menfeng[r.winner]]}家${r.winner === 0 ? '（你）' : ''}`;
        const win = (! r.zimo && r.win_tile)
            ? ` <img class="pai mini" src="img/${r.win_tile}.gif" alt="${r.win_tile}">` : '';
        body += `<h2>${who} ${r.zimo ? '自摸' : '荣和'}${win}</h2>`;
        const fan = s.fan_list && s.fan_list.length
            ? s.fan_list.map(f => `${f.name}+${f.fan}`).join('　') : '无番';
        body += `<div class="tz-fan">${fan}</div>`;
        body += '<table>';
        body += `<tr><td>胡数</td><td class="num">${s.hutou}</td></tr>`;
        body += `<tr><td>番数</td><td class="num">${s.fan}</td></tr>`;
        body += `<tr><td>牌点 = ${s.hutou} × 2^${s.fan}</td><td class="num">${s.defen}${s.capped ? '（辣子）' : ''}</td></tr>`;
        body += '</table>';
    }
    else {
        body += '<h2>流局</h2><p>牌墙只剩 7 对，无人和牌。</p>';
    }

    body += '<table style="margin-top:12px">';
    const zi = r.zhuang ?? (game && game.zhuang) ?? 0;
    r.delta.forEach((d, i) => {
        const mf = (i - zi + 4) % 4;
        const d_cls = d > 0 ? 'tz-income' : (d < 0 ? 'tz-outgo' : '');
        const p = r.players[i] || {};
        body += `<tr><td>${NAME[mf]}家（${i === 0 ? '你' : '电脑' + i}）</td>
                     <td class="num">${p.defen !== undefined ? p.defen : ''}${p.capped ? ' 辣子' : ''}</td>
                     <td class="num ${d_cls}">${d > 0 ? '+' : ''}${d}</td></tr>`;
    });
    body += '</table>';

    if (r.bao && r.bao.bao)
        body += `<p class="tz-fan">${r.bao.reason}：${NAME[(r.bao.player - zi + 4) % 4]}家代付</p>`;

    body += btn('再来一局', 'again');
    body += btn('回放这局', 'replay');
    el.innerHTML = `<div class="card">${body}</div>`;
    el.classList.remove('hide');
}

function render() {
    const v = currentView();
    if (! v) return;
    render_board(v);
    render_tips(v);
    render_actions();
    render_result();
    const ver = qs('#tz-ver');
    if (ver) ver.textContent = `seed=${seed}`;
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
    }).catch(e => {
        console.error(e);
        const bd = qs('#tz-board');
        if (bd) bd.innerHTML = `<div class="center"><div class="turn">错误：${e.message}</div></div>`;
    });
}

function start_replay() {
    if (! lastRecord) return;
    replayStates = null;
    Taizhou.replay_game(lastRecord).then(({ states }) => {
        replayStates = states;
        replayStep = 0;
        pending = null;
        render();
    }).catch(e => {
        const bd = qs('#tz-board');
        if (bd) bd.innerHTML = `<div class="center"><div class="turn">回放失败：${e.message}</div></div>`;
    });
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
    if (act === 'no')  return answer(pending.kind === 'self_gang' || pending.kind === 'chi' ? null : false);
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
