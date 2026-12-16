import assert from "node:assert/strict";
import { test } from "node:test";
import { setInput, surge } from "./surge-global.mjs";
import { describeAccount, renderAccountName, run } from "../src/account.mjs";
import { resolveConfig } from "../src/config.mjs";

test("renderAccountName：按「 · 」分段，哪一段里有空的占位符，这一段整段不显示", () => {
	const values = { provider: "DeepSeek", model: "deepseek-chat", balance: "¥110.00" };
	assert.equal(renderAccountName("{model} · {balance}", values), "deepseek-chat · ¥110.00");
	assert.equal(renderAccountName("{model} · {balance}", { ...values, balance: undefined }), "deepseek-chat");
	assert.equal(renderAccountName("{provider} · 余额 {balance} · {model}", { ...values, balance: "" }), "DeepSeek · deepseek-chat");
	assert.equal(renderAccountName("{balance}", { model: "m" }), "");
	assert.equal(renderAccountName("固定文字 · {model}", values), "固定文字 · deepseek-chat");
	assert.equal(renderAccountName("{unknown}", values), "");
});

test("describeAccount：配置好了按模板生成，模板算出来是空的就退回服务商名；没配好显示「未配置」", () => {
	const cfg = resolveConfig({ Provider: "deepseek", DeepSeekKey: "sk-ds-1234567890" });
	assert.equal(describeAccount(cfg, "¥10.00"), "deepseek-flash · ¥10.00");
	assert.equal(describeAccount(cfg), "deepseek-flash");
	assert.equal(describeAccount({ ...cfg, accountText: "{balance}" }), "DeepSeek");
	assert.equal(describeAccount(resolveConfig({ Provider: "grok" })), "Grok · 未配置");
	assert.equal(describeAccount(resolveConfig({ Provider: "bard" })), "Siri 大模型 · 未配置");
});

test("兼容旧账号脚本：旧参数或面板就算保留开启也只放行，不读取请求、设置或余额", async t => {
	surge.reset();
	const read = globalThis.$persistentStore.read;
	t.after(() => { globalThis.$persistentStore.read = read; });
	for (const value of [undefined, "0", "1"]) {
		surge.store.set("SiriLLMSettings", JSON.stringify({ EnableAccount: value, Provider: "deepseek", DeepSeekKey: "mock-secret" }));
		setInput({ mode: "GET", url: "https://oauth2-open.qianwen.com/gateway/oauth2/me", argument: 'EnableAccount="1"' });
		globalThis.$persistentStore.read = () => { throw new Error("不得读设置"); };
		Object.defineProperty(globalThis.$request, "headers", { get() { throw new Error("不得读账号请求头"); } });
		await run();
		assert.deepEqual(surge.done.at(-1), {});
		assert.equal(surge.calls.length, 0);
	}
	assert.equal(surge.done.length, 3);
	assert.deepEqual(JSON.parse(surge.store.get("SiriLLMSettings")), { EnableAccount: "1", Provider: "deepseek", DeepSeekKey: "mock-secret" });
});
