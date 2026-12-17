import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { resolveConfig } from "../src/config.mjs";
import { run } from "../src/main.mjs";
import { canSearch, textOnlyInput } from "../src/native-search.mjs";
import { searchFooter, searchResult, stripSearchFooter } from "../src/search-result.mjs";
import { readSettings } from "../src/settings.mjs";
import { parseSiriRequest } from "../src/siri.mjs";
import { buildView, handleApi } from "../src/web-api.mjs";
import { argString, composeBody, joinDeltas, parseFrames, siriBody, stubHttp, visionBody } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";

const base = { Provider: "deepseek", DeepSeekKey: "fake-secret-ds-00000", DeepSeekModel: "deepseek-flash" };
const on = { ...base, EnableWebSearch: "1" };
const text = { type: "text", text: "帮我查一下最新消息" };
const image = { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJDRA==" } };
const source = "https://example.org/news";
const cite = (url, start_index = 0, end_index = 3) => ({ type: "url_citation", url_citation: { url, start_index, end_index, title: "不可透传" } });
const call = (status, urls = [source]) => ({
	type: "deepseek_web_search", kind: "search", action: { type: "search", queries: ["秘密检索词"] }, status,
	sources: urls.map(url => ({ type: "url", url, title: "来源标题", snippet: "内部摘要", site_icon: "https://example.org/icon" })),
});
const model = (calls = [call("completed")], urls = [source]) => ({
	role: "assistant", content: "🌏新闻", reasoning_content: "隐藏推理", server_tool_calls: [{ index: 0, calls }], annotations: urls.map(url => cite(url)),
});
const response = (message = model()) => ({ choices: [{ finish_reason: "stop", message }] });
const mock = (t, payload = response(), status = 200) => stubHttp(t, "post", (options, cb) => {
	cb(null, { status, headers: {} }, typeof payload === "string" ? payload : JSON.stringify(payload));
});
async function trigger(args = on, body = siriBody([text]), url, headers) {
	surge.done.length = 0;
	setInput({ argument: argString(args), body, url, headers });
	await run();
	assert.deepEqual(surge.blocked, []);
	assert.equal(surge.done.length, 1);
	const out = surge.done[0];
	if (!out.response) return { out };
	const frames = parseFrames(out.response.body);
	return { out, frames, ...joinDeltas(frames) };
}

test("主模型搜索：默认关闭；仅显式打开后为相同官方模型声明可选工具，不加 URL 阅读、强制调用或额外提示词", async t => {
	surge.reset();
	const calls = mock(t, response({ content: "正文" }));
	for (const value of [undefined, "0", "junk", "1"]) {
		const args = { ...base, SystemPrompt: "保留提示词", Policy: "MyPolicy", ...(value && { EnableWebSearch: value }) };
		const result = await trigger(args);
		const req = calls.at(-1);
		const body = JSON.parse(req.body);
		assert.equal(req.url, "https://api.deepseek.com/v1/chat/completions");
		assert.equal(req.headers.Authorization, "Bearer " + base.DeepSeekKey);
		assert.equal(req.policy, "MyPolicy");
		assert.deepEqual(body.messages, [{ role: "system", content: args.SystemPrompt }, { role: "user", content: text.text }]);
		assert.equal(body.model, base.DeepSeekModel);
		assert.deepEqual(body.thinking, { type: "disabled" });
		assert.equal(body.stream, false);
		assert.equal(body.tool_choice, undefined);
		if (value === "1") {
			assert.deepEqual(body.tools, [{ type: "deepseek_web_search" }]);
			assert.equal(req["auto-redirect"], false);
			assert.match(result.json.content, /本次未调用/);
		} else {
			assert.equal(body.tools, undefined);
			assert.equal(result.json.content, "正文");
		}
	}
	assert.equal(calls.length, 4);
});

test("主模型搜索：不把同名中转、其他型号、Gemini 和自定义服务改到 DeepSeek", async t => {
	surge.reset();
	const calls = mock(t, response());
	for (const [args, host, id, key] of [
		[{ ...on, Provider: "gemini", GeminiKey: "fake-google", GeminiModel: "gemini-4-hydrogen" }, "generativelanguage.googleapis.com", "gemini-4-hydrogen", "fake-google"],
		[{ ...on, Provider: "relay", RelayURL: "https://relay.example.org/v1", RelayModel: base.DeepSeekModel, RelayKey: "fake-relay" }, "relay.example.org", base.DeepSeekModel, "fake-relay"],
		[{ ...on, DeepSeekModel: "deepseek-v4-pro-beta" }, "api.deepseek.com", "deepseek-v4-pro-beta", base.DeepSeekKey],
		[{ ...on, Provider: "custom:mine", CustomIds: "mine", Custom_mine_Name: "DeepSeek", Custom_mine_URL: "https://api.deepseek.com/v1", Custom_mine_Model: base.DeepSeekModel, Custom_mine_Key: "fake-custom" }, "api.deepseek.com", base.DeepSeekModel, "fake-custom"],
	]) {
		const answer = await trigger(args);
		assert.equal(answer.json.content, "🌏新闻");
		const req = calls.at(-1);
		assert.equal(new URL(req.url).host, host);
		assert.equal(req.headers.Authorization, "Bearer " + key);
		assert.equal(JSON.parse(req.body).model, id);
		assert.equal(JSON.parse(req.body).tools, undefined);
	}
	assert.equal(calls.length, 4);
});

test("主模型搜索：显式协议白名单，拒绝工具冲突、未知参数、仿冒域名及带图历史", () => {
	const cfg = resolveConfig(on);
	const messages = parseSiriRequest(siriBody([text]));
	assert.equal(canSearch(cfg, messages), true);
	for (const variation of [{ thirdParty: true }, { model: "deepseek-flash " }, { baseURL: "https://api.deepseek.com.example.org/v1" }, { format: "azure" }, { provider: "relay" }, { image: { ok: false } }]) {
		assert.equal(canSearch({ ...cfg, ...variation }, messages), false);
	}
	for (const field of ["web_search_options", "tools", "tool_choice", "response_format", "logprobs", "top_logprobs", "stream"]) {
		assert.equal(canSearch({ ...cfg, body: { ...cfg.body, [field]: "conflict" } }, messages), false);
	}
	for (const part of [image, { type: "text", text: "[图片：已过期]" }]) {
		assert.equal(canSearch(cfg, [{ role: "user", parts: [part] }, ...messages]), false);
	}
});

test("主模型搜索：混合附件、图片、识图、创作、绘图和原样放行均不启用", async t => {
	surge.reset();
	const calls = mock(t, response({ content: "答复" }));
	for (const body of [
		siriBody([text, image]), siriBody([text, { type: "image_url", image_url: { url: "https://example.org/i.jpg" } }]),
		siriBody([text, { type: "input_file", text: "文件" }]), { ...siriBody([text]), attachments: [{}] },
		{ ...siriBody([text]), tools: [{ type: "function" }] }, { input: [...siriBody([text]).input, { type: "tool" }] },
	]) {
		assert.equal(textOnlyInput(body), false);
		await trigger(on, body);
		assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
	}
	await trigger(on, visionBody([image]));
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
	await trigger(on, composeBody([text]));
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
	await trigger(on, siriBody([text]), undefined, { "User-Agent": "WritingTools (iPhone)" });
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
	await trigger({ ...on, ImageProvider: "openai", OpenAIKey: "fake-image" });
	assert.deepEqual(JSON.parse(calls.at(-1).body).tools.map(x => x.type), ["function"]);
	const total = calls.length;
	assert.deepEqual((await trigger({ ...on, EnableChat: "0" })).out, {});
	assert.equal(calls.length, total);
});

test("主模型搜索：即使前一轮的附件被常规解析忽略，也不启动后续追问的搜索", async t => {
	surge.reset();
	const calls = mock(t, response({ content: "答复" }));
	const first = await trigger(on, siriBody([text, { type: "input_file", id: "some-file" }]));
	const session = first.frames[0].data["session.created"].id;
	await trigger(on, siriBody([text]), "https://prod-yabuli.qianwen.com/v1/sessions/" + session + "/responses");
	assert.equal(calls.length, 2);
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
});

test("主模型搜索：只显示本次结构化搜索证据；带会话号或自行带完整前文都不回传搜索回执和引用", async t => {
	surge.reset();
	const calls = mock(t);
	const first = await trigger();
	const session = first.frames[0].data["session.created"].id;
	assert.match(first.json.content, /已搜索/);
	assert.ok(first.json.content.includes(source));
	assert.doesNotMatch(first.json.content, /不可透传|秘密检索词|来源标题|内部摘要|隐藏推理|secret-ds/);
	assert.equal(buildView().history[0].search, "已搜索");
	assert.doesNotMatch(JSON.stringify([...surge.store]), /example\.org|秘密检索词|来源标题|内部摘要|隐藏推理/);
	await trigger(on, siriBody([text]), "https://prod-yabuli.qianwen.com/v1/sessions/" + session + "/responses");
	const assistant = { type: "message", message: { role: "assistant", content: JSON.stringify(first.json) } };
	await trigger(on, { input: [...siriBody([text]).input, assistant, ...siriBody([text]).input] });
	assert.equal(calls.length, 3);
	for (const req of calls.slice(1)) {
		assert.deepEqual(JSON.parse(req.body).tools, [{ type: "deepseek_web_search" }]);
		assert.equal(JSON.parse(req.body).messages.find(row => row.role === "assistant").content, "🌏新闻");
		assert.doesNotMatch(req.body, /example\.org|秘密检索词|来源标题|内部摘要|隐藏推理|已搜索/);
	}
});

test("主模型搜索：完成、失败、部分失败、无搜索及无效回执明确分开，不能相信模型的口头声明", () => {
	assert.equal(searchResult({ content: "我已经搜索了" }).status, "not_used");
	assert.equal(searchResult({ content: "回复" }, "", { server_tool_use: { tool_search: 1 } }).status, "unconfirmed");
	assert.equal(searchResult({ annotations: [cite(source)] }).status, "unconfirmed");
	assert.deepEqual(searchResult(model([call("failed")])), { status: "failed", urls: [] });
	assert.equal(searchResult(model([call("completed"), call("failed")])).status, "partial");
	assert.equal(searchResult(model([call("completed", [])])).status, "searched");
	for (const changed of [{ type: "deepseek_read_url" }, { kind: "other" }, { action: { type: "open_page" } }, { status: "pending" }, { error: {} }]) {
		assert.deepEqual(searchResult(model([{ ...call("completed"), ...changed }])), { status: "unconfirmed", urls: [] });
	}
	const invalid = model();
	invalid.server_tool_calls = [null, {}, { calls: [null, "bad"] }];
	assert.deepEqual(searchResult(invalid), { status: "unconfirmed", urls: [] });
});

test("主模型搜索：安全 HTTPS、来源精确交集、Unicode 码点区间、去重与限数，不使用失效或恶意链接", () => {
	const bad = ["http://example.org", "https://user:pass@example.org", "https://example.org?a=1", "https://example.org/path?key=secret", "https://127.0.0.1/news", "https://home.local/news", "https://example.org/\n", "https://example.org/%0A", "https://example.org/<script>", "https://example.org/" + base.DeepSeekKey];
	const urls = [source, source, ...bad, ...["a", "b", "c"].map(path => "https://example.org/" + path)];
	const result = searchResult(model([call("completed", urls)], urls), base.DeepSeekKey);
	assert.deepEqual(result.urls, [source, "https://example.org/a", "https://example.org/b"]);
	assert.equal(stripSearchFooter("正文" + searchFooter(result)), "正文");
	assert.equal(stripSearchFooter("正文\n\n〔DeepSeek 联网搜索：模型自己说的〕"), "正文\n\n〔DeepSeek 联网搜索：模型自己说的〕");
	for (const ref of [cite(source, -1, 1), cite(source, 0, 4), cite(source, 0, 0), cite("https://missing.org"), { url_citation: cite(source).url_citation }]) {
		assert.deepEqual(searchResult({ ...model(), annotations: [ref] }).urls, []);
	}
});

test("主模型搜索：HTTP/无效响应/未声明函数都不回退、不重试且不回显用户密钥或上游错误", async t => {
	surge.reset();
	const data = [
		[200, JSON.stringify(response({ content: "echo " + base.DeepSeekKey }))], [503, base.DeepSeekKey], [400, "tools unsupported " + base.DeepSeekKey], [200, "html " + base.DeepSeekKey],
		[200, JSON.stringify({ error: { message: base.DeepSeekKey } })],
		[200, JSON.stringify(response({ content: "x", tool_calls: [{ function: { name: "generate_image", arguments: "{}" } }] }))],
	];
	const calls = stubHttp(t, "post", (_, cb, n) => {
		const [status, body] = data[n - 1] || [500, ""];
		cb(null, { status, headers: {} }, body);
	});
	for (let i = 0; i < data.length; i++) {
		const failed = await trigger();
		assert.match(failed.json.content, /请求失败/);
		assert.equal(calls.length, i + 1);
		assert.equal(buildView().history[0].search, "联网请求失败");
		assert.ok(!failed.json.content.includes(base.DeepSeekKey));
		assert.ok(!JSON.stringify([...surge.store]).includes(base.DeepSeekKey));
	}
});

test("主模型搜索：单个与批量连通性探测、普通连接测试不包含搜索工具", async t => {
	surge.reset();
	globalThis.$argument = argString(on);
	const calls = mock(t, response({ content: "pong" }));
	assert.equal((await handleApi("probe", JSON.stringify({ model: base.DeepSeekModel, values: {} }))).ok, true);
	await handleApi("test", JSON.stringify({ values: {} }));
	assert.equal(calls.length, 2);
	assert.ok(calls.every(req => !JSON.parse(req.body).tools));
});

test("主模型搜索：面板单次保存跨请求生效；模型草稿、Gemini 限制、绘图暂停、关闭状态实时刷新", async t => {
	const balance = stubHttp(t, "get", (_, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "5" }] })));
	const panel = await openPanel({ args: base });
	assert.ok(balance.every(req => req.url === "https://api.deepseek.com/user/balance"));
	assert.equal(panel.isOn("联网搜索"), false);
	assert.match(panel.section("联网搜索").textContent, /计费/);
	panel.toggle("联网搜索");
	assert.equal(panel.isOn("联网搜索"), true);
	assert.match(panel.value("联网搜索", "当前设置"), /按需搜索/);
	assert.equal(readSettings().EnableWebSearch, undefined);
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().EnableWebSearch, "1");
	const calls = mock(t, response({ content: "回复" }));
	await trigger(base);
	await trigger(base);
	assert.ok(calls.every(req => JSON.parse(req.body).tools[0].type === "deepseek_web_search"));
	panel.type(panel.input("对话模型", "模型"), "deepseek-v4-pro");
	assert.match(panel.value("联网搜索", "当前设置"), /V4 Pro 按需搜索/);
	panel.type(panel.input("对话模型", "模型"), "deepseek-other");
	assert.match(panel.value("联网搜索", "当前设置"), /暂不生效/);
	panel.choose(panel.select("对话模型", "服务商"), "gemini");
	assert.match(panel.section("联网搜索").textContent, /搜索建议/);
	panel.choose(panel.select("对话模型", "服务商"), "deepseek");
	panel.type(panel.input("对话模型", "模型"), base.DeepSeekModel);
	panel.choose(panel.select("绘图", "服务商"), "grok");
	assert.match(panel.section("联网搜索").textContent, /绘图优先/);
	panel.choose(panel.select("绘图", "服务商"), "");
	panel.toggle("联网搜索");
	panel.button("保存").click();
	await panel.settle();
	assert.equal(readSettings().EnableWebSearch, "0");
	await trigger(on);
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
});

