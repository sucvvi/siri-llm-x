import assert from "node:assert/strict";
import { test } from "node:test";
import { surge } from "./surge-global.mjs";
import { client } from "../src/web-client.mjs";
import { runClient } from "./fake-dom.mjs";
import { stubHttp } from "./helpers.mjs";
import { openPanel } from "./panel-harness.mjs";

const success = (_, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify({ choices: [{ message: { content: "pong" } }] }));
const fixture = n => Array.from({ length: n }, (_, i) => "text-" + String(i + 1).padStart(3, "0"));

// 走真实列表解析、模型校验和 probe 接口；只替换上游和队列计时器，按需推进下一项。
async function picker(t, models, handle = success) {
	const timers = [];
	const events = {};
	stubHttp(t, "get", (_, cb) => cb(null, { status: 200, headers: {} }, JSON.stringify(models)));
	const calls = stubHttp(t, "post", handle);
	const panel = await openPanel({
		args: { Provider: "relay", RelayURL: "http://127.0.0.1:1/v1", RelayModel: "current", ImageProvider: "relay", ImageModel: "original" },
		runner: env => runClient(client, { ...env, globals: {
			addEventListener: (type, fn) => { events[type] = fn; },
			setTimeout: (fn, ms) => ms === 300 ? timers.push(fn) : setTimeout(fn, ms).unref(),
		} }),
	});
	panel.type(panel.input("对话模型", "模型"), "unsaved");
	panel.type(panel.input("对话模型", "密钥"), "fake-draft");
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	const find = selector => panel.sheet().querySelector(selector);
	const sent = () => calls.map(c => JSON.parse(c.body).model);
	const action = () => find(".batch-action");
	const next = async () => {
		assert.equal(timers.length, 1, "只应安排下一项");
		timers.shift()();
		await panel.settle();
	};
	return { panel, find, calls, sent, action, next, timers, events };
}

test("逐个测试：去重、串行、失败不重复，排除展开后的非对话项；草稿、概览和存储不变", async t => {
	const { panel, find, calls, sent, action, next, timers } = await picker(t, ["c", "models/b", "a", "b", "gpt-image-1", "embedding-1", "whisper-1", "bad name"], (req, cb, n) => {
		if (n === 2) cb(null, { status: 503 }, "private error");
		else success(req, cb);
	});
	find(".link-row").click();
	assert.equal(action().textContent, "全部测试（3）");
	assert.match(find(".batch-detail").textContent, /可能计费/);
	assert.deepEqual(sent(), []);
	const before = panel.calls.length;
	action().click();
	assert.equal(action().textContent, "停止");
	assert.equal(find("input").disabled, true);
	assert.equal(find(".probe").disabled, true);
	assert.match(find(".batch-detail").textContent, /正在测试：a/);
	action().dispatch("click", { detail: 2 });
	find(".probe").dispatch("click");
	find(".pick").dispatch("click");
	await panel.settle();
	assert.deepEqual(sent(), ["a"]);
	assert.match(find(".batch-status").textContent, /1\/3.*成功 1.*失败 0/);
	await next();
	assert.deepEqual(sent(), ["a", "b"]);
	assert.match(find(".batch-status").textContent, /2\/3.*成功 1.*失败 1/);
	await next();
	assert.deepEqual(sent(), ["a", "b", "c"]);
	assert.equal(timers.length, 0);
	assert.match(find(".batch-status").textContent, /已完成 3\/3.*成功 2.*失败 1/);
	assert.match(panel.sheet().textContent, /HTTP 503/);
	assert.doesNotMatch(panel.sheet().textContent, /private error/);
	assert.ok(calls.every(call => call.headers.Authorization === "Bearer fake-draft"));
	assert.deepEqual(panel.calls.slice(before).map(c => c.action), ["probe", "probe", "probe"]);
	assert.equal(panel.input("对话模型", "模型").value, "unsaved");
	assert.equal(panel.barCount(), "2 项未保存");
	assert.equal(surge.store.size, 0);
});

test("逐个测试：搜索范围限定、无匹配禁用，单项与整轮都能重测，结果和次数保留", async t => {
	const { panel, find, sent, action, next } = await picker(t, ["gemini-b", "gemini-a", "other", "gemini-image-1"]);
	const search = find("input");
	find(".probe").click();
	await panel.settle();
	panel.type(search, "  GeMiNi-  ");
	assert.equal(action().textContent, "测试筛选（2）");
	action().click();
	await panel.settle();
	await next();
	assert.deepEqual(sent(), ["gemini-a", "gemini-a", "gemini-b"]);
	assert.match(find(".probe-result").textContent, /2\/2 次成功/);
	find(".probe").click();
	await panel.settle();
	assert.doesNotMatch(find(".batch-status").textContent, /已完成/);
	panel.type(search, "xyz");
	assert.equal(action().disabled, true);
	action().dispatch("click");
	panel.type(search, "");
	assert.equal(action().textContent, "全部测试（3）");
	assert.match(find(".probe-result").textContent, /3\/3 次成功/);
	assert.deepEqual(sent(), ["gemini-a", "gemini-a", "gemini-b", "gemini-a"]);
});

