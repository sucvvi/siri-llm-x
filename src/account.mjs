import { complete } from "./log.mjs";

const SEPARATOR = " · ";

/**
 * 按模板生成设置面板的本地模型状态。模板用「 · 」分成几段，每段里可以放 {provider} {model} {balance}；
 * 哪一段里有内容为空的占位符，这一段就整段不显示。
 * @param {string} template 如 "{model} · {balance}"
 * @param {{provider?:string,model?:string,balance?:string}} values 各占位符的值
 * @returns {string} 生成的模型状态；全部为空时返回空字符串
 */
export function renderAccountName(template, values) {
	return template
		.split(SEPARATOR)
		.map(segment => {
			let empty = false;
			const text = segment.replace(/\{(\w+)\}/g, (_, name) => {
				const value = values[name] ?? "";
				if (!value) empty = true;
				return value;
			});
			return empty ? "" : text.trim();
		})
		.filter(Boolean)
		.join(SEPARATOR);
}

/**
 * 设置面板「概览」的本地模型状态。
 * @param {object} cfg resolveConfig 的结果（成功或失败都可以）
 * @param {string} [balance] 余额文本；查不到或这家不支持时不传
 * @returns {string} 配置好了按 AccountText 模板生成（全部为空时退回服务商名称），没配好显示「未配置」
 */
export function describeAccount(cfg, balance) {
	if (!cfg.ok) return `${cfg.label ?? "Siri 大模型"}${SEPARATOR}未配置`;
	return renderAccountName(cfg.accountText, { provider: cfg.label, model: cfg.model, balance }) || cfg.label;
}

/** 只为尚未刷新的旧配置保留。永远放行原生账号请求，不读取设置、身份或余额。 */
export const run = () => complete({});