const pro = { ...on, DeepSeekModel: "deepseek-v4-pro" };
const proSearch = (urls = [source]) => ({
	type: "web_search_call", status: "completed",
	action: { type: "search", queries: ["秘密检索词"], sources: urls.map(url => ({ type: "url", url, title: "来源标题", snippet: "内部摘要" })) },
});
const proCite = (url = source, start_index = 0, end_index = 3) => ({ type: "url_citation", url, start_index, end_index, title: "不可透传" });
const proText = (text = "🌏新闻", annotations = [proCite()]) => ({ type: "output_text", text, annotations });
const proMessage = (content = [proText()]) => ({ type: "message", role: "assistant", status: "completed", phase: "final_answer", content });
const proResponse = (output = [proSearch(), proMessage()]) => ({
	object: "response", model: pro.DeepSeekModel, status: "completed", store: false, error: null, incomplete_details: null, output,
});

test("V4 Pro：开关启用后仅向官方 Responses 发一次 web_search，保留密钥、策略、提示词、超时和输出上限", async t => {
	surge.reset();
	const calls = mock(t, proResponse());
	const result = await trigger({ ...pro, MaxTokens: "1234", Timeout: "22", SystemPrompt: "我的提示词", Policy: "MyPolicy" });
	assert.equal(calls.length, 1);
	const [req] = calls;
	assert.equal(req.url, "https://api.deepseek.com/responses");
	assert.equal(req.headers.Authorization, "Bearer " + pro.DeepSeekKey);
	assert.equal(req.policy, "MyPolicy");
	assert.ok(req.timeout > 0 && req.timeout <= 22);
	assert.equal(req["auto-redirect"], false);
	assert.deepEqual(JSON.parse(req.body), {
		model: pro.DeepSeekModel, stream: false, store: false, max_output_tokens: 1234,
		instructions: "我的提示词", input: [{ role: "user", content: [{ type: "input_text", text: text.text }] }],
		reasoning: { effort: "none" }, tools: [{ type: "web_search" }],
	});
	assert.equal(result.json.content, "🌏新闻\n\n〔DeepSeek 联网搜索：已搜索〕\n来源 1：" + source);
	assert.equal(buildView().history[0].search, "已搜索");
});

