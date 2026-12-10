/**
 * 按用途交接（库内学习 / 公开展出）的统一入口模块。
 * 实现位于 ./authorizations.js 与 ./handover.js，这里汇总导出，
 * 便于现场核验脚本以 `dispatch/purpose` 引用整套能力。
 */
export * from "./authorizations.js";
export * from "./handover.js";
