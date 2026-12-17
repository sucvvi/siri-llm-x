import { describeAccount } from "./account.mjs";
import { ARGUMENTS } from "./arguments.mjs";
import { cachedBalance, getBalance, supportsBalance } from "./balance.mjs";
import { bytesToBase64 } from "./bytes.mjs";
import { DEFAULT_COMPOSE_PROMPT } from "./compose.mjs";
import { TIMEOUT, defaultSystemPrompt, maskKey, parseArgument, resolveConfig, resolveImageConfig } from "./config.mjs";
import { USER_AGENT } from "./constants.mjs";
import { CUSTOM_FIELDS, FORMATS, MAX_CUSTOM, TEMPLATES, customBodyError, customName, parseCustomName, parseIds, parseProviderId, readCustom } from "./custom.mjs";
import { describeFeatures } from "./features.mjs";
import { generateImage, inspectImage } from "./image.mjs";
import { failureText } from "./llm.mjs";
import { isChatModel, listModels } from "./models.mjs";
import { probeText } from "./model-probe.mjs";
import { describeEntry, describeTest } from "./panel.mjs";
import { DEFAULT_PROVIDER, PROVIDERS, resolveProviderName } from "./providers.mjs";
import { SAVE_FAILURE, clearSettings, loadArgs, readSettings, saveSettings } from "./settings.mjs";
import { isSettingName, normalizeValues } from "./settings-rules.mjs";
import { readState, recordTest, resetStats } from "./state.mjs";
import { testModel } from "./test-model.mjs";
import { SCRIPT_VERSION } from "./version.mjs";
import { DEFAULT_VISION_PROMPT } from "./vision.mjs";

/**
 * 设置面板的后端接口。每个操作是一个函数：收到一份 JSON，返回一份 JSON。
 * 面板里改了还没保存的值（草稿）会随「测试」「列出模型」一起提交，盖在已保存的设置上使用，
 * 所以可以先试、试好了再保存。密钥只进不出：接口永远不会把已保存的密钥发回面板。
 */

/** 各个操作最多等多少秒。浏览器等不到数据超过一分钟就会放弃，所以都要比 60 小 */
const WAIT = { test: 50, models: 15, draw: 55, balance: 8 };
const DRAW_PROMPT = "a baby penguin on an ice floe, flat illustration";

