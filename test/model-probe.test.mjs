import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { handleApi } from "../src/web-api.mjs";
import { isChatModel } from "../src/models.mjs";
import { PING } from "../src/test-model.mjs";
import { openPanel } from "./panel-harness.mjs";
import { argString, startFakeProvider, stubHttp } from "./helpers.mjs";

const relay = { Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "current" };
const reset = (args = relay) => {
	surge.reset();
	globalThis.$argument = argString(args);
};
const probe = (model, values = {}, extra = {}) => handleApi("probe", JSON.stringify({ model, values, ...extra }));
const chatBody = (content = "pong") => ({ choices: [{ message: { content } }] });
const success = (options, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify(chatBody()));

test("列表测试：只发送候选模型和短文本，使用有效草稿；不改已保存配置、概览测试、请求或统计", async t => {
	const up = await startFakeProvider({ chat: () => ({ body: chatBody("不回传这一段模型回复") }) });
	t.after(() => up.close());
	reset({ Provider: "grok", GrokKey: "saved-official", SystemPrompt: "原提示词" });
	surge.store.set("SiriLLMSettings", JSON.stringify({ GrokModel: "current", RelayKey: "saved-relay" }));
	surge.store.set("SiriLLM", JSON.stringify({ ok: 99, test: { provider: "grok", model: "current", ok: true }, history: [{ kind: "text" }] }));
	const before = [...surge.store];
	const model = "vendor/gemini-4-hydrogen:preview";
	const values = { Provider: "relay", RelayURL: up.url + "/draft/v1", RelayModel: "not-selected", RelayKey: "new-relay", Policy: "TestPolicy", SystemPrompt: "私密提示词", Timeout: "110" };
	const result = await probe(model, values, { prompt: "不应转发这句话" });
	assert.deepEqual(result, { ok: true, model, ms: result.ms });
	assert.ok(Number.isFinite(result.ms) && result.ms >= 0);
	assert.equal(up.requests.length, 1);
	const [sent] = up.requests;
	assert.equal(sent.url, "/draft/v1/chat/completions");
	assert.equal(sent.headers.authorization, "Bearer new-relay");
	assert.equal(sent.body.model, model);
	assert.deepEqual(sent.body.messages, [{ role: "system", content: "请简短回答。" }, { role: "user", content: PING }]);
	assert.equal(surge.calls[0].timeout, 50);
	assert.equal(surge.calls[0].policy, "TestPolicy");
	assert.deepEqual([...surge.store], before);
});

test("列表测试：Gemini 复用保存的密钥；厂家参数随候选型号变化，未填模型的中转也能测", async t => {
	reset({ Provider: "gemini", GeminiModel: "other", Timeout: "13" });
	surge.store.set("SiriLLMSettings", JSON.stringify({ GeminiKey: "saved-gemini" }));
	const calls = stubHttp(t, "post", success);
	assert.equal((await probe("gemini-4-hydrogen")).ok, true);
	assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
	assert.equal(calls[0].headers.Authorization, "Bearer saved-gemini");
	assert.equal(calls[0].timeout, 13);
	assert.equal(JSON.parse(calls[0].body).model, "gemini-4-hydrogen");
	await probe("gpt-6-luna", { Provider: "openai", OpenAIKey: "fake", OpenAIModel: "other" });
	assert.equal(JSON.parse(calls[1].body).reasoning_effort, "none");
	await probe("gpt-6.2-sol", { Provider: "openai", OpenAIKey: "fake", OpenAIModel: "gpt-6-luna" });
	assert.equal(JSON.parse(calls[2].body).reasoning_effort, undefined);
	assert.equal((await probe("free", { ...relay, RelayModel: "" })).ok, true);
	assert.equal(JSON.parse(calls[3].body).model, "free");
});

