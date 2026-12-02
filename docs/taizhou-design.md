# 路桥麻将实现设计（taizhou-design）

> 状态：设计定稿（含 2026 轮「指示牌移出 / 赖子 4→3」变更），待 team-lead 分派实现。  
> 规则来源：用户两轮 review 拍板的 FINAL 版 + 第 3 卡点最终改判（见 §6.4.1）。  
> 命名约定：代码标识沿用骨架 `taizhou` / `majiang-taizhou`（遵循 team-lead 既定 8 点骨架），界面显示名为 **路桥麻将**。  
> 本文是只读分析阶段的唯一写入产物；业务代码一律不在本阶段实现。

---

## 1. 实现方案与框架选型

### 1.1 结论

**新建一个独立引擎包 `majiang-taizhou`，以「复制 `majiang-wenling` 引擎骨架并改造」为主，借用 `majiang-core` 的 136 张牌编码与 4 面子+1 将分解思路。不直接修改 `majiang-core` 或 `majiang-wenling`。**

### 1.2 理由

| 维度 | 路桥需求 | majiang-core | majiang-wenling | 结论 |
|:--|:--|:--|:--|:--|
| 牌张 | 136 张、无花 | ✅ 136 张（`shan.js:23-30`） | ❌ 144 张含 8 花（`pai.js:13-19`） | core 骨架更贴合 |
| 手牌 | 庄 14 / 闲 13 | ✅ 13 张制（王牌 14） | ❌ 16 张制、庄 17 | core 骨架更贴合 |
| 和牌型 | 4 面子+1 将；无七对/十三幺/立直/宝牌/振听 | ⚠️ 有 4 面子基本型，但夹带七对/国士/九莲/宝牌/立直，需裁剪 | ⚠️ 5 面子+1 将，带财神通配 | core 的 `hule_mianzi_yiban`（`hule.js:86-106`）可直接借鉴；其余役种全部不要 |
| 赖子（万能牌） | 翻出的指示牌移出牌墙，同类剩余 **3 张**为赖子；白板按赖子原牌力（白板本身非赖子）；赖子不可吃碰杠 | ❌ 无通配概念（只有赤宝牌） | ✅ 已有「翻牌定财神、同种剩 3 张」+ 通配递归拆分（`hule.js:41-98 form_sets`、`shoupai.js`、`shanten.js`） | **wenling 的赖子机制可直接借用** |
| 计分 | 胡数×2^番，100 胡辣子封顶，赖子还原枚举取最高 | ❌ 符+番→点数表（`hule.js:598-681`） | ⚠️ 胡头×2^台数结构相近，但数值/番种全不同 | 两者都不直接复用；结构参考 wenling `score.js` |
| 结算 | 四家两两 6 条边、含胡家边按胡家牌点×系数、包牌重定向 | ❌ 单一庄/闲收付 | ⚠️ 有三家两两差额（`score.js:207-233`），但仅 3 条边且不含包牌 | 自研 `settle.js` / `bao.js` |
| 流程 | 顺时针抓、逆时针出；生牌阶段 14 对；流局 7 对 | ⚠️ 日麻流程（立直棒、供托、宝牌）需裁剪 | ✅ 干净的 `kaiju/run/_claim/_hule/_pingju` 骨架 | wenling 的 Game 骨架更易改造 |
| 牌谱/AI | 需要 | ✅ 有 | ✅ 有，且 seed 可复现（`mulberry32`） | 借用 wenling `record.js` / `ai.js` / `shanten.js` |

**决策**：wenling 引擎的「干净流程骨架 + 赖子通配机制 + seed 可复现牌谱」是最大可复用资产；core 只需借用「136 张牌编码、34 种索引、4 面子+1 将分解」。因此复制 wenling 骨架 → 裁掉花牌/补花/16 张制 → 换成 136 张/13 张制；赖子沿用 wenling 的「翻牌定种、指示牌移出、同类剩 3 张」机制，是自洽且改动最小的路线。

### 1.3 严禁混入的温岭式规则

- ❌ 144 张 / 8 花牌 / 补花 / 白板当花 / 闹闹中发白当花 / 腊子
- ❌ 16 张手牌 / 庄 17 张 / 5 面子+1 将 / 七对不存在（路桥是 4 面子+1 将，同样无七对，但张数不同）
- ❌ 把赖子做成 4 张或把指示牌留在牌墙参与游戏（用户已拍板：翻出的那张移出牌墙仅作指示，同类剩余 **3 张**为赖子；此点与 wenling 的翻牌定财神方式一致，但路桥仍无花牌/闹闹/腊子）
- ❌ 16 张向听 / 胡头台数表 / `胡头 × 2^台数` 数值