test("V4 Pro：未开启或非纯文字场景不声明搜索，视觉、写作、绘图、测试、附件历史保持原流程", async t => {
	surge.reset();
	const calls = mock(t, response({ content: "正常对话" }));
	await trigger({ ...base, DeepSeekModel: pro.DeepSeekModel });
	await trigger({ ...pro, EnableWebSearch: "0" });
	await trigger(pro, composeBody([text]));
	await trigger(pro, siriBody([text]), undefined, { "User-Agent": "WritingTools (Mac)" });
	await trigger(pro, siriBody([text, image]));
	const first = await trigger(pro, { ...siriBody([text]), attachments: [{ name: "attachment" }] });
	await trigger(pro, siriBody([text]), "https://prod-yabuli.qianwen.com/v1/sessions/" + first.frames[0].data["session.created"].id + "/responses");
	const before = calls.length;
	await trigger(pro, visionBody([image]));
	assert.equal(calls.length, before, "Pro 是纯文本模型，不能把识图请求发去搜索");
	globalThis.$argument = argString(pro);
	assert.equal((await handleApi("probe", JSON.stringify({ model: pro.DeepSeekModel, values: {} }))).ok, true);
	await handleApi("test", JSON.stringify({ values: {} }));
	assert.equal(calls.length, 9);
	assert.ok(calls.every(req => req.url === "https://api.deepseek.com/v1/chat/completions" && !JSON.parse(req.body).tools));
	await trigger({ ...pro, ImageProvider: "openai", OpenAIKey: "fake-image" });
	assert.deepEqual(JSON.parse(calls.at(-1).body).tools.map(tool => tool.type), ["function"]);
	await trigger({ ...pro, Provider: "relay", RelayURL: "https://relay.example.org/v1", RelayModel: pro.DeepSeekModel, RelayKey: "fake-relay" });
	assert.equal(calls.at(-1).url, "https://relay.example.org/v1/chat/completions");
	assert.equal(JSON.parse(calls.at(-1).body).tools, undefined);
});

