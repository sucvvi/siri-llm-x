import { fetch } from "./deps.mjs";
import { buildRequest, stripThinking } from "./llm.mjs";
import { describeNow } from "./now.mjs";
import { responseSearchResult, searchFooter, searchResult } from "./search-result.mjs";

// 不能只看解析后的 parts：无法识别的附件、远程图片会被常规解析器略过。
const extraInput = obj => Object.keys(obj ?? {}).some(name => /^(?:attachments?|files?|images?|image_url|input_file|input_image|audio|tools?|tool_calls?|function_call|server_tool_calls)$/i.test(name) && obj[name] != null && (!Array.isArray(obj[name]) || obj[name].length));
export function textOnlyInput(body) {
	if (extraInput(body) || !Array.isArray(body?.input) || !body.input.length) return false;
	return body.input.every(item => {
		const m = item?.message;
		if (item?.type !== "message" || !["user", "assistant"].includes(m?.role) || extraInput(item) || extraInput(m)) return false;
		if (typeof m.content === "string") return !!m.content.trim();
		return Array.isArray(m.content) && m.content.length > 0 && m.content.every(p =>
			[undefined, "text", "input_text", "output_text"].includes(p?.type) && typeof p?.text === "string" && !extraInput(p));
	});
}

/** 严格限定在内置官方入口和已支持的准确型号。中转或同名自定义模型不能用这把开关。 */
export function canSearch(cfg, messages) {
	return cfg.webSearch === true && cfg.provider === "deepseek" && ["deepseek-flash", "deepseek-v4-pro"].includes(cfg.model) &&
		cfg.format === "openai" && cfg.baseURL === "https://api.deepseek.com/v1" && !cfg.thirdParty && !cfg.image &&
		cfg.body?.thinking?.type === "disabled" && Object.keys(cfg.body).every(name => name === "thinking") &&
		messages.at(-1)?.role === "user" && messages.every(message =>
			!message.noSearch && ["user", "assistant"].includes(message.role) && message.parts.length && message.parts.every(p =>
				p.type === "text" && typeof p.text === "string" && !!p.text.trim() && !p.text.startsWith("[图片：")));
}

/**
 * 不另选模型，不另配密钥。只有普通 Siri 纯文本对话会走这里；不发强制 tool_choice，
 * 不执行返回的函数，不自动重试可能已计费的请求，不读来源链接且不透传错误正文。
 * https://api-docs.deepseek.com/guides/web_tools/#chat-completions-api
 */
export async function searchChat(cfg, messages, timeout) {
	const bad = error => ({ ok: false, error, webSearchStatus: "error" });
	if (!canSearch(cfg, messages)) return bad("这次请求不符合主模型联网搜索条件。");
	const system = cfg.customPrompt.chat ? cfg.system : cfg.system + "\n\n" + describeNow(new Date());
	if (!Number.isFinite(timeout) || timeout < 1) return bad("本轮已超时，未发送联网请求。");
	// 官方 Pro 的 web_search 只用于 Responses，不和 Flash 的工具混用。
	// 对齐内置配置的禁用思考；buildRequest 保留同一密钥、用户提示词和输出上限，且不使用服务端历史。
	// https://api-docs.deepseek.com/guides/responses_api/
	const pro = cfg.model === "deepseek-v4-pro";
	const request = pro
		? buildRequest({ ...cfg, baseURL: "https://api.deepseek.com", format: "responses", body: { reasoning: { effort: "none" }, tools: [{ type: "web_search" }] } }, system, messages)
		: buildRequest({ ...cfg, body: { ...cfg.body, tools: [{ type: "deepseek_web_search" }] } }, system, messages);
	let response;
	try {
		response = await fetch({ ...request, method: "POST", timeout, "auto-redirect": false, redirection: false, ...(cfg.policy && { policy: cfg.policy }) });
	} catch {
		return bad("DeepSeek 联网请求失败或超时，未自动重试。");
	}
	const status = response?.status;
	if (!Number.isInteger(status) || status < 100 || status > 599) return bad("DeepSeek 联网请求未收到有效响应。");
	if (status < 200 || status >= 300) return bad("DeepSeek 联网请求失败（HTTP " + status + "），未自动重试。");
	let json;
	try {
		json = JSON.parse(response.body);
	} catch {
		return bad("DeepSeek 联网请求返回格式异常。");
	}
	if (pro) {
		// HTTP 200 也可能是生成失败或截断。只读最后一条正式回答，不把中间说明、推理或调用参数交给 Siri。
		if (json?.status !== "completed" || json.error || json.incomplete_details || !Array.isArray(json.output)) {
			return bad("DeepSeek 未返回完整回答，未自动重试。");
		}
		if (json.output.some(item => !["message", "reasoning", "web_search_call"].includes(item?.type))) {
			return bad("DeepSeek 返回了未声明的工具或未知内容。");
		}
		const final = json.output.filter(item => item.type === "message" && (!item.phase || item.phase === "final_answer")).at(-1);
		if (final?.role !== "assistant" || (final.status && final.status !== "completed") || final.error || !Array.isArray(final.content)) {
			return bad("DeepSeek 未返回有效的对话回答。");
		}
		const parts = final.content.filter(part => part?.type === "output_text" && typeof part.text === "string");
		const raw = parts.map(part => part.text).join("");
		return answer(raw, responseSearchResult(json.output, parts, cfg.key, json.usage));
	}
	const choice = json?.choices?.[0];
	const message = choice?.message;
	if (json?.error || !message || message.tool_calls?.length || message.function_call || (message.role && message.role !== "assistant")) return bad("DeepSeek 未返回有效的对话回答。");
	if (choice.finish_reason === "content_filter") return bad("DeepSeek 未提供可显示的回答。");
	return answer(message.content, searchResult(message, cfg.key, json.usage));

	function answer(raw, result) {
		const text = typeof raw === "string" ? stripThinking(raw).trim() : "";
		if (!text) return bad("DeepSeek 联网请求没有返回文字。");
		if (cfg.key?.length >= 8 && text.includes(cfg.key)) return bad("已拦截可能含密钥的异常回答。");
		if (text !== raw.trim()) result.urls = [];
		return { ok: true, kind: "text", text, displayText: text + searchFooter(result), webSearchStatus: result.status };
	}
}