### 1.4 架构模式

沿用现有「一套外壳 + 多套引擎 + 多套视图」：
```
Majiang（外壳：ruleset 注册、taizhou.html、taizhou.js、构建入口）
   └→ majiang-taizhou（独立引擎：pai/rule/shan/shoupai/hule/score/settle/bao/game/shanten/ai/record/index）
```
引擎对外只暴露纯数据接口（`rule()` / `qipai()` / `hule()` / `score()` / `settle()` / `Game`），UI 只做「把状态画出来 + 把点击变成决策」，与 wenling.js 同构。

---

## 2. 完整文件清单（相对路径）

路径基准：工作区根目录 `C:/学习/麻将/`。

### 2.1 新建引擎包 `majiang-taizhou/`

| 文件 | 职责 | 关键函数签名 |
|:--|:--|:--|
| `majiang-taizhou/package.json` | 包元数据，`main: lib/index.js`，无第三方依赖 | — |
| `majiang-taizhou/lib/pai.js` | 136 张牌模型：编码、软硬、`KINDS`/`KIND_INDEX`、排序、赖子判定辅助 | `valid(p)`, `is_honor(p)`, `is_terminal(p)`, `is_simple(p)`, `is_soft(p)`, `is_hard(p)`, `is_joker(p, joker)`, `sort_key(p)`, `sort(pai)`, `KINDS: string[]`, `KIND_INDEX: Map` |
| `majiang-taizhou/lib/rule.js` | **所有规则参数默认值**（见 §3.1），键名中文，不写魔法数字到引擎 | `rule(param = {}): object` |
| `majiang-taizhou/lib/shan.js` | 牌山：136 构建、seed 洗牌、三轮抓牌+庄家跳抓+翻指示牌（**移出牌墙**）、同类剩 3 张为赖子、摸牌、生牌追踪、流局线 | `build(): string[]`, `mulberry32(seed): ()=>number`, `class Shan { constructor(rule, seed); zimo(): string; get paishu; get dun; get exhausted; get joker; get indicator; get joker_remain(): number; flip_joker(): string（翻出并从可用牌墙移除）; is_sheng(p): boolean; mark_seen(p) }`, `qipai(rule, seed, dealer=0): {shan, qipai, joker, indicator, dealer}` |
| `majiang-taizhou/lib/shoupai.js` | 手牌+副露：计数、吃碰杠合法性（赖子不可吃碰杠、白板按赖子原牌力）、可打牌列表、中发白顺序提示 | `class Shoupai { static from(tiles, joker); get pai; get fulou; counts(): number[]; get dapai_list; can_chi(p): boolean; chi_options(p): string[][]; can_pon(p): boolean; can_gang(p): boolean; remove(p); fulou_chi(a,b,p,from); fulou_pon(p,from); fulou_gang(p,from,angang); add(p); clone() }` |
| `majiang-taizhou/lib/hule.js` | 和牌判定：4 面子+1 将、赖子通配递归、**赖子还原方案枚举**、听牌 | `hule(pai, joker, n_fulou=0): {mianzi, pair, jokers}|null`, `form_sets(counts, jokers, sets, reps)`, `enumerate_restorations(res, joker): Restoration[]`, `tingpai(pai, joker, n_fulou=0): string[]`, `WILD = '*'` |
| `majiang-taizhou/lib/score.js` | 牌点:胡数表、附加胡数、番、赖子还原取最高牌点、100 胡封顶 | `mianzi_hutou(m, rule): number`, `pair_hutou(pair, ctx, rule): number`, `fan_list(ctx, rule): FanItem[]`, `score_of(ctx, rule): {hutou, fan, fan_list, defen, capped}`, `best_score(ctx, restorations, rule): ScoreResult`, `hutou_of_hand(hand, rule, ctx): number` |
| `majiang-taizhou/lib/settle.js` | 四家两两 6 条边结算、含胡家边系数、辣子、零头进位、包牌重定向 | `settle(players, winner, rule): number[]`（返回 `delta[4]`，总和必须为 0）, `edges(players, winner, rule): Edge[]`, `apply_bao(edges, baoPlayer, players, winner, rule): number[]` |
| `majiang-taizhou/lib/bao.js` | 包牌判定：生牌包、中发白包 a/b/c、不死包开关 | `check_bao(ctx): {bao: boolean, player: number|null, reason: string}`, `is_sheng(p, shan): boolean`, `zhongfa_order(pai, joker): string[]` |
| `majiang-taizhou/lib/game.js` | 一局流程：开局翻赖子、摸打循环、鸣牌、胡牌、流局、包牌、结算、门风动态 | `class Game { constructor(rule, policy={}, opts={}); kaiju(); run(); menfeng(player): number; get zhuang/jushu/changbang/shan/log/score; _draw(turn); _claim(from, p); _claim_rong(from, p); _try_zimo(player, drawn); _hule(player, opts); _pingju(); }` |
| `majiang-taizhou/lib/shanten.js` | 向听数与有效牌（AI 用），4 面子+将 + 赖子通配 | `shanten(pai, joker, n_fulou=0): number`, `ukeire(pai, joker, n_fulou=0): Map` |
| `majiang-taizhou/lib/ai.js` | AI 策略：牌效、鸣牌判断、中发白顺序提示所需分析 | `analyze(hand, ctx)`, `select_dapai(hand, ctx)`, `select_fulou(...)`, `create_policy(opts)` |
| `majiang-taizhou/lib/record.js` | 牌谱：seed+决策记录与回放（复用 wenling 思路） | `record_game(rule, policy, {seed})`, `replay_game(record)`, `state_of(record, step)` |
| `majiang-taizhou/lib/index.js` | 统一出口 | 导出上述全部 |