test("V4 Pro：只交付最后一条正式回答；两种续聊都不保存或重发回执、检索词、附加来源、推理或中间说明", async t => {
	surge.reset();
	const calls = mock(t, proResponse([
		{ ...proMessage([proText("中间说明")]), phase: "commentary" },
		{ type: "reasoning", content: [{ type: "reasoning_text", text: "隐藏推理" }] }, proSearch(),
		proMessage([proText(), proText("动态", [])]),
	]));
	const first = await trigger(pro);
	assert.match(first.json.content, /^🌏新闻动态\n\n〔DeepSeek 联网搜索：已搜索〕/);
	assert.doesNotMatch(first.json.content, /中间说明|隐藏推理|不可透传|秘密检索词|来源标题|内部摘要/);
	const session = first.frames[0].data["session.created"].id;
	await trigger(pro, siriBody([text]), "https://prod-yabuli.qianwen.com/v1/sessions/" + session + "/responses");
	const assistant = { type: "message", message: { role: "assistant", content: JSON.stringify(first.json) } };
	await trigger(pro, { input: [...siriBody([text]).input, assistant, ...siriBody([text]).input] });
	assert.equal(calls.length, 3);
	for (const req of calls.slice(1)) {
		const body = JSON.parse(req.body);
		assert.deepEqual(body.input.map(item => item.role), ["user", "assistant", "user"]);
		assert.deepEqual(body.input[1].content, [{ type: "output_text", text: "🌏新闻动态" }]);
		assert.deepEqual(body.tools, [{ type: "web_search" }]);
		assert.doesNotMatch(req.body, /previous_response_id|example\.org|中间说明|隐藏推理|秘密检索词|来源标题|内部摘要|已搜索/);
	}
	assert.doesNotMatch(JSON.stringify([...surge.store]), /example\.org|中间说明|隐藏推理|秘密检索词|来源标题|内部摘要/);
});