test("列表测试：自定义服务商遵循 Responses、Claude 的格式、认证和选项，隔离历史与工具", async t => {
	reset();
	const calls = stubHttp(t, "post", success);
	const values = { Provider: "custom:xyz12", CustomIds: "xyz12", Custom_xyz12_URL: "https://fake.invalid/v1", Custom_xyz12_Key: "fake", Custom_xyz12_Headers: "X-Lane: test", Custom_xyz12_Model: "current", Custom_xyz12_Format: "responses", Custom_xyz12_Body: JSON.stringify({ temperature: 0.2, tools: [{ type: "web_search" }], store: true, previous_response_id: "private", n: 8 }) };
	assert.equal((await probe("res-test", values)).ok, true);
	let body = JSON.parse(calls[0].body);
	assert.equal(calls[0].url, "https://fake.invalid/v1/responses");
	assert.equal(calls[0].headers["X-Lane"], "test");
	assert.equal(body.model, "res-test");
	assert.equal(body.temperature, 0.2);
	assert.equal(body.input[0].content[0].text, PING);
	assert.equal(body.store, false);
	assert.equal(body.tools, undefined);
	assert.equal(body.n, undefined);
	assert.equal(body.previous_response_id, undefined);
	assert.equal((await probe("claude-test", { ...values, Custom_xyz12_Format: "anthropic" })).ok, true);
	body = JSON.parse(calls[1].body);
	assert.equal(calls[1].url, "https://fake.invalid/v1/messages");
	assert.equal(calls[1].headers["x-api-key"], "fake");
	assert.equal(body.model, "claude-test");
	assert.equal(body.messages[0].content[0].text, PING);
	assert.equal((await probe("forbidden", { ...values, Custom_xyz12_Body: '{"model":"other"}' })).ok, false);
	assert.equal(calls.length, 2);
});

test("列表测试：缺失、非法、非对话型号不发送，更不能测试默认模型冒充成功", async t => {
	reset();
	const calls = stubHttp(t, "post", success);
	for (const model of ["", undefined, null, 42, " a", "a b", "x\ny", "x".repeat(201), "text-embedding-3", "gpt-image-1", "gemini-live-audio", "gemini-3.5-flash-image", "veo-3.0-generate", "tts-1"]) {
		await assert.rejects(probe(model), error => error.status === 400);
	}
	assert.equal(isChatModel("vendor/gemini-4-carbon"), true);
	await assert.rejects(probe("candidate", {}, { target: "image" }), error => error.status === 400);
	assert.equal((await probe("candidate", { Provider: "gemini" })).ok, false);
	assert.equal(calls.length, 0);
});

test("列表测试：按 HTTP 分类，503、断连、超时不重试，错误正文和密钥不回显", async t => {
	reset();
	const sensitive = "private-secret";
	const cases = [[400, /实时模型/], [401, /密钥/], [403, /权限/], [404, /不存在/], [429, /限流/], [503, /暂不可用/], [504, /超时/], ["connection reset", /连接失败/], ["timed out", /超时/], ["请求超时", /超时/]];
	const calls = stubHttp(t, "post", (options, cb, count) => {
		const status = cases[count - 1][0];
		if (typeof status === "string") return cb(status + sensitive);
		cb(null, { status, headers: {} }, JSON.stringify({ error: { message: "WebSocket " + sensitive } }));
	});
	for (const [index, [status, reason]] of cases.entries()) {
		const result = await probe("candidate", { RelayKey: sensitive });
		assert.equal(result.ok, false);
		assert.ok(result.ms >= 0);
		assert.match(result.error, reason);
		if (typeof status === "number") assert.ok(result.error.includes("HTTP " + status));
		assert.ok(!JSON.stringify(result).includes(sensitive));
		assert.equal(calls.length, index + 1);
	}
});

test("列表测试：2xx 空包、无正文、HTML、上游错误都不是成功；兼容非空流式回复", async t => {
	reset();
	const replies = ["", "<html>proxy login</html>", '{"error":{"message":"private"}}', '{"choices":[]}', JSON.stringify(chatBody(" <think>hidden</think>  ")), "data: " + JSON.stringify(chatBody()) + "\n\ndata: [DONE]\n\n"];
	stubHttp(t, "post", (options, cb, count) => cb(null, { status: 200, headers: {} }, replies[count - 1]));
	for (const [index] of replies.entries()) {
		const result = await probe("m");
		assert.equal(result.ok, index === replies.length - 1);
		assert.doesNotMatch(JSON.stringify(result), /proxy login|private|hidden/);
	}
});