### 2.2 主工程 `Majiang/` 改动

| 文件 | 职责 |
|:--|:--|
| `Majiang/src/js/rulesets/index.js` | 仿 `:36-50` 增 `register('taizhou', {name:'路桥麻将', short:'路桥', desc, url:'taizhou.html', tags})` |
| `Majiang/src/js/taizhou.js` | 对局页控制器：渲染、点击交互、结算面板、回放入口；localStorage `Taizhou.*` |
| `Majiang/src/html/page/taizhou.pug` | 对局页结构+内联 CSS，元素 id 一律 `#tz-*` |
| `Majiang/src/html/inc/navi.pug` | 增加路桥麻将入口（`:3-15`） |
| `Majiang/tools/build.js` | webpack `entry` 增 `taizhou`、`taizhou-replay`（`:34-50`） |
| `Majiang/package.json` | `dependencies` 增 `"majiang-taizhou": "^0.1.0"` |
| `pnpm-workspace.yaml` | `packages` 增 `majiang-taizhou`（`:16-21`） |
| `Majiang/dist/img/*.gif` | 牌图：复用现有 `m/p/s/z` 牌图；赖子/白板状态用 CSS 边框/角标区分，**不新增牌面图** |

> 可选 P1：`Majiang/src/js/taizhou-replay.js` + `Majiang/src/html/page/taizhou-replay.pug`（复用 `majiang-taizhou/lib/record.js`）。

### 2.3 测试

| 文件 | 覆盖 |
|:--|:--|
| `majiang-taizhou/dev/rules-test.js` | 全部 rule 键默认值与开关 |
| `majiang-taizhou/dev/deal.js` | 打印一局配牌（seed 可复现） |
| `majiang-taizhou/dev/hule-test.js` | 4 面子+将、赖子还原枚举、无七对/十三幺 |
| `majiang-taizhou/dev/score-test.js` | 胡数表、附加胡数、番、100 胡封顶 |
| `majiang-taizhou/dev/settle-test.js` | **验证例 A / B / C**、零头进位、辣子 |
| `majiang-taizhou/dev/bao-test.js` | 生牌包、中发白包 a/b/c、不死包、重定向 |
| `majiang-taizhou/dev/game-test.js` | 摸打、吃碰杠、顺位、流局、门风换庄 |
| `majiang-taizhou/dev/record-test.js` | 牌谱回放一致性 |
| `majiang-taizhou/dev/ai-test.js` | AI 牌效基线 |
| `check.ps1` | 仿现有脚本增 `--only=taizhou` 快检入口 |

---

## 3. 数据结构与接口

### 3.1 rule 键全集（`majiang-taizhou/lib/rule.js`）

分组与默认值；约定：**所有可协商项都是 rule 键，引擎不写死数值**。