test("V4 Pro：无调用、未知、搜索失败、部分失败均可区分，HTTP 200 的 unavailable 不等于已搜索", async t => {
	surge.reset();
	const plain = proMessage([proText("我搜过了", [])]);
	const failed = { type: "web_search_call", status: "failed", error: { code: "unavailable", message: pro.DeepSeekKey } };
	const samples = [
		[proResponse([plain]), "本次未调用"],
		[proResponse([proMessage()]), "未确认是否搜索"],
		[{ ...proResponse([plain]), usage: { server_tool_use: { tool_search: 1 } } }, "未确认是否搜索"],
		[proResponse([{ ...proSearch(), action: { type: "open_page", url: source } }, proMessage()]), "未确认是否搜索"],
		[proResponse([{ ...proSearch(), kind: "image_search" }, proMessage()]), "未确认是否搜索"],
		[proResponse([{ ...proSearch(), status: "searching" }, proMessage()]), "未确认是否搜索"],
		[proResponse([failed, proMessage()]), "搜索失败，回答未经联网核实"],
		[proResponse([{ ...proSearch(), error: failed.error }, proMessage()]), "搜索失败，回答未经联网核实"],
		[proResponse([failed, proSearch(), proMessage()]), "已搜索，部分失败"],
		[proResponse([{ ...proSearch([]), kind: "search" }, plain]), "已搜索"],
	];
	const calls = stubHttp(t, "post", (_, cb, i) => cb(null, { status: 200, headers: {} }, JSON.stringify(samples[i - 1][0])));
	for (const [, status] of samples) {
		const result = await trigger(pro);
		assert.equal(buildView().history[0].search, status);
		assert.ok(result.json.content.includes("〔DeepSeek 联网搜索：" + status + "〕"));
		assert.ok(!result.json.content.includes(pro.DeepSeekKey));
		if (status !== "已搜索，部分失败") assert.ok(!result.json.content.includes(source));
	}
	assert.equal(calls.length, samples.length);
});

