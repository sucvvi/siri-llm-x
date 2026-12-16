/** 只检查已有解析结果，不读取原始正文、会话或图片文件，不验证图片内容。 */
export const hasUserPhoto = messages =>
	messages.some(message => message.role === "user" && message.parts.some(part => part.type === "image" && typeof part.data === "string" && !!part.data.trim()));

/** 记录与复制只使用固定枚举；缺字段的旧版请求不能当成「没收到图片」。 */
const IMAGE_STATES = ["missing", "not_sent", "unconfirmed", "submitted", "rejected"];
const IMAGE_SOURCES = ["request", "history"];
const FEATURES = ["chat", "compose", "vision"];
const SCRIPT_RELEASE = /^(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})\.(?:0|[1-9][0-9]{0,5})(?:-x\.[1-9][0-9]{0,5})?$/;

/**
 * 供用户手动复制的本地诊断。全量重建，不复制或展开任何记录字段。
 * 不包含原请求、模型/服务商名称、URL、会话号、图片、密钥、账号、原始错误。
 */
export function requestDiagnostic(entry) {
	const image = IMAGE_STATES.includes(entry.imageState) ? entry.imageState : "unknown";
	const time = Number.isSafeInteger(entry.t) && entry.t >= 1577836800000 && entry.t < 4102444800000
		? new Date(Math.floor(entry.t / 60000) * 60000).toISOString() : null;
	return {
		schema: 1,
		timeUTC: time,
		feature: FEATURES.includes(entry.feature) ? entry.feature : "unknown",
		result: entry.pass === true ? "passed" : entry.ok === true ? "success" : entry.ok === false ? "failure" : "unknown",
		image,
		imageSource: image !== "unknown" && image !== "missing" && IMAGE_SOURCES.includes(entry.imageSource) ? entry.imageSource : null,
		scriptVersion: typeof entry.scriptVersion === "string" && entry.scriptVersion.length <= 28 && SCRIPT_RELEASE.test(entry.scriptVersion) ? entry.scriptVersion : null,
		durationMs: Number.isSafeInteger(entry.ms) && entry.ms >= 0 && entry.ms <= 180000 ? entry.ms : null,
	};
}