| 分组 | 键 | 默认值 | 说明 |
|:--|:--|:--|:--|
| 牌具 | `牌张总数` | 136 | 固定，便于断言 |
| 牌具 | `庄家手牌数` | 14 | — |
| 牌具 | `闲家手牌数` | 13 | — |
| 赖子 | `赖子张数` | **3** | 翻出的那张移出牌墙作指示牌，牌堆/手牌中同类剩余 **3 张**才是赖子 |
| 赖子 | `指示牌移出牌墙` | true | 固定流程：翻牌后该张不再参与游戏；发牌消耗 54 张、牌墙余 82 张 |
| 赖子 | `白板代赖子原牌` | true | **白板不是赖子**，只是按赖子原牌力参与吃牌判定 |
| 赖子 | `赖子不可吃碰杠` | true | 固定约束 |
| 和牌 | `面子数` | 4 | 4 面子+1 将 |
| 和牌 | `七对` / `十三幺` / `立直` / `宝牌` / `振听` | 全 false | 明确记录不存在 |
| 生牌流局 | `生牌阶段对数` | 14 | 剩 14 对起进入生牌阶段 |
| 生牌流局 | `流局对数` | 7 | 剩 7 对流局 |
| 胡数 | `软碰胡`/`软暗刻胡`/`软明杠胡`/`软暗杠胡` | 2/4/8/16 | 2–8 |
| 胡数 | `硬碰胡`/`硬暗刻胡`/`硬明杠胡`/`硬暗杠胡` | 4/8/16/32 | 1·9·风·箭；门风与中发白同表 |
| 胡数 | `风箭对子胡` | 2 | 对子仅自家门风+中发白计 |
| 胡数 | `暗杠未打出按暗刻` | true | 标记位在副露结构上 |
| 胡数 | `对对胡胡` | 4 | 路桥值（非通用 2） |
| 胡数 | `单吊胡` | 2 | — |
| 胡数 | `嵌档胡` | 2 | — |
| 胡数 | `自摸胡` | 2 | — |
| 番 | `门风刻杠番` | 1 | 自家门风刻/杠 |
| 番 | `中发白刻杠番` | 1 | 中、发、白刻/杠各 1 |
| 番 | `清一色番` | 3 | — |
| 番 | `混一色番` | 1 | — |
| 番 | `硬碰硬番` | 1 | 无赖子 +1；**配置默认开** |
| 番 | `赖子还原番` | 1 | 每张还原 +1；**配置默认开** |
| 番 | `赖子还原上限` | 3 | 最多 3 张 |
| 番 | `财神归位番` | 1 | **配置默认开**；与赖子还原不重复计，见 §6.4.1 卡点 1 |
| 计分 | `底胡` | 10 | 仅胡家加 |
| 计分 | `辣子封顶` | 100 | 番为指数，必须封顶保护 |
| 开关 | `零头进位` | false | 每条边向上取整到十位，默认关（精确值） |
| 开关 | `不死包` | false | 全生牌且未听打生牌被胡不包，默认关 |
| 开关 | `无生牌阶段` | false | 开则取消 14 对门槛，全程可包 |
| 开关(P1) | `清一色喂牌包` | false | — |
| 开关(P1) | `三摊同色包` | false | — |
| 开关 | `中发白出牌顺序提示` | true | 仅 UI 提示，不影响结算 |

### 3.2 核心类型

```
牌编码: 'm1'..'m9' | 'p1'..'p9' | 's1'..'s9' | 'z1'..'z7'
字牌映射: z1东 z2南 z3西 z4北 z5白 z6发 z7中
赖子标记: '*'（仅存在于分解结果/还原方案，不进手牌编码）
赖子 = 牌种（如 m2），不是具体牌张；指示牌移出后同类剩 3 张在牌局中（含手牌与牌墙），单家最多持 3 张
白板(z5)不是赖子，仅按赖子原牌力参与吃牌等判定
软张: m/p/s 的 2–8；硬张: m/p/s 的 1、9 与全部 z

Mianzi = { kind: 'shunzi'|'kezi'|'gang', tile: string, fulou: boolean,
           angang: boolean, angang_played: boolean, n_joker: number }
Pair    = { tile: string, n_joker: number }
Restoration = { mianzi: Mianzi[], pair: Pair, assign: Array<{wild:number, tile:string}> }
ScoreResult = { hutou:number, fan:number, fan_list:FanItem[], defen:number, capped:boolean }
Player = { seat:number, is_winner:boolean, base:number, defen:number, capped:boolean }
Edge = { from:number, to:number, amount:number, kind:'winner'|'pairwise', redirected:boolean }
```

### 3.3 类图