test("V4 Pro：引用须与成功搜索来源精确匹配，逐文本块按码点检查范围，过滤私密 URL、去重并限三条", async t => {
	surge.reset();
	const links = ["https://example.org/a", "https://example.org/b", "https://example.org/c", "https://example.org/d"];
	const bad = ["https://example.org/?key=bad", "https://127.0.0.1/path", "https://example.org/" + pro.DeepSeekKey, "https://example.org/%0A", "http://example.org/news"];
	const blocked = "https://example.org/blocked";
	const calls = mock(t, proResponse([
		proSearch([source, ...bad, ...links]), { ...proSearch([blocked]), status: "failed" },
		proMessage([proText("🌏", [proCite(source, 0, 2)]), proText("新闻内容", [
			proCite(blocked), proCite(source + "/different"), proCite(source, -1, 2), proCite(source, 3, 3),
			...bad.map(url => proCite(url)), proCite(links[0]), ...links.map(url => proCite(url)),
		])]),
	]));
	const { json } = await trigger(pro);
	assert.equal(calls.length, 1);
	assert.equal(json.content, "🌏新闻内容\n\n〔DeepSeek 联网搜索：已搜索，部分失败〕\n来源 1：" + links[0] + "\n来源 2：" + links[1] + "\n来源 3：" + links[2]);
	assert.equal(stripSearchFooter(json.content), "🌏新闻内容");
});

