# 跨馆借展装箱交接核验台

用离线文件核对出借馆的装箱册、接收馆的独立回执及库房安排。所有示例均为虚构。分钟、克及字节位置采用整数。时间窗和证据范围采用左闭右开。

## 使用

体检命令为 `npm test`，构建为 `npm run build`，完整演示为 `npm run acceptance`。构建后 `npm run loan-vault -- preview` 可读取以下文件参数。

| 选项 | 输入 |
| --- | --- |
| `--catalog` | 目录版、借展册、部件、运输箱与库房窗口 |
| `--inventory` | 每个收件渠道的编号及相对文件名 |
| `--receipts` | 接收馆对确切封册、箱号和封条的检查 |
| `--plan` | 每册候选入库时段及库房关闭范围 |
| `--at` | 截止分钟 |
| `--width` | 每次读取的字节数，缺省 8192，范围 1 到 65536 |

`issue` 在同样参数上加 `--report`，生成一次性报告。 `verify` 从报告取截止分钟，使用同一组输入重算。 `trace` 以 `--report --inventory --book --object` 取回档案记载的原字节区间及 Base64。 `read` 检视报告。 `compare` 用 `--before --after` 对照两份已出具报告。

`unloading` 使用 `--report --receipts --at` 核对实际卸货。签出用 `issue-unloading` 加 `--out`，复核用 `verify-unloading`。 `ledger` 用 `--report --ledger` 对照签发与现场排班。 `condition` 用 `--report --diary --at` 核对装载前与入库现场的记录，两者也能用对应 `issue-*` 命令签出文件；已签出的件况档可用 `verify-condition --report --diary --out` 重算复核。

按用途交接（库内学习 `study` 与公开展出 `display`）使用同一组已签发报告，另加 `--catalog` 与 `--authorizations`：`handover --report --catalog --authorizations --at` 逐件给出两种用途的结论；`issue-credential ... --purpose display --out` 出具公开领取凭据，`verify-credential ... --out` 重算复核；`issue-dossier ... --out` 出具绑定授权与件况来源的库内档，`verify-dossier ... --out [--condition ... --diary ...]` 重算并回报来源调换检查。公开凭据只含 `book/object/crate/seal/label` 五个实物识别字段，且只收录该用途 `released` 的件；库内档保留授权号、授权摘要、原字节区间、箱检结论与件况回执号。

## 来件

一个帧使用十进制 **UTF-8 字节数**、冒号、对应长度的 JSON 和一个换行字节。每册以 `open` 开始，按 ordinal 依次收 `piece`，在 `close` 核对条目数和内容摘要。内容摘要是各条 JSON 原始载荷的 SHA-256 小写十六进制，用换行号连接后再算 SHA-256。证据中的起止覆盖帧，含长度头和末尾换行。

目录按册保存出借方、接收方、入库时段、预期箱件和质量容差。库房只接收归属正确、实际装载符合预约时长和重量的册。独立回执按册、封条、确切内容摘要与接收馆查找，同一分钟出现互斥结论会留待复核。后续出现的相邻独立件仍各自办理。已出具报告同时绑定目录、回执、计划、来源及确切观察结果。验证要求配套原件和报告对应，允许用不同的块大小读取原件。

合成输入及完整字段例见 `tests/fixtures.ts`、`tests/field.test.ts`。原始档案均在独立目录准备，在正式输出处拒绝覆盖同名文件。

## 按用途交接与双凭据

用途授权登记为 `loan-authorizations/1`：`{ format, grants }`，每条授权含 `id`、`book`、`object`、`uses`（`study`/`display` 的非空去重子集）、`kind`（`standard`/`supplementary`）、`lender`、`receiver`、`review`（`confirmed`/`pending`）；`review` 为 `confirmed` 时必须给 `reviewId`（接收馆复核回执），可选 `minute`。授权号唯一，未知字段一律拒绝。

现场结论按**实物 × 用途**分别判定，判定顺序为保管门槛（装箱册件态、箱封独立回执、可选件况审计）→ 该用途是否有双方馆别一致且 `review=confirmed` 的授权 → 是否仅有 `review=pending` 的授权 → 是否根本未授予该用途。结论状态为 `released`（通道 `vault`/`exhibition`）、`pending_review`（原因 `receiver_review_pending`，批准不足的展出件待核）、`not_authorized`（原因 `purpose_not_granted`，如仅授权库内学习的样本不得进公开表）或 `held`（原因码如 `object_mass`、`crate_missing`、`condition_changed`）。顶层 `handling` 把每件归入 `display_release`、`internal_release`、`display_pending_review` 或 `withheld`，同类件也逐件成行，互不替代。

同一组来件分别出具两份文件：

- **公开领取凭据** `loan-public-pickup/1`（`issue-credential`/`verify-credential`）：从结论做字段白名单投影，只让领取者查到指定用途已获准取用的部件；不引用授权号、内部备注、字节区间、件况原因或质量数据。手工加入未获准部件会先破信封校验，重算信封后仍无法从冻结报告与授权源复现。
- **库内档** `loan-internal-dossier/1`（`issue-dossier`/`verify-dossier`）：逐件绑定授权记录摘要（`grantDigest`）、授权与报告的馆别/册件交叉锚定、装箱原字节区间、箱检见证与件况审计回执；`sourceChecks` 列出每条授权/件况绑定的核对结果，错册、错件、错馆、错绑均以 `ok:false` 回报。签发后调换授权源或件况日记，`verify-dossier`/`verify-credential`/`verify-condition` 的重算校验必然失败；`verify-dossier --diary` 会用同一份日记重放件况审计。

完整三情形合成场景（库内学习样本、缺接收馆复核的补充展出授权、三件完整批准同类件）见 `tests/purpose.test.ts`，随 `npm test` 运行。