```mermaid
classDiagram
    class Pai {
        +KINDS: string[]
        +KIND_INDEX: Map
        +valid(p): boolean
        +is_honor(p): boolean
        +is_terminal(p): boolean
        +is_simple(p): boolean
        +is_soft(p): boolean
        +is_hard(p): boolean
        +is_joker(p, joker): boolean
        +sort_key(p): number
        +sort(pai): string[]
    }
    class Shan {
        -rule: object
        -pai: string[]
        -head: number
        -tail: number
        -indicator: string
        -joker: string
        -seen: Set
        +constructor(rule, seed)
        +zimo(): string
        +paishu: number
        +dun: number
        +exhausted: boolean
        +joker: string
        +flip_joker(): string
        +is_sheng(p): boolean
        +mark_seen(p)
    }
    class Shoupai {
        -rule: object
        -joker: string
        -pai: string[]
        -fulou: Mianzi[]
        +from(tiles, joker): Shoupai
        +counts(): number[]
        +get dapai_list(): string[]
        +can_chi(p): boolean
        +chi_options(p): string[][]
        +can_pon(p): boolean
        +can_gang(p): boolean
        +remove(p)
        +fulou_chi(a, b, p, from)
        +fulou_pon(p, from)
        +fulou_gang(p, from, angang)
        +clone(): Shoupai
    }
    class Hule {
        +WILD: string
        +hule(pai, joker, n_fulou): object
        +form_sets(counts, jokers, sets, reps): Mianzi[]
        +enumerate_restorations(res, joker): Restoration[]
        +tingpai(pai, joker, n_fulou): string[]
    }
    class Score {
        +mianzi_hutou(m, rule): number
        +pair_hutou(pair, ctx, rule): number
        +fan_list(ctx, rule): FanItem[]
        +score_of(ctx, rule): ScoreResult
        +best_score(ctx, restorations, rule): ScoreResult
        +hutou_of_hand(hand, rule, ctx): number
    }
    class Bao {
        +check_bao(ctx): object
        +is_sheng(p, shan): boolean
        +zhongfa_order(pai, joker): string[]
    }
    class Settle {
        +settle(players, winner, rule): number[]
        +edges(players, winner, rule): Edge[]
        +apply_bao(edges, baoPlayer, players, winner, rule): number[]
    }
    class Game {
        -rule: object
        -policy: object
        -seed: number
        -zhuang: number
        -jushu: number
        -changbang: number
        -joker: string
        -hands: Shoupai[]
        -he: string[][]
        -shan: Shan
        +constructor(rule, policy, opts)
        +kaiju()
        +run()
        +menfeng(player): number
        +_draw(turn): string
        +_claim(from, p): object
        +_claim_rong(from, p): number
        +_try_zimo(player, drawn): object
        +_hule(player, opts): object
        +_pingju(): object
    }
    Shan "1" --> "1" Game : 持有
    Shoupai "4" --> "1" Game : 四家手牌
    Game --> Hule : 判定和牌
    Game --> Bao : 判定包牌
    Game --> Settle : 结算
    Hule --> Score : 还原方案入参
    Bao --> Settle : 重定向指令
```

### 3.4 关键算法约定

**A. 赖子还原枚举（`enumerate_restorations`）**
- 分解结果中每个 `'*'` 都是一张待还原赖子；枚举其可代表的所有牌种。
- **赖子上限 3 张**（指示牌移出后同类只剩 3 张）：单家手牌中 `'*'` 数量恒 ≤3，`enumerate_restorations` 的还原深度上限由 4 改为 **3**；超出即为非法状态，应抛错而非静默截断。
- 刻子内 `'*'`：候选 = 该刻子已有实体牌牌种（1 个候选）；`[*,*,*]` 候选 = 代表类全集。
- 顺子内 `'*'`：候选由 `form_sets` 已确定的 trio 下标唯一决定（例 `[7p,8p,*]` → `9p`）。
- 将牌 `[x,*]` → 候选 = `x`；`[*,*]` → 代表类全集。
- **13 代表类去重逻辑仍成立**（已核对）：该去重依据是「分数只依赖花色 + 软硬 + 是否门风/中发白」，与赖子张数 4→3 无关；仍是 `m1,m2,p1,p2,s1,s2`（6 个数字类）+ `z1..z7`（7 个 honors）= **13 个代表类**。变化只在枚举深度：最坏组合数由 `13^4` 降为 `13^3`，性能更优。
- 对每个还原方案调用 `score_of`，取 `defen` 最大者（同分取 fan 高、再取 hutou 高）。
- `赖子还原番 = min(被还原赖子张数, 3)`（配置开）；因赖子物理上限就是 3，`min` 钳制实际不会触发（保留作防御）；`硬碰硬番` 与 `赖子还原番` 互斥（无赖子才加前者）。

**B. 100 胡封顶保护**
- 番是指数：`defen = (base + 底胡) * 2^fan`（胡家）/ `base * 2^fan`（闲家）。
- 计算前对 `fan` 做上限钳制（建议 `Math.min(fan, 16)`），并对结果 `Math.min(defen, 100)`；`capped=true` 标记。
- 结算阶段任一家 `defen >= 100` 一律按 100 计（辣子）。

