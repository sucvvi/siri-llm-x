import { fetch } from "./deps.mjs";
import { buildRequest, failureText, parseResponse } from "./llm.mjs";
import { PING } from "./test-model.mjs";

// 只给面板返回固定分类，不透传网关可能回显的请求、地址、密钥或模型回复。
const HTTP_REASONS = {
	400: "模型或参数不兼容",
	401: "密钥验证失败",
	402: "请检查余额",
	403: "无访问权限",
	404: "模型或接口不存在",
	408: "请求超时",
	422: "请求参数不兼容",
	429: "限流或额度不足",
	502: "网关异常",
	503: "服务暂不可用",
	504: "网关超时",
};

// 保留常用推理选项；不把高级参数里的历史会话、工具、图片、额外提示词或多份输出带进探测。
const TUNING = new Set(["temperature", "top_p", "top_k", "max_tokens", "max_completion_tokens", "max_output_tokens", "reasoning_effort", "enable_thinking", "thinking", "reasoning", "seed"]);

/** 只做一次文本请求。与普通对话共用协议、鉴权和响应解析，但不自动重试或记入历史。 */
export async function probeText(cfg, timeout) {
	const started = Date.now();
	const finish = error => ({ ok: !error, model: cfg.model, ms: Math.max(0, Date.now() - started), ...(error && { error }) });
	const body = Object.fromEntries(Object.entries(cfg.body || {}).filter(([key]) => TUNING.has(key)));
	const request = buildRequest({ ...cfg, body }, "请简短回答。", [{ role: "user", parts: [{ type: "text", text: PING }] }]);
	let response;
	try {
		response = await fetch({ ...request, method: "POST", timeout, ...(cfg.policy && { policy: cfg.policy }) });
	} catch (error) {
		return finish(/time[ -]?out|timed out|\u8d85\u65f6|-1001/i.test(failureText(error)) ? "请求超时" : "连接失败，请检查网络或地址");
	}
	const status = response?.status;
	if (!Number.isInteger(status) || status < 100 || status > 599) return finish("未收到有效响应");
	const raw = typeof response.body === "string" ? response.body : "";
	if (status < 200 || status >= 300) {
		const websocket = status === 400 && /websocket/i.test(raw);
		return finish("HTTP " + status + " · " + (websocket ? "当前接口不支持实时模型" : HTTP_REASONS[status] || (status >= 500 ? "上游服务异常" : "请求未通过")));
	}
	if (!raw.trim()) return finish("上游返回空响应");
	try {
		const { text } = parseResponse(status, raw);
		return finish(text.trim() ? "" : "未返回文本");
	} catch {
		return finish("上游报错或响应格式异常");
	}
}