/** 请求有问题（令牌不对、内容不合规矩）。message 直接给用户看，status 是 HTTP 状态码 */
export class ApiError extends Error {
	constructor(message, status = 400) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

/**
 * 配置错误的说明里带着模块参数名，如「Grok 的密钥（GrokKey）没填」。在面板里这个括号没用，去掉。
 * 括号用 Unicode 转义写，保证打包后的脚本全是 ASCII。
 * @param {string} text 错误说明
 * @returns {string} 去掉括号里参数名的说明
 */
const plain = text => text.replace(/\uff08[A-Za-z]+\uff09/g, "");

/** 每个参数的默认值（来自模块参数表） */
const DEFAULTS = Object.fromEntries(ARGUMENTS.map(({ name, value }) => [name, value]));
/** 存密钥的那些参数：值不会出现在任何响应里 */
const SECRET_NAMES = new Set(Object.values(PROVIDERS).map(({ arg }) => `${arg}Key`));

/**
 * 给前端用的服务商清单。
 * @returns {{id:string,label:string,arg:string,model:string,relay:boolean,balance:boolean,image:{model:string}|null}[]} 服务商
 */
const describeProviders = () =>
	Object.entries(PROVIDERS).map(([id, { label, arg, model, image }]) => ({ id, label, arg, model, relay: id === "relay", balance: supportsBalance({ provider: id }), image: image ? { model: image.model } : null }));

/**
 * 把配置的结果整理成给前端看的一小段（不含密钥）。
 * @param {object} cfg resolveConfig 的结果
 * @param {object|null} image resolveImageConfig 的结果（对话配置不完整时 cfg 里没有它，所以单独传）
 * @returns {{ok:boolean,error?:string,label?:string,model?:string,image:null|{ok:boolean,label?:string,model?:string,error?:string}}} 概况
 */
function summarize(cfg, image) {
	return {
		ok: cfg.ok,
		...(cfg.ok ? {} : { error: plain(cfg.error) }),
		label: cfg.label,
		model: cfg.model,
		image: image === null ? null : image.ok ? { ok: true, label: image.label, model: image.model } : { ok: false, error: plain(image.error) },
	};
}

/**
 * 面板需要的全部信息：当前生效的设置（密钥只给遮蔽后的样子）、服务商清单、内置提示词、运行状态。
 * @returns {object} 一份 JSON
 */
export function buildView() {
	const args = loadArgs();
	const cfg = resolveConfig(args);
	const features = describeFeatures(args);
	const state = readState();
	const values = {};
	const secrets = {};
	for (const { name, value } of ARGUMENTS) {
		if (SECRET_NAMES.has(name)) {
			const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
			// 只给前端「有没有填」和遮住的样子；太短的密钥连遮住的样子也不给
			secrets[name] = key ? { hint: key.length > 12 ? maskKey(key) : "" } : null;
		} else {
			values[name] = args[name] ?? value;
		}
	}
	// 别名和大小写规范成面板里下拉选项的写法
	values.Provider = resolveProviderName(args.Provider || DEFAULT_PROVIDER) ?? values.Provider;
	values.ImageProvider = resolveProviderName(args.ImageProvider ?? "") ?? values.ImageProvider;
	const format = String(values.RelayFormat ?? "").toLowerCase();
	values.RelayFormat = format === "claude" ? "anthropic" : format || "openai";
	// 按各项实际默认值规范成 1 / 0
	for (const item of features) values[item.arg] = item.enabled ? "1" : "0";
	// 自定义服务商：编号清单和每一份的设置；密钥和上面一样，只给「有没有填」和遮住的样子
	const customIds = parseIds(args.CustomIds);
	values.CustomIds = customIds.join(",");
	for (const id of customIds) {
		for (const field of CUSTOM_FIELDS) {
			const name = customName(id, field);
			if (field === "Key") {
				const key = (args[name] ?? "").replace(/^Bearer\s+/i, "");
				secrets[name] = key ? { hint: key.length > 12 ? maskKey(key) : "" } : null;
			} else values[name] = args[name] ?? "";
		}
	}

	const balance = cfg.ok ? cachedBalance(cfg) : undefined;
	const test = state.test?.provider === cfg.provider && state.test?.model === cfg.model ? state.test : null;
	const records = Array.isArray(state.history) ? state.history : [];
	const finished = records.filter(entry => entry.ok === true && typeof entry.ms === "number");
	const total = (state.ok ?? 0) + (state.fail ?? 0);
	const stats = {
		ok: state.ok ?? 0,
		fail: state.fail ?? 0,
		passed: state.passed ?? 0,
		total,
		rate: total ? Math.round(((state.ok ?? 0) / total) * 100) : null,
		average: finished.length ? `${(finished.reduce((sum, entry) => sum + entry.ms, 0) / finished.length / 1000).toFixed(1)} 秒` : "",
	};
	return {
		ok: true,
		version: SCRIPT_VERSION,
		values,
		secrets,
		saved: Object.keys(readSettings()),
		providers: describeProviders(),
		builtin: { plain: defaultSystemPrompt(false), draw: defaultSystemPrompt(true), compose: DEFAULT_COMPOSE_PROMPT, vision: DEFAULT_VISION_PROMPT },
		limits: { timeout: TIMEOUT, custom: MAX_CUSTOM },
		defaults: { userAgent: USER_AGENT },
		formats: FORMATS,
		customFields: CUSTOM_FIELDS,
		templates: TEMPLATES,
		features,
		stats,
		history: records.map(describeEntry),
		config: summarize(cfg, resolveImageConfig(args)),
		status: {
			test: test ? describeTest(test) : "",
			testOk: test ? test.ok : null,
			balance: balance ?? null,
			balanceSupported: cfg.ok && supportsBalance(cfg),
			accountName: describeAccount(cfg, balance),
		},
	};
}

/**
 * 把面板里还没保存的修改盖在当前设置上，得到「现在保存会是什么样」的参数。
 * @param {unknown} values 草稿：名称 → 用户填的文字
 * @returns {Record<string, string>} 参数
 * @throws {ApiError} 草稿里有不合规矩的值时
 */
function draftArgs(values) {
	const { values: clean, errors } = normalizeValues(values ?? {});
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	return { ...loadArgs(), ...clean };
}

/**
 * 列模型之前，给「必填但还没填的模型名」补一个占位。自建中转没有默认模型名，
 * 不补的话，用户想先看看有哪些模型再选，却被「模型名称没填」挡住了。
 * @param {Record<string, string>} args 参数
 * @returns {Record<string, string>} 补了占位的参数
 */
function withPlaceholderModels(args) {
	const patch = {};
	const chat = resolveProviderName(args.Provider || DEFAULT_PROVIDER);
	const customId = chat && parseProviderId(chat);
	if (customId) {
		if (!args[customName(customId, "Model")]) patch[customName(customId, "Model")] = "-";
	} else if (chat && !PROVIDERS[chat].model && !args[`${PROVIDERS[chat].arg}Model`]) patch[`${PROVIDERS[chat].arg}Model`] = "-";
	// 模型列表请求不使用绘图模型名，旧的失效名称（如 Imagen）不能阻止用户重选。
	// 仅用于列模型，不改存储；服务商、接口和密钥仍按原规则检查。
	patch.ImageModel = "-";
	return { ...args, ...patch };
}

/**
 * 保存设置。
 * @param {{set?:Record<string,string>,remove?:string[]}} body set 是改过的项；remove 是要删掉的项（删掉后这一项重新用模块参数）
 * @returns {object} 保存后的面板信息
 * @throws {ApiError} 有不合规矩的值时（一项都不保存）
 */
function save({ set = {}, remove = [] }) {
	const { values, errors } = normalizeValues(set);
	if (errors.length > 0) throw new ApiError(errors.map(item => item.error).join("\n"));
	if (!Array.isArray(remove) || remove.some(name => !isSettingName(name))) throw new ApiError("要恢复的设置项不对。");
	validateCustomBodyChanges(values, remove);
	return updateSettings(() => saveSettings({ set: values, remove }));
}

/** 按保存后的接口格式验证刚编辑的高级字段。保留未碰过的旧配置，方便用户逐项修复。 */
function validateCustomBodyChanges(values, remove) {
	const names = new Set([...Object.keys(values), ...remove]);
	const ids = new Set();
	for (const name of names) {
		const field = parseCustomName(name);
		if (field && (field.field === "Format" || field.field === "Body")) ids.add(field.id);
	}
	if (!ids.size && !names.has("Provider")) return;
	let settings;
	try {
		settings = { ...readSettings(), ...values };
	} catch {
		throw new ApiError(SAVE_FAILURE, 500);
	}
	for (const name of remove) delete settings[name];
	const args = { ...parseArgument(globalThis.$argument), ...settings };
	const chosen = names.has("Provider") && parseProviderId(args.Provider);
	if (chosen) ids.add(chosen);
	for (const id of ids) {
		const profile = readCustom(args, id);
		if (!profile.exists) continue;
		const conflict = customBodyError(profile.format, profile.body);
		if (conflict) throw new ApiError(conflict);
	}
}

/** 将存储问题作为可重试的面板错误返回，不把可能含敏感设置的底层异常发给页面。 */
function updateSettings(change) {
	try {
		change();
	} catch {
		throw new ApiError(SAVE_FAILURE, 500);
	}
	return buildView();
}

/**
 * 用草稿里的设置问模型一句话，并记下结果（Surge 里的面板也会显示）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是要问的话，不填就问 pong
 * @returns {Promise<object>} { ok, label, model, ms, reply | error }
 */
async function test({ values, prompt }) {
	const cfg = resolveConfig(draftArgs(values));
	if (!cfg.ok) return { ok: false, error: plain(cfg.error) };
	const text = typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "";
	const { reply, ...result } = await testModel(cfg, { ...(text && { text }), timeout: Math.min(cfg.timeout, WAIT.test) });
	recordTest(result);
	return { ok: result.ok, label: cfg.label, model: cfg.model, ms: result.ms, ...(result.ok ? { reply } : { error: result.error }) };
}

/** 只在本次请求的副本中替换模型；不保存、不覆盖当前模型的最近测试和统计。 */
async function probe({ values, model, target = "chat" }) {
	if (target !== "chat" || typeof model !== "string" || !model || !isChatModel(model)) throw new ApiError("请选择对话模型进行文本测试。");
	const args = draftArgs(values);
	const provider = resolveProviderName(args.Provider || DEFAULT_PROVIDER);
	if (!provider) throw new ApiError("请先选择服务商。");
	const id = parseProviderId(provider);
	const field = id ? customName(id, "Model") : `${PROVIDERS[provider].arg}Model`;
	// 与保存时使用同一套校验。空白、超长等异常名称不能回落到默认模型。
	const candidate = normalizeValues({ [field]: model });
	if (candidate.errors.length || candidate.values[field] !== model) throw new ApiError("模型名称无效，不能进行测试。");
	// 先替换、再 resolve，保留真正属于这个型号的厂商特定参数。
	const cfg = resolveConfig({ ...args, [field]: model, ImageProvider: "", SystemPrompt: "" });
	if (!cfg.ok) return { ok: false, model, error: plain(cfg.error) };
	return probeText(cfg, Math.min(cfg.timeout, WAIT.test));
}

/**
 * 向服务商要模型列表，让面板里可以直接选。
 * @param {{values?:object,target?:"chat"|"image"}} body values 是草稿；target 是给对话还是给绘图选
 * @returns {Promise<object>} { ok, models, hidden } 或 { ok: false, error }。选对话模型时，名字看起来不是对话的（嵌入、语音、画图……）放在 hidden 里，其余在 models 里；选绘图模型时全在 models 里
 */
async function models({ values, target }) {
	const args = withPlaceholderModels(draftArgs(values));
	let source;
	if (target === "image") {
		const image = resolveImageConfig(args);
		if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
		if (!image.ok) return { ok: false, error: plain(image.error) };
		// 画图接口是 OpenAI 风格的，列模型也用 OpenAI 的写法
		source = { ...image, format: "openai", ...(args.Policy && { policy: args.Policy }) };
	} else {
		source = resolveConfig(args);
		if (!source.ok) return { ok: false, error: plain(source.error) };
	}
	try {
		const all = await listModels(source, { timeout: WAIT.models });
		return target === "image" ? { ok: true, models: all, hidden: [] } : { ok: true, models: all.filter(isChatModel), hidden: all.filter(id => !isChatModel(id)) };
	} catch (error) {
		return { ok: false, error: failureText(error) };
	}
}

/**
 * 用草稿里的设置画一张图（测试绘图）。
 * @param {{values?:object,prompt?:string}} body values 是草稿；prompt 是画图的描述，不填就画一只小企鹅
 * @returns {Promise<object>} { ok, label, model, ms, mime, width, height, size, b64 | error }
 */
async function draw({ values, prompt }) {
	const args = draftArgs(values);
	const image = resolveImageConfig(args);
	if (!image) return { ok: false, error: "还没有选绘图的服务商。" };
	if (!image.ok) return { ok: false, error: plain(image.error) };
	const text = (typeof prompt === "string" ? prompt.trim().slice(0, 2000) : "") || DRAW_PROMPT;
	const started = Date.now();
	const base = { label: image.label, model: image.model };
	try {
		const bytes = await generateImage(image, text, { timeout: WAIT.draw, ...(args.Policy && { policy: args.Policy }) });
		// 和 Siri 里画图走同样的检查，面板上能看到的才是真正能用的
		const info = inspectImage(bytes);
		return { ok: true, ...base, ms: Date.now() - started, mime: info.mime, width: info.width, height: info.height, size: bytes.length, b64: bytesToBase64(bytes) };
	} catch (error) {
		return { ok: false, ...base, ms: Date.now() - started, error: failureText(error) };
	}
}

/**
 * 重新查一次余额（忽略缓存）。
 * @returns {Promise<{ok:true,balance:string|null,accountName?:string}>} balance 为 null 表示这家查不了或没查到
 */
async function balance() {
	const cfg = resolveConfig(loadArgs());
	if (!cfg.ok || !supportsBalance(cfg)) return { ok: true, balance: null };
	const text = await getBalance(cfg, { force: true, timeout: WAIT.balance });
	return { ok: true, balance: text ?? null, accountName: describeAccount(cfg, text) };
}

const ACTIONS = {
	state: () => buildView(),
	save,
	test,
	probe,
	models,
	draw,
	balance,
	/** 清掉面板里保存的设置，改回用模块参数（自定义服务商没有模块参数可退，保留） */
	reset: () => updateSettings(() => clearSettings({ keepCustom: true })),
	/** 清除累计次数、最近一次请求和测试结果 */
	"clear-stats": () => {
		resetStats();
		return buildView();
	},
};

/** 面板能调用的全部操作名 */
export const ACTION_NAMES = Object.freeze(Object.keys(ACTIONS));

/**
 * 处理一次面板接口请求。
 * @param {string} action 操作名，如 save
 * @param {string|undefined} rawBody 请求体（JSON 文本）
 * @returns {Promise<object>} 响应内容（JSON）
 * @throws {ApiError} 操作不存在、请求体不是 JSON、值不合规矩时
 */
export async function handleApi(action, rawBody) {
	const handler = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : undefined;
	if (!handler) throw new ApiError("没有这个操作。", 404);
	let body = {};
	if (rawBody) {
		try {
			body = JSON.parse(rawBody);
		} catch {
			throw new ApiError("提交的内容不是 JSON。");
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError("提交的内容格式不对。");
	}
	return handler(body);
}