test("V4 Pro：HTTP、超时、200 失败、截断、未知工具、错误角色和空回复都要脱敏并且不重试、不降级", async t => {
	surge.reset();
	const secret = pro.DeepSeekKey;
	const samples = [
		[503, secret], [400, secret], [302, secret], [0, secret], [200, "html " + secret],
		[200, { ...proResponse(), status: "failed", error: { code: "server_error", message: secret } }],
		[200, { ...proResponse(), status: "incomplete", incomplete_details: { reason: "content_filter" } }],
		[200, { ...proResponse(), status: "in_progress" }],
		[200, { ...proResponse(), error: { message: secret } }],
		[200, proResponse([proMessage([proText(secret)])])], [200, proResponse([proMessage([])])],
		[200, proResponse([{ ...proMessage(), role: "user" }])], [200, proResponse([{ ...proMessage(), status: "incomplete" }])],
		[200, proResponse([{ ...proMessage(), phase: "commentary" }])],
		[200, proResponse([{ type: "function_call", arguments: secret }, proMessage()])],
		[200, proResponse([{ type: "tool_search_call" }, proMessage()])],
		[200, proResponse([proSearch()])], [200, response()],
	];
	const calls = stubHttp(t, "post", (_, cb, i) => {
		const [status, body] = samples[i - 1] || [500, ""];
		if (!status) return cb("connection reset: " + secret);
		cb(null, { status, headers: {} }, typeof body === "string" ? body : JSON.stringify(body));
	});
	for (let i = 0; i < samples.length; i++) {
		const result = await trigger(pro);
		assert.equal(calls.length, i + 1);
		assert.match(result.json.content, /请求失败/);
		assert.ok(!result.json.content.includes(secret));
		assert.equal(buildView().history[0].search, "联网请求失败");
		assert.ok(!JSON.stringify([...surge.store]).includes(secret));
	}
	assert.ok(calls.every(req => req.url === "https://api.deepseek.com/responses"));
});
