# 用途交接演示（pq-20261211-001-009 场景）

本目录用一套离线合成数据复现题述现场：同一组 8 件来件、四种用途/批准情形，并故意埋设内部来源调换。所有数据均为虚构，分钟为整数，时间窗左闭右开。

## 一键复现

```bash
npm run demo:purpose
# 或 bash scenario/run-demo.sh
```

脚本依次：构建 → 生成 `data/` 帧册与用途包底稿 → `issue` 签署来件报告 → 把用途包绑定到报告校验和 → `purpose` 预览 → `issue-purpose` 一次性出具公开凭据与库内档 → `verify-purpose` 重算 → 公开查询正反例 → 渲染 `out/交接结论.md`。

> 正式输出经 `writeOnce` 以硬链接方式创建，已存在同名文件会拒绝覆盖；重跑脚本会先清空 `out/`。`data/purposes.json` 由 `bind-purposes.mjs` 注入当次报告校验和，每次重新生成。

## 场景中的实物与结论

| 实物 | 情形 | 裁决 | 公开表 |
| --- | --- | --- | --- |
| `StudyBook/StudySample` | 一件样本借出前仅授权库内学习（purpose=`study`，出借批准完整） | `internal_pickup` 库内领取，只入库内档 | 不出现，查询被拒 |
| `SupplementBook/SupplementVase` | 补充授权允许展示，但接收馆复核为 `pending` | `pending_review` 批准不足，待核 | 不出现，查询被拒 |
| `SeriesBook/Similar01..04` | 临时借展一批同类件，逐件具备出借批准 + 接收复核 `confirmed` 与清楚件况 | 4 × `public_exhibition`，按实物各发凭据 | 仅这 4 行，`PUB-…` 凭据号 |
| `SwapBook/PairAlpha/PairBeta` | 来源文件各自正确，但内部绑定表把两件的授权来源与件况来源交叉对调 | 两件均 `held_source_dispute`，各 2 条调换异常 | 不出现，查询被拒 |

## 文件

- `make-demo.mjs`：生成目录版、四份帧册（`*.book`）、`inventory.json`、`receipts.json`、`plan.json`、`catalog.json` 与 `purposes.base.json`。帧格式与主程序一致（字节长度头 + JSON + LF，内容摘要两级 SHA-256）。
- `bind-purposes.mjs`：读取 `out/handoff.json` 的 `checksum`，生成绑定同一来件组的 `data/purposes.json`。
- `render-conclusion.mjs`：从 `out/internal-handover.json` 与 `out/public-pickup.json` 渲染 `out/交接结论.md`。
- `out/`：签署报告、库内档信封、公开凭据信封、复核结果、查询证据与中文结论单。

## 用途包契约 `loan-purpose-package/1`

```json
{
  "format": "loan-purpose-package/1",
  "handoff": "<loan-handoff/1 信封 checksum>",
  "sources": [
    { "kind": "authorization", "id": "AUTH-…", "book": "…", "object": "…",
      "purpose": "study | exhibit", "basis": "primary | supplementary",
      "lender": "…", "receiver": "…",
      "lenderApproval": { "id": "…", "minute": 8, "state": "approved" } | null,
      "receiverReview": { "id": "…", "minute": 26, "state": "confirmed|pending|rejected" } | null,
      "note": "内部说明，不会进入公开凭据" },
    { "kind": "condition", "id": "COND-…", "book": "…", "object": "…",
      "checks": [ { "id": "…", "stage": "before_loading|at_receiving", "curator": "…",
        "museum": "…", "condition": "clear|review", "observed": 13, "received": 16,
        "reason": "…" } ] }
  ],
  "bindings": [
    { "book": "…", "object": "…", "authorization": "AUTH-…", "condition": "COND-…" }
  ]
}
```

裁决规则（`src/dispatch/purpose.ts`）：

1. 绑定目标必须是签署报告 `checked` 中同一册同一实物，且目录指纹与报告一致；否则 `unknown_bound_object`。
2. 每个绑定解析授权/件况来源；来源缺失、类型错引、自报对象与绑定不符（`*_source_swapped`）、同一来源绑定多件（`source_reused`）、件况时间/记录馆矛盾或同分钟冲突，均挂异常并把该件冻结为 `held_source_dispute`。
3. 实物门禁：报告册 `ready`、该件 `accepted`、所在箱接收回执 `confirmed`，否则 `held_physical`。
4. 授权链：`study` 只需出借方 `approved` → `internal_pickup`；`exhibit` 还需接收馆复核 `confirmed`，缺失/待办/拒绝 → `pending_review`。
5. 展出件还要求最新 `at_receiving` 件况为 `clear`，否则 `pending_condition`。
6. 仅 `public_exhibition` 进入公开投影；公开凭据是白名单投影，只含凭据号、册/件/箱/封条、展示名与批准文号，不含任何内部记录引用。
7. 库内档记录全部 8 件结论、异常、每条来源的 SHA-256 指纹、用途包与目录指纹及公开批次；`verify-purpose` 用同一组原件重算两份信封，篡改或调换无法通过。