**C. 门风动态**
- `menfeng(player) = (player - zhuang + 4) % 4`，门 Wind tile = `z(menfeng+1)`。
- **每次换庄后必须重算**，胡数与番都取「本局的」自家门风；不得缓存跨局。

---

## 4. 关键流程时序图

```mermaid
sequenceDiagram
    participant UI as taizhou.js
    participant G as Game
    participant S as Shan
    participant H as Shoupai
    participant HU as Hule
    participant SC as Score
    participant BA as Bao
    participant ST as Settle

    UI->>G: new Game(rule, policy, {seed, dealer})
    UI->>G: kaiju()
    G->>S: qipai(rule, seed, dealer)
    S->>S: 三轮×4 抓牌 + 庄跳抓2/闲1
    S->>S: flip_joker() 翻出指示牌，从牌墙移除（不参与游戏）
    S->>S: 同类剩余 3 张标记为赖子（joker_remain=3）
    S-->>G: {qipai(庄14/闲13), joker, indicator, dealer, 牌墙余82}
    G->>H: Shoupai.from(hand, joker) ×4
    G->>G: menfeng(p)=(p-dealer+4)%4 绑定门风

    loop 牌局循环（顺时针摸、逆时针出）
        G->>S: zimo()
        S-->>G: tile
        G->>H: add(tile)
        G->>HU: hule(hand.pai+[tile], joker, fulou.length)
        HU-->>G: huleResult | null
        alt 自摸和
            G->>SC: enumerate_restorations → best_score
            SC-->>G: {hutou, fan, defen, capped}
            G->>ST: settle(players, winner, rule)
            ST-->>G: delta[4]（和为0）
        else 未和 → 打牌
            G->>H: dapai_list（赖子不可吃碰杠；白板按赖子原牌力）
            G->>S: mark_seen(p)
            G->>G: _claim 顺位 下家>对家>上家（荣和>杠碰>吃）
            alt 荣和
                G->>BA: check_bao({from, tile, shan, hands, menfeng})
                BA-->>G: {bao, player, reason}
                G->>HU: enumerate_restorations(winner)
                HU->>SC: best_score
                SC-->>G: ScoreResult
                alt 触发包牌
                    G->>ST: apply_bao → 被包方归零、付款方全改
                end
                G->>ST: settle(players, winner, rule, bao)
                ST-->>G: delta[4]
            else 碰/杠/吃
                G->>H: fulou_xxx()
                G->>S: mark_seen(p)
            else 无人鸣
                G->>G: turn=(turn+1)%4
            end
        end
        alt 剩 ≤ 7 对
            G->>ST: settle(players, winner=-1, rule) 流局按基础胡头
            ST-->>G: delta[4]
        end
    end
    G-->>UI: result {winner, score, delta, log, menfeng}
    UI->>UI: 渲染结算面板 + 「回放这局」
```

---

## 5. 有序任务列表

> 与我的角色约束一致：**不超过 5 个任务**、每任务 ≥3 个文件、按层次分组、首任务是基础设施。  
> 依赖尽量收敛到 T01，T02–T05 线性但文件范围不重叠。

### T01 项目基础设施与规则集接入（P0）

- **源文件**：`majiang-taizhou/package.json`、`majiang-taizhou/lib/index.js`、`Majiang/src/js/rulesets/index.js`、`Majiang/src/js/taizhou.js`（骨架）、`Majiang/src/html/page/taizhou.pug`（骨架）、`Majiang/tools/build.js`、`pnpm-workspace.yaml`、`Majiang/package.json`、`Majiang/src/html/inc/navi.pug`
- **依赖**：无
- **内容**：注册 `taizhou` 规则集；建包并加入 workspace 软链接；构建入口；导航入口；页面/控制器骨架（先只渲染静态牌桌）。
- **验收**：`ruleset.html` 出现「路桥麻将」卡片，点击跳转到可打开的 `taizhou.html`。

### T02 牌具与牌山基础层（P0）

- **源文件**：`majiang-taizhou/lib/pai.js`、`majiang-taizhou/lib/rule.js`、`majiang-taizhou/lib/shan.js`、`majiang-taizhou/lib/shoupai.js`、`majiang-taizhou/dev/deal.js`、`majiang-taizhou/dev/rules-test.js`
- **依赖**：T01
- **内容**：136 张牌与 34 种索引；rule 全集；seed 洗牌；三轮抓牌（48）+庄跳抓（5）+翻指示牌（1，移出牌墙）共消耗 **54** 张、牌墙余 **82**；同类剩 3 张为赖子；生牌 `seen` 追踪；13/14 张配牌断言；吃碰杠合法性含白板代赖子原牌（白板非赖子）。
- **验收**：`dev/deal.js <seed>` 打印庄 14/闲 13；`rules-test` 全绿；张数守恒 136。