test("模型弹层：测试与选择分离，防连点、跨行并发，搜索保留结果；手动重测计数，不变更草稿", async t => {
	let attempts = 0;
	const up = await startFakeProvider({
		other: () => ({ body: ["model-b", "model-a", "gpt-image-1", "embedding-1"] }),
		chat: () => ++attempts === 1 ? { status: 503, body: "busy" } : { body: chatBody() },
	});
	t.after(() => up.close());
	const panel = await openPanel({ args: { ...relay, RelayURL: up.url + "/v1" } });
	panel.type(panel.input("对话模型", "模型"), "unsaved");
	panel.type(panel.input("对话模型", "密钥"), "fake-draft");
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	const buttons = () => panel.sheet().findAll(el => el.hasClass("probe"));
	const line = () => panel.sheet().querySelector(".probe-result").textContent;
	assert.equal(attempts, 0);
	assert.deepEqual(panel.sheetItems(), ["model-a", "model-b"]);
	assert.equal(buttons()[0].getAttribute("aria-label"), "测试 model-a");
	buttons()[0].click();
	assert.ok(buttons().every(btn => btn.disabled));
	buttons()[0].dispatch("click");
	buttons()[1].dispatch("click");
	await panel.settle();
	assert.equal(attempts, 1);
	assert.match(line(), /503/);
	assert.equal(up.requests.at(-1).body.model, "model-a");
	assert.equal(up.requests.at(-1).headers.authorization, "Bearer fake-draft");
	assert.equal(panel.calls.at(-1).headers["X-Siri-Token"], "abc123");
	const search = panel.sheet().querySelector("input");
	panel.type(search, "model-b");
	assert.equal(line(), "");
	panel.type(search, "");
	assert.match(line(), /503/);
	buttons()[0].click();
	await panel.settle();
	assert.match(line(), /已连通.*1\/2 次成功/);
	assert.equal(panel.input("对话模型", "模型").value, "unsaved");
	assert.equal(panel.barCount(), "2 项未保存");
	assert.equal(surge.store.size, 0);
	panel.sheet().querySelector(".link-row").click();
	assert.equal(buttons().length, 2, "隐藏的绘图和嵌入模型只可选择，不发文本探测");
	panel.button("model-b").click();
	assert.equal(panel.sheet(), null);
	assert.equal(panel.input("对话模型", "模型").value, "model-b");
	assert.equal(attempts, 2);
});

test("关闭再打开：旧请求完成前不并发，结束后旧结果不污染新列表；绘图选择器无探测", async t => {
	const up = await startFakeProvider({ other: () => ({ body: ["one", "two"] }) });
	t.after(() => up.close());
	let finish;
	stubHttp(t, "post", (options, cb) => { finish = () => success(options, cb); });
	const panel = await openPanel({ args: { ...relay, RelayURL: up.url + "/v1", ImageProvider: "relay", ImageModel: "art" } });
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	panel.sheet().querySelector(".probe").click();
	panel.button("取消").click();
	panel.cardButton("对话模型", "选择").click();
	for (let wait = 0; !panel.sheet().querySelector(".probe") && wait < 100; wait++) await new Promise(resolve => setTimeout(resolve, 5));
	assert.equal(panel.sheet().querySelector(".probe").disabled, true);
	finish();
	await panel.settle();
	assert.equal(panel.sheet().querySelector(".probe").disabled, false);
	assert.equal(panel.sheet().querySelector(".probe-result").textContent, "");
	panel.button("取消").click();
	panel.cardButton("绘图", "选择").click();
	await panel.settle();
	assert.equal(panel.sheet().querySelector(".probe"), null);
	assert.deepEqual(panel.sheetItems(), ["one", "two"]);
});
