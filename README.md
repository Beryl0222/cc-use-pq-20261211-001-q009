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

`unloading` 使用 `--report --receipts --at` 核对实际卸货。签出用 `issue-unloading` 加 `--out`，复核用 `verify-unloading`。 `ledger` 用 `--report --ledger` 对照签发与现场排班。 `condition` 用 `--report --diary --at` 核对装载前与入库现场的记录，两者也能用对应 `issue-*` 命令签出文件。

按用途办理交接时，`purpose` 用 `--report --purposes --catalog --at` 输出逐件交接结论；`issue-purpose` 同参再加 `--public` 与 `--internal`，对同一组来件一次性分别出具公开领取凭据（`loan-public-pickup/1` 信封）与库内档（`loan-purpose-handover/1` 信封）；`verify-purpose` 用同一组输入重算两份信封。`read-public --public` 检视公开凭据，`public-lookup --public --object` 只允许查到凭据上获准取用的部件，查无此件即报错。完整中文场景与合成数据见 `scenario/`，`npm run demo:purpose` 一键复现。

## 按用途的交接结论与双轨凭据

用途包 `--purposes` 是 `loan-purpose-package/1` JSON：`handoff` 绑定已签发的 `loan-handoff/1` 报告校验和；`sources` 是授权来源（`kind:"authorization"`，用途 `study|exhibit`、依据 `primary|supplementary`、出借批准与接收馆复核两段）与件况来源（`kind:"condition"`，装载前/入库观察）；`bindings` 把每个实物绑定到一个授权来源和一个件况来源。目录经 `--catalog` 提供，其规范摘要必须与报告 `inputs.catalog` 一致。

裁决按实物逐件给出 `disposition`：

- `internal_pickup`：仅 `study` 授权且出借批准完整——办理库内领取，只进库内档，不进公开表。
- `public_exhibition`：`exhibit` 且出借批准与接收馆复核均满足（`approved`/`confirmed`）、实物与封册回执通过、最新入库件况 `clear`——按实物发放内容绑定的 `PUB-…` 公开凭据。
- `pending_review`：展出批准不足（如补充授权缺接收馆复核或复核仍 `pending`）——待核，不出公开凭据。
- `pending_condition`：授权完整但入库件况为 `review` 或缺最终观察——件况待核。
- `held_source_dispute`：授权或件况来源缺失、类型错引、来源自报对象与绑定不符（调换）、同一来源绑定多件、时间/记录馆矛盾或同分钟冲突——冻结待查，异常逐条列入库内档。
- `held_physical` / `no_authorization`：实物或封册核验未过，或同组来件没有用途记录。

公开凭据是裁决结果的白名单投影，每行只有凭据号、册号、部件、箱、封条、展示名与批准文号；库内用途、内部来源指纹、备注、记录人、异常和库内档校验和均不会出现在公开文件中。`public-lookup` 是领取者的唯一查询边界：不在公开凭据上的部件（库内学习件、待核件、调换冻结件）一律返回 `component is not on the public pickup sheet`。库内档保留同组全部实物的结论、异常与来源指纹；`verify-purpose` 重放裁决与投影并比对两份信封校验和，因此内部调换授权或件况来源、事后改文件都能被发现。

## 来件

一个帧使用十进制 **UTF-8 字节数**、冒号、对应长度的 JSON 和一个换行字节。每册以 `open` 开始，按 ordinal 依次收 `piece`，在 `close` 核对条目数和内容摘要。内容摘要是各条 JSON 原始载荷的 SHA-256 小写十六进制，用换行号连接后再算 SHA-256。证据中的起止覆盖帧，含长度头和末尾换行。

目录按册保存出借方、接收方、入库时段、预期箱件和质量容差。库房只接收归属正确、实际装载符合预约时长和重量的册。独立回执按册、封条、确切内容摘要与接收馆查找，同一分钟出现互斥结论会留待复核。后续出现的相邻独立件仍各自办理。已出具报告同时绑定目录、回执、计划、来源及确切观察结果。验证要求配套原件和报告对应，允许用不同的块大小读取原件。

合成输入及完整字段例见 `tests/fixtures.ts`、`tests/field.test.ts`。原始档案均在独立目录准备，在正式输出处拒绝覆盖同名文件。