test("逐个测试：停止只阻止队列，等已发送的响应回来后显示本轮统计", async t => {
	let finish;
	const { panel, find, action, sent, timers } = await picker(t, fixture(4), (req, cb) => { finish = () => success(req, cb); });
	action().click();
	assert.deepEqual(sent(), ["text-001"]);
	action().click();
	assert.match(find(".batch-detail").textContent, /等待当前请求返回/);
	assert.equal(action().disabled, true);
	find(".probe").dispatch("click");
	finish();
	await panel.settle();
	assert.match(find(".batch-status").textContent, /已停止 1\/4.*成功 1.*失败 0/);
	assert.match(find(".batch-detail").textContent, /剩余 3 个未测/);
	assert.match(find(".probe-result").textContent, /已连通/);
	assert.equal(action().disabled, false);
	assert.equal(find("input").disabled, false);
	assert.equal(timers.length, 0);
	assert.deepEqual(sent(), ["text-001"]);
});

test("逐个测试：间隔中仍防并发，点停止后下一项不发送", async t => {
	const { panel, find, action, sent, next } = await picker(t, fixture(2));
	action().click();
	await panel.settle();
	find(".probe").dispatch("click");
	action().click();
	await next();
	assert.deepEqual(sent(), ["text-001"]);
	assert.match(find(".batch-status").textContent, /已停止 1\/2/);
	assert.equal(find(".probe").disabled, false);
});

test("逐个测试：关闭后立即重开，旧请求结束前不并发，旧结果不污染新列表", async t => {
	let finish;
	const { panel, find, action, sent, timers } = await picker(t, fixture(3), (req, cb) => { finish = () => success(req, cb); });
	action().click();
	panel.button("取消").click();
	panel.cardButton("对话模型", "选择").click();
	for (let i = 0; i < 100 && !action(); i++) await new Promise(resolve => setImmediate(resolve));
	assert.equal(action().disabled, true);
	action().dispatch("click");
	finish();
	await panel.settle();
	assert.equal(action().disabled, false);
	assert.equal(find(".probe-result").textContent, "");
	assert.equal(timers.length, 0);
	assert.deepEqual(sent(), ["text-001"]);
});

test("逐个测试：离开页面和面板会话过期均清空后续队列", async t => {
	const { panel, action, sent, timers, next, events } = await picker(t, fixture(3));
	action().click();
	await panel.settle();
	events.pagehide();
	await next();
	assert.equal(panel.sheet(), null);
	assert.deepEqual(sent(), ["text-001"]);
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	action().click();
	await panel.settle();
	panel.net.expired = true;
	await next();
	assert.equal(panel.sheet(), null);
	assert.match(panel.app.textContent, /链接已过期/);
	assert.equal(timers.length, 0);
	assert.deepEqual(sent(), ["text-001", "text-001"]);
});

test("逐个测试：超过 50 项确认后才会发首项，取消或关闭弹层不发请求", async t => {
	const { panel, action, sent, next } = await picker(t, fixture(51));
	action().click();
	assert.match(panel.dialog().textContent, /51 次文本请求.*费用/);
	assert.deepEqual(sent(), []);
	panel.answer("取消");
	await panel.settle();
	assert.deepEqual(sent(), []);
	action().click();
	panel.sheet().dispatch("click");
	await panel.settle();
	assert.equal(panel.dialog(), null);
	assert.equal(panel.sheet(), null);
	assert.deepEqual(sent(), []);
	panel.cardButton("对话模型", "选择").click();
	await panel.settle();
	action().click();
	panel.answer("开始测试");
	await panel.settle();
	assert.deepEqual(sent(), ["text-001"]);
	action().click();
	await next();
	assert.deepEqual(sent(), ["text-001"]);
});

test("逐个测试：列表上限明确，完整候选集不限于首 200 行，筛选可命中最后一项", async t => {
	const { panel, action, find, sent } = await picker(t, fixture(510));
	assert.match(panel.sheet().textContent, /最多读取 500/);
	assert.equal(action().textContent, "全部测试（500）");
	assert.equal(panel.sheetItems().length, 200);
	find(".link-row").click();
	assert.equal(panel.sheetItems().length, 500);
	panel.type(find("input"), "-50");
	action().click();
	await panel.settle();
	assert.deepEqual(sent(), ["text-500"]);
	assert.equal(panel.dialog(), null);
});

test("逐个测试：筛选后恰好 50 项直接开始，计数来自搜索结果而不是总数", async t => {
	const { panel, action, find, sent, next } = await picker(t, [...fixture(50), "another"]);
	panel.type(find("input"), "text-");
	assert.equal(action().textContent, "测试筛选（50）");
	action().click();
	await panel.settle();
	assert.equal(panel.dialog(), null);
	action().click();
	await next();
	assert.deepEqual(sent(), ["text-001"]);
});
