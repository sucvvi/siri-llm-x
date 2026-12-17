// 只把本次服务端回执变成短标签和可显示的出处；不保存搜索词、推理、摘要或原始回执。
const LABELS = {
	searched: "已搜索",
	partial: "已搜索，部分失败",
	not_used: "本次未调用",
	failed: "搜索失败，回答未经联网核实",
	unconfirmed: "未确认是否搜索",
	error: "联网请求失败",
};
export const searchLabel = status => Object.hasOwn(LABELS, status) ? LABELS[status] : "";

const MARK = "\n\n〔DeepSeek 联网搜索：";
const lines = input => Array.isArray(input) ? input : [];

// 仅展示无认证信息的公开 HTTPS 链接。不跟随、解包、下载或请求任何检索出的 URL。
// 使用保守的 ASCII 子集，不依赖部分脚本宿主缺失的 WHATWG URL。放弃含签名、查询串和片段的链接。
function safeLink(url, key) {
	if (typeof url !== "string" || url.length > 280 || (key?.length >= 8 && url.includes(key))) return false;
	const match = /^https:\/\/([a-z0-9.-]+)(\/[a-z0-9_./~%-]*)?$/i.exec(url);
	if (!match || match[0] !== url || match[1].length > 253) return false;
	const host = match[1].toLowerCase();
	if (!/\.[a-z]{2,63}$/.test(host) || /\.(?:localhost|local|internal|intranet|home|lan|invalid|onion)$/.test(host)) return false;
	if (host.split(".").some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part) || part.startsWith("xn--"))) return false;
	if (/%(?![89a-f][0-9a-f])|(?:^|[./_-])(?:token|secret|api[-_]?key|password|bearer|signature|auth|sk)(?:[./_-]|$)/i.test(url)) return false;
	try {
		const decoded = decodeURIComponent(url);
		return !/[\s\u0080-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(decoded);
	} catch {
		return false;
	}
}

/** DeepSeek Chat Completions: 只信任结构化调用状态。同一条回答的有效标注必须精确匹配成功的来源。 */
export function searchResult(message, key, usage) {
	const sources = new Set();
	let completed = false, failed = false;
	let unknown = Number(usage?.server_tool_use?.tool_search) > 0 || (message.server_tool_calls != null && !Array.isArray(message.server_tool_calls));
	for (const step of lines(message.server_tool_calls)) {
		if (!Array.isArray(step?.calls) || !step.calls.length) unknown = true;
		for (const call of lines(step?.calls)) {
			if (call?.type !== "deepseek_web_search" || call.kind !== "search" || call.action?.type !== "search") {
				unknown = true;
				continue;
			}
			if (call.status === "failed") failed = true;
			else if (call.status === "completed" && !call.error) {
				completed = true;
				for (const item of lines(call.sources)) {
					if (item?.type === "url" && safeLink(item.url, key)) sources.add(item.url);
				}
			} else unknown = true;
		}
	}
	const urls = [];
	const length = typeof message.content === "string" ? Array.from(message.content).length : 0;
	for (const item of lines(message.annotations)) {
		if (item?.type === "url_citation") addSource(urls, sources, item.url_citation, length);
		if (urls.length === 3) break;
	}
	return { status: searchStatus(completed, failed, unknown || lines(message.annotations).length), urls };
}

const searchStatus = (completed, failed, unknown) =>
	completed ? failed ? "partial" : "searched" : failed ? "failed" : unknown ? "unconfirmed" : "not_used";

// 引用位置以各自文本块内的 Unicode 码点为单位，不允许跨块借长度。
function addSource(urls, sources, ref, length) {
	if (!sources.has(ref?.url) || urls.includes(ref.url)) return;
	if (!Number.isInteger(ref.start_index) || !Number.isInteger(ref.end_index) || ref.start_index < 0 || ref.end_index <= ref.start_index || ref.end_index > length) return;
	urls.push(ref.url);
}

/** Pro Responses 的调用与消息并列，来源在 action，标注则平铺在回答正文的每个 output_text 内。 */
export function responseSearchResult(output, parts, key, usage) {
	const sources = new Set();
	let completed = false, failed = false;
	let unknown = Number(usage?.server_tool_use?.tool_search) > 0;
	for (const call of lines(output)) {
		if (call?.type !== "web_search_call") continue;
		if (call.status === "failed" || call.error?.code === "unavailable") {
			failed = true;
		} else if (call.status === "completed" && !call.error && call.action?.type === "search" &&
			(call.kind == null || call.kind === "search" || call.kind === "deep_search")) {
			completed = true;
			for (const item of lines(call.action.sources)) {
				if (item?.type === "url" && safeLink(item.url, key)) sources.add(item.url);
			}
		} else unknown = true;
	}
	const urls = [];
	for (const part of lines(parts)) {
		if (urls.length === 3) break;
		const length = typeof part?.text === "string" ? Array.from(part.text).length : 0;
		for (const item of lines(part?.annotations)) {
			unknown = true;
			if (item?.type === "url_citation") addSource(urls, sources, item, length);
			if (urls.length === 3) break;
		}
	}
	return { status: searchStatus(completed, failed, unknown), urls };
}

/** 只在给 Siri 的显示正文中追加，避免将上次搜索状态、引用误发给下一次请求。 */
export const searchFooter = ({ status, urls }) =>
	MARK + searchLabel(status) + "〕" + urls.map((url, i) => "\n来源 " + (i + 1) + "：" + url).join("");

/** Siri 有时会自行回传完整历史；同时兼容它只回传会话号的情况。仅清除模块生成的精确尾注。 */
export function stripSearchFooter(text) {
	const at = text.lastIndexOf(MARK);
	if (at < 0) return text;
	const [headline, ...rows] = text.slice(at + MARK.length).split("\n");
	if (!Object.values(LABELS).some(label => headline === label + "〕") || rows.length > 3) return text;
	if (!rows.every((row, i) => row.startsWith("来源 " + (i + 1) + "：") && safeLink(row.slice(5)))) return text;
	return text.slice(0, at);
}