### T03 和牌判定与赖子还原 + 计分（P0）

- **源文件**：`majiang-taizhou/lib/hule.js`、`majiang-taizhou/lib/score.js`、`majiang-taizhou/lib/shanten.js`、`majiang-taizhou/dev/hule-test.js`、`majiang-taizhou/dev/score-test.js`
- **依赖**：T01、T02
- **内容**：4 面子+1 将（无七对/十三幺）；赖子通配递归；**13 代表类还原枚举取最高牌点（还原深度 ≤3）**；胡数表/附加胡数/番；100 胡封顶；向听与 AI 用有效牌。
- **验收**：`hule-test` 覆盖赖子还原多方案取最高、**单家赖子 3 张上限与超出抛错**；`score-test` 覆盖封顶与底胡 10；无七对/十三幺用例。

### T04 结算与包牌（P0）

- **源文件**：`majiang-taizhou/lib/settle.js`、`majiang-taizhou/lib/bao.js`、`majiang-taizhou/dev/settle-test.js`、`majiang-taizhou/dev/bao-test.js`
- **依赖**：T01、T03（`score` 接口需先定稿）
- **内容**：6 条边结算；含胡家边「胡家牌点×系数（含庄 1 / 两闲 0.5）」与胡家不折抵；不含胡家边「含庄全额、两闲÷2」；辣子封顶与辣子互付；零头进位；生牌包、中发白包 a/b/c；包牌重定向（被包方归零、付款方全改）。
- **验收**：**验证例 A / B / C 净额逐项断言**，且每例 `sum(delta)===0`；包牌触发/不触发各一组。

### T05 局流程、UI 集成与验收（P1）

- **源文件**：`majiang-taizhou/lib/game.js`、`majiang-taizhou/lib/ai.js`、`majiang-taizhou/lib/record.js`、`Majiang/src/js/taizhou.js`、`Majiang/src/html/page/taizhou.pug`、`majiang-taizhou/dev/game-test.js`、`majiang-taizhou/dev/record-test.js`、`check.ps1`
- **依赖**：T02、T03、T04
- **内容**：开局翻赖子→牌局循环→胡牌判定→包牌→结算全链路；门风换庄重算；顺位；流局；UI 牌桌/结算面板/牌效提示/中发白顺序提示；牌谱回放；构建与快检脚本。
- **验收**：`check.ps1 --only=taizhou` 通过；浏览器可完整打完一局并正确结算；AI 基线不退化。

### 任务依赖图

```mermaid
graph LR
    T01[T01 基础设施与规则集接入] --> T02[T02 牌具/牌山/手牌]
    T01 --> T03[T03 和牌/赖子还原/计分]
    T03 --> T04[T04 结算与包牌]
    T02 --> T05[T05 流程/UI/验收]
    T03 --> T05
    T04 --> T05
```

---

## 6. 依赖包、共享知识、待明确事项

### 6.1 依赖包

引擎包 `majiang-taizhou` **无第三方依赖**（纯 JS，与 `majiang-wenling` 一致）。主工程沿用既有依赖：`pug`、`stylus`、`webpack`、`jquery`、`@kobalab/majiang-ui`（如需复用牌图组件）。新增 workspace 依赖 `majiang-taizhou: ^0.1.0`。

### 6.2 共享知识（跨文件约定）

- **牌编码**：`m1-m9` 万、`p1-p9` 筒、`s1-s9` 条、`z1-z7` 东南西北白发中。**无 `f` 花牌**。
- **赖子**：代表符 `'*'` 只出现在分解结果/还原方案，不进入手牌编码；手牌里赖子仍存原牌种字符串（如 `m2`）。赖子是**牌种**而非具体牌张——翻出的指示牌移出后，同类剩余 3 张（无论在手牌还是牌墙）都是赖子，单家最多 3 张；`shan.joker_remain === 3` 为局内不变量。
- **白板**：`z5` 本身**不是赖子**，只是「按赖子原牌力使用」参与吃牌等判定；其中发白身份的判定优先级见 §6.4。
- **localStorage**：`Majiang.ruleset`（规则集选择）、`Taizhou.tips`、`Taizhou.speed`、`Taizhou.record`（仿 `Wenling.*`，见 `wenling.js` 现有实现）。
- **页面 id 前缀**：`#tz-*`（`#board` 会被主 CSS 隐藏，见 `changing-rules.md` 第 6 步）。
- **门风**：动态属性，`(player - dealer + 4) % 4`，换庄重算；`z(menfeng+1)`。
- **分数**：整数；`defen` 一律 `Math.min(..., 100)`；结算 `delta[4]` 总和必须为 0（单测断言）。
- **生牌**：`shan.seen` 记录所有已打出/被吃碰的牌；`is_sheng(p) = !seen.has(p)`；被吃碰的算熟牌。
- **结算符号**：`delta[i] > 0` 收入，`< 0` 支出；`Edge.from` 付款方、`to` 收款方。
- **配置键**：中文键名，数据键不改（仿 `core/lib/rule.js` 28 键与 `wenling/lib/rule.js` 风格），界面文案才翻译。

