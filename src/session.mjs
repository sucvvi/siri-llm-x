import { Storage } from "./deps.mjs";
import { log } from "./log.mjs";
import { IMAGE_GONE } from "./siri.mjs";

/** 追问的请求里只有新的一句话，前文要自己记：回答之后把对话存下来，追问时按会话号取回 */
const KEY = "SiriLLMSessions";
/** 一段对话隔多久没有后续就忘掉（千问自己的会话十分钟过期，这里放宽一些） */
export const KEEP_MS = 60 * 60 * 1000;
/** 最多记几段对话；每段最多几条消息、几个字（存储是整块读写，不能让它一直长） */
export const KEEP_SESSIONS = 6;
export const KEEP_MESSAGES = 24;
export const KEEP_CHARS = 24_000;
/** 照片（base64）合计最多留几个字符：Surge 单个存储值最大 4MB，要给文字留足余量 */
export const KEEP_PHOTO_CHARS = 2_400_000;

/** 读出所有已存的对话 { 会话号: { t: 最后一次回答的时间, messages } }；没有或坏了都当作空 */
function readSessions() {
	const sessions = Storage.getItem(KEY, {});
	return sessions && typeof sessions === "object" && !Array.isArray(sessions) ? sessions : {};
}

/** 本地历史只能含本模块保存过的标准消息，否则放弃这段，避免一条坏记录让整个追问中断。 */
const usableHistory = messages =>
	Array.isArray(messages) &&
	messages.length > 0 &&
	messages.every(message =>
		["user", "assistant"].includes(message?.role) &&
		Array.isArray(message.parts) &&
		message.parts.length > 0 &&
		message.parts.every(part =>
			part?.type === "text" ? typeof part.text === "string" : part?.type === "image" && typeof part.mime === "string" && typeof part.data === "string",
		),
	);

const charsOf = messages => messages.reduce((sum, message) => sum + message.parts.reduce((count, part) => count + (part.text?.length ?? 0), 0), 0);

/** 太长就从最早的开始丢，并保证开头是用户说的话 */
function fit(messages) {
	let kept = messages.slice(-KEEP_MESSAGES);
	while (kept.length && (kept[0].role !== "user" || charsOf(kept) > KEEP_CHARS)) kept = kept.slice(1);
	return kept;
}

/**
 * 照片只留最新的：从最新的一段、最新的一条往回数，合计不超过 room 个字符；更早的和放不下的换成一句说明。
 * 各段对话合起来算，纯文字的对话不占额度。不修改入参。
 */
function thinPhotos(entries, room) {
	const thin = part => {
		if (part.type !== "image") return part;
		if (part.data.length > room) return { type: "text", text: IMAGE_GONE };
		room -= part.data.length;
		return part;
	};
	const thinMessages = messages => messages.reduceRight((kept, message) => [{ ...message, parts: message.parts.map(thin) }, ...kept], []);
	return entries.reduceRight((kept, [id, entry]) => [[id, { ...entry, messages: thinMessages(entry.messages) }], ...kept], []);
}

/** 写进本地存储；没写进去就抛错 */
function save(entries) {
	if (Storage.setItem(KEY, Object.fromEntries(entries)) === false) throw new Error("写入本地存储失败");
}

/**
 * 取回一段对话的前文。
 * @param {string} id 会话号
 * @param {number} [now] 现在的时间（毫秒），供测试注入
 * @returns {{role:string,parts:object[]}[]} 前文；没存过或已过期时是空数组
 */
export function recallConversation(id, now = Date.now()) {
	try {
		const entry = readSessions()[id];
		return usableHistory(entry?.messages) && now - entry.t < KEEP_MS ? entry.messages : [];
	} catch {
		// 前文读取失败时仍处理当前问题；不把底层错误（可能含前文）写进日志。
		log.warn("本地会话前文读取失败，继续处理当前问题。");
		return [];
	}
}

/**
 * 存下一段对话（到这次回答为止）。照片跟着存，追问时模型还要看；合计放不下的从最早的开始换成一句说明。
 * 太长的前文从最早的开始丢；只留最近的几段。
 * 这是尽力而为：存不下不影响本次回答，只是追问时模型看不到前文。
 * @param {string} id 会话号
 * @param {{role:string,parts:object[]}[]} messages 到这次回答为止的全部消息
 * @param {number} [now] 现在的时间（毫秒），供测试注入
 * @returns {boolean} 是否存成功
 */
export function rememberConversation(id, messages, now = Date.now()) {
	try {
		const kept = fit(messages);
		const others = Object.entries(readSessions()).filter(([key, entry]) => key !== id && now - entry?.t < KEEP_MS && usableHistory(entry.messages));
		if (kept.length) others.push([id, { t: now, messages: kept }]);
		const entries = others.slice(-KEEP_SESSIONS);
		try {
			save(thinPhotos(entries, KEEP_PHOTO_CHARS));
		} catch {
			// 带着照片存不进去：只存文字，追问时至少还有文字前文
			save(thinPhotos(entries, 0));
		}
		return true;
	} catch {
		log.warn("没能存下这段对话，追问时可能没有这轮前文。");
		return false;
	}
}
