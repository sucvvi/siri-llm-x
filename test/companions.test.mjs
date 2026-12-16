import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { companionFiles } from "../dev/package-companions.mjs";
import { ARGUMENTS } from "../src/arguments.mjs";
import { OAUTH_HOST, IMAGE_HOST, PATTERNS, SIRI_HOST } from "../src/constants.mjs";

const scripts = Object.fromEntries(["account", "image", "panel", "request", "web"].map(name => [name, "// Siri-LLM 1.6.2-x.6\n\"use strict\";\n"]));
const pin = "477f6d8b7d5f7d83ec889bc5e93021ca02b70fc2";
const release = "1.6.2-x.6";
const source = { release, date: "2026-12-16 10:00:00", pin, scripts, mit: readFileSync("LICENSE", "utf8"), apache: readFileSync("licenses/NSNanoCat-util.txt", "utf8") };
const out = companionFiles(source);
const names = ["request", "image", "web"];
const hosts = [SIRI_HOST, OAUTH_HOST, IMAGE_HOST];

test("三端私测产物：对应的配置只包含三个既有请求模式和准确的主机，不包含账号钩子", () => {
	for (const file of Object.keys(out).filter(key => /(?:lpx|conf|stoverride|local\.txt)$/.test(key))) {
		const text = out[file];
		const configOnly = text.split("\nscript-providers:\n", 1)[0];
		assert.ok(!/\b(?:EnableAccount|SiriLLM\.account)\b/.test(configOnly), file);
		for (const host of hosts) assert.ok(configOnly.includes(host), host + " " + file);
		for (const name of names) {
			if (name === "web" && file.includes("quanx")) continue;
			assert.ok(configOnly.includes(PATTERNS[name]), file + " " + name);
		}
		assert.ok(!/\/gateway\/oauth2\/me/.test(configOnly), file);
	}
});
test("Loon 插件固定脚本提交，用已声明的对象参数；本地片段完全不带插件参数", () => {
	const plugin = out["pinned-configs/Siri.LLM.lpx"];
	assert.match(plugin, /^#!name=Siri 大模型 x$/m);
	for (const name of names) {
		assert.ok(plugin.includes("/" + pin + "/SiriLLM." + name + ".js"));
		assert.ok(out["local-configs/Siri.LLM.loon.local.txt"].includes("script-path=SiriLLM." + name + ".js"));
	}
	assert.ok(plugin.includes("argument={" + ARGUMENTS.map(({ name }) => name).join(",") + "}"));
	assert.ok(!/argument=|\[Argument\]/.test(out["local-configs/Siri.LLM.loon.local.txt"]));
});
test("QX 远程片段没有段名，本地片段使用本地脚本名；请求体语义和原规则一致", () => {
	const remote = out["pinned-configs/Siri.LLM.quanx.remote.conf"];
	const local = out["local-configs/Siri.LLM.quanx.local.conf"];
	assert.deepEqual(remote.split("\n").filter(line => line.startsWith("[")), []);
	assert.deepEqual(local.split("\n").filter(line => line.startsWith("[")), ["[rewrite_local]", "[mitm]"]);
	assert.ok(remote.includes("hostname = " + hosts.join(", ")));
	for (const name of names.slice(0, 2)) {
		const mode = name === "image" ? "script-echo-response" : "script-analyze-echo-response";
		assert.ok(remote.includes(PATTERNS[name] + " url " + mode + " https://raw.githubusercontent.com/sucvvi/siri-llm-surge/" + pin + "/SiriLLM." + name + ".js"));
		assert.ok(local.includes(PATTERNS[name] + " url " + mode + " SiriLLM." + name + ".js"));
	}
	for (const text of [remote, local]) {
		const web = text.split("\n").filter(line => line.endsWith("SiriLLM.web.js")).map(line => line.split(" "));
		assert.equal(web.length, 2);
		const base = "https://" + OAUTH_HOST;
		for (const [suffix, wanted] of [["/gateway/oauth/banned", "script-echo-response"], ["/siri-llm/?t=fixture", "script-echo-response"], ["/siri-llm/api/save", "script-analyze-echo-response"], ["/gateway/oauth2/me", null]]) {
			assert.deepEqual(web.filter(([pattern]) => new RegExp(pattern).test(base + suffix)).map(chunk => chunk[2]), wanted ? [wanted] : []);
		}
	}
});
test("Stash 离线版不声明远程 script-provider，内嵌并许可四个运行脚本；参数和磁贴仍保留", () => {
	const offline = out["local-configs/Siri.LLM.stash.offline.stoverride"];
	const providers = offline.split("\nscript-providers:\n")[1];
	assert.deepEqual([...providers.matchAll(/^  SiriLLM\.(\w+):$/gm)].map(match => match[1]), [...names, "panel"]);
	assert.equal([...providers.matchAll(/^    payload: \|$/gm)].length, 4);
	assert.ok(!/^\s+url: /m.test(providers));
	assert.ok(offline.includes("arguments-version: 1"));
	assert.ok(offline.includes("tiles:"));
	assert.ok(providers.includes("      // Copyright (c) 2026 baby (Yu9191)"));
	assert.ok(providers.includes("      // Includes @nsnanocat/util 2.7.5"));
	assert.ok(!out["pinned-configs/Siri.LLM.stoverride"].includes("payload:"));
});
test("五个脚本的版本首行、正文不变，附上版权和完整许可；模板没有私有 URL 或凭据", () => {
	for (const [name, code] of Object.entries(scripts)) {
		const filename = "SiriLLM." + name + ".js";
		const body = out["licensed-scripts/" + filename];
		assert.ok(body.startsWith(code));
		for (const phrase of ["Copyright (c) 2026 baby (Yu9191)", "MIT License", "Apache License", "Licensed under the Apache License, Version 2.0"]) assert.ok(body.includes(phrase));
		assert.equal(JSON.parse(out["runtime-manifest.json"]).scripts[filename].runtimeGitBlob,
			createHash("sha1").update("blob " + Buffer.byteLength(code) + "\0").update(code).digest("hex"));
	}
	for (const name of Object.keys(out).filter(name => name.startsWith("hosting-templates/"))) {
		assert.ok(out[name].includes("https://example.invalid/"));
		assert.ok(!out[name].includes("raw.githubusercontent.com/sucvvi/"));
	}
	assert.throws(() => companionFiles({ ...source, pin: "main" }), /verified public script commit/);
	assert.throws(() => companionFiles({ ...source, release: "1.6.2-x.5" }), /Incorrect script version/);
});