### 6.3 验证用例（必须写成单测）

> 例 A/B/C 均为纯结算用例，不含赖子参与，**不受本轮「赖子 4→3」变更影响，数值保持不变**。赖子张数变更只影响 `dev/hule-test.js` / `dev/score-test.js` 的合法性断言（见 T03）。

**例 A 庄胡**：牌点 庄40/南20/西10/北0
- 南→庄 40、西→庄 40、北→庄 40；西→南 5、北→南 10、北→西 5
- 净额：庄 **+120**、南 **−25**、西 **−40**、北 **−55**，合计 0。

**例 B 闲家南胡**：牌点 南40 / 庄30 / 西10 / 北0
- 庄→南 40、西→南 20、北→南 20；西→庄 20、北→庄 30、北→西 5
- 净额：南 **+80**、庄 **+10**、西 **−35**、北 **−55**，合计 0。
- ⚠️ PM 早期消息曾写「西−45 / 北−45」，以 team-lead FINAL 的 **−35 / −55** 为准（该组数值合计为 0）。

**例 C 包牌重定向**（承接例 A，南点炮触发生牌包→南归零）
- 付给庄仍 40×3 = 120，全由南代付；南 vs 西 归零后差额 10÷2 = 5 由南付；西 vs 北 差额 5 由南代付。
- 南→庄 120、南→西 10；净额：庄 **+120**、西 **+10**、北 **0**、南 **−130**，合计 0。

### 6.4 卡点状态与待明确事项

#### 6.4.1 四大卡点 —— 全部已拍板（本轮更新）

| # | 卡点 | 最终决定 | 状态 |
|:--|:--|:--|:--|
| 1 | 财神归位番 vs 赖子还原番 | **不重复计**：赖子按自身牌种（指示牌牌种）参与面子时额外 +1，该张不再计入赖子还原番 | ✅ 已拍板，按默认执行 |
| 2 | 白板双重身份 | 白板**不是赖子**；按赖子原牌力使用时随赖子原牌的软硬/花色，**不再计中发白番** | ✅ 已拍板，按默认执行 |
| 3 | 指示牌是否留在牌墙 | **移出牌墙**，仅作指示展示；同类剩余 **3 张**为赖子（与 wenling 翻牌定财神一致） | ✅ 本轮用户改判，已同步全文 |
| 4 | 发牌序列 | 3 轮×4 张（48）→ 庄补 2 / 闲补 1（5）→ 翻指示牌（1，移出），共消耗 **54**，牌墙余 **82** | ✅ 已拍板，按默认执行 |

> 卡点 3 为本次设计变更来源；卡点 1/2/4 用户未提出修改，按默认执行，不再是待明确项。

#### 6.4.2 仍待明确（不阻塞开工）

1. **流局结算**：FINAL 未写流局是否结算。建议按六条边的「不含胡家边」规则、以各家基础胡数结算（与温岭流局按基础胡头两两结算同思路）。
2. **「无生牌阶段」开关语义**：建议 = 开启后取消「剩 14 对」门槛，全程打出从未出现过的牌均可触发生牌包。
3. **「不死包」例外**：「全是生牌且未听」的判定时机与举证责任（谁证明未听）需产品定义。
4. **中发白包 (b)**：「同时持红中+发财却打白板被胡」是否要求白板为生张？建议不要求（与 (a) 独立）。
5. **P1 项细化**：清一色喂牌包、三摊同色包（含「三摊」定义）待规则文档补充后再实现。
6. **包牌与胡家不折抵的交互**：例 C 已验证「付给胡家边金额不受被包方归零影响」；若胡家本人被包（自摸不包，仅点炮包），理论上不会出现，需在 `_hule` 中加断言防止。
