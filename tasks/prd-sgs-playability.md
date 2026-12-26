# SGS 选局与实战操作优化

## Introduction
实测换牌界面按 Ctrl+A 后 AI 直接开始出牌。身份军争标称五至八人，列表缺七人。默认搜“龙胆”时，赵云排在两名仅于说明中提及该词的角色之后。

## References
沿用 AGENTS.md 和前七轮产品约束。窗口按键见 apps/core/noname/init/index.ts，身份分布与胜负查 apps/core/game/config.json 及 apps/core/mode/identity.js。名册、初始技能与官方分数取自现有 SGS 数据。

## Decisions
按问题影响依次交付。沿用原生入口、暖棕纸面、现有画像与书法字。默认按意图匹配，玩家主动指定的评分排序优先。只展示开局前公开规则。由父会话执行浏览器检查、审查后提交并发布，使用 type(sgs) 和简短摘要。

## Goals
全选后保留选择。四种身份局人数均能启动。按名称或技能找将时，直接命中排在正文之前。

## Non-Goals
不改上游、AI、身份分配、牌面、声音和素材。无新增常驻操作条、生成美术或新玩法。保留 VCL-05、MAT-07、UX-09、US-006 原状态。

## User Stories

### PLY-01 保护牌桌的托管和无懈快捷键
作为玩家，我希望全选、输入文字或长按按键时，不会意外把当前选择交给 AI。

**Owned Paths** `apps/core/sgs/table-session.mjs`、`tests/sgs/client-session.test.mjs`

**Acceptance Criteria**
- 仅在 SGS 牌桌阻止带修饰键、重复、组合输入、编辑控件或已取消的 A/W 传给原生窗口快捷键，保留默认编辑操作、其他按键及正常单按。
- 复用牌桌监听器清理流程，销毁后不拦截。测试覆盖边界及正常路径，保留原生按钮、选牌与暂停。
- 静音在开局按 Ctrl+A 仍可换牌、开始，选牌时不误提交，主动托管仍可用。
- JS 语法、相关测试、全部回归、生产构建、父会话浏览器检查和独立审查通过。
- 运行 `node --test tests/sgs/client-session.test.mjs`。

### PLY-02 补齐身份局人数并展示阵容和胜利条件
作为玩家，我希望选局时能看清所选玩法、双方人数和自己的获胜条件，七人局也能直接开。

**Owned Paths** `apps/core/sgs.html`、`apps/core/sgs/lobby.js`、`apps/core/sgs/lobby-layout.css`、`tests/sgs/lobby.test.mjs`

**Acceptance Criteria**
- 五至八人连续可选，已存七人局恢复和开局交接一致。二对二和斗地主配置不变。
- 用暖棕木色和清晰选中标记突出当前玩法。在身份局用紧凑阵容列展示主、忠、反、内人数及随身份变化的目标，依据原生普通模式，随机身份不预判。
- 用锁定配置核对四种人数，静音验证七人原生桌、切换玩法、桌面与窄屏无裁切。
- JS 语法、相关测试、全部回归、生产构建、父会话浏览器检查和独立审查通过。
- 运行 `node --test tests/sgs/lobby.test.mjs`。

### PLY-03 点将搜索优先显示武将本名与初始技能
作为玩家，我希望搜到目标武将后能分清谁拥有该技能，谁只是说明中提到。

**Owned Paths** `apps/core/sgs/lobby.js`、`apps/core/sgs/lobby-layout.css`、`apps/core/sgs/roster-filters.mjs`、`tests/sgs/lobby.test.mjs`

**Acceptance Criteria**
- 默认点将台内按准确名字或 ID、准确初始技能名、名称部分匹配、其余命中依次排列，保留同级原顺序与原有结果集。
- 准确技能命中给出简洁可读提示，避免压住姓名、评分和画像。清空搜索撤销提示。保留显式评分排序、收藏与最近顺序、过滤、已选武将、键盘和输入法行为。
- 静音实测龙胆、关羽、正文命中、清除和切换评分排序。核验桌面与窄屏。
- JS 语法、相关测试、全部回归、生产构建、父会话浏览器检查和独立审查通过。
- 运行 `node --test tests/sgs/lobby.test.mjs`。

## Functional Requirements
- FR-1 只在适配层处理输入、呈现和临时排序。持久化格式、原生确认和暂停所有权不变。
- FR-2 每项复现、测试、静音实测、独立审查并单独发布，核验域名后继续。开发分支 codex/sgs-playability，只向 sgs/main 发布受限快照。

## Validation
Node 22 和 pnpm。运行 scripts/ralph/validate.sh、专项命令、node scripts/sgs/build.mjs。父会话在静态预览端口 8083 静音实测 1280×720、1024×640，大厅另查 390×844。最后运行 scripts/ralph/final-validation.sh，包括全部资源校验和静默解码。

## Risks / Open Questions
本轮按上述实测问题确定范围。正常单按的键位沿用上游。若原生选择、身份保密或存档兼容回归，停止该项并修复。部署延迟时保留待核验状态，失败用更正提交恢复，禁止强推。
