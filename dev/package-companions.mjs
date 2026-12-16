import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";
import { bundleOptions } from "../bundle-options.mjs";
import { renderLoon, renderLoonLocal, renderQuanX, renderStash } from "../src/module.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = path => readFileSync(resolve(root, path), "utf8");
const { version } = JSON.parse(read("package.json"));
const licenses = ["LICENSE", "NOTICE", "licenses/NSNanoCat-util.txt"];
const scriptNames = ["account", "image", "panel", "request", "web"];
const sha256 = body => createHash("sha256").update(body).digest("hex");
const gitBlob = body => createHash("sha1").update("blob " + Buffer.byteLength(body)).update(Buffer.from([0])).update(body).digest("hex");
const fileFor = name => "SiriLLM." + name + ".js";
const heading = "# Siri-LLM companion test files; upstream baby (Yu9191), MIT.\n"
	+ "# Bundles include @nsnanocat/util 2.7.5 (Apache-2.0). See LICENSE, NOTICE and licenses/NSNanoCat-util.txt.\n";
const withLoonNotice = (text, version) => text
	.replace(/^#!name=(.*)$/m, "#!name=$1 x")
	.replace(/^#!desc=(.*)$/m, "#!desc=$1 版本：" + version + "。") + "\n" + heading;
const comment = text => text.trimEnd().split("\n").map(line => "//" + (line ? " " + line : "")).join("\n");

/** 保持编译正文与已测代码完全一致，让单独下载的脚本也携带所需版权和许可。 */
export function withNotices(code, mit, apache) {
	return code + "\n" + comment(
		"Upstream siri-llm, MIT License. Modified distribution; not an upstream release.\n"
		+ mit + "\n\n"
		+ "Includes @nsnanocat/util 2.7.5 by VirgilClyne (NSNanoCat), Apache License 2.0.\n"
		+ "Source: https://github.com/NSNanoCat/util\n\n"
		+ apache,
	) + "\n";
}

/** 保留挂接范围，给经授权的私测提供已有公开脚本 pin、完整本地包与未来自托管模板。 */
export function companionFiles({ date, pin, scripts, mit, apache, release = version }) {
	if (typeof pin !== "string" || !/^[a-f0-9]{40}$/.test(pin) || new Set(pin).size === 1) throw new Error("Provide the verified public script commit SHA.");
	const payloads = {};
	for (const name of scriptNames) {
		const body = scripts[name];
		if (typeof body !== "string" || !body.startsWith("// Siri-LLM " + release + "\n")) throw new Error("Incorrect script version: " + name);
		payloads[name] = withNotices(body, mit, apache);
		new vm.Script(payloads[name], { filename: fileFor(name) });
	}
	const pinned = "https://raw.githubusercontent.com/sucvvi/siri-llm-surge/" + pin;
	const template = "https://example.invalid/siri-llm-" + release;
	const files = {};
	for (const [directory, scriptBase] of [["pinned-configs", pinned], ["hosting-templates", template]]) {
		files[directory + "/Siri.LLM.lpx"] = withLoonNotice(renderLoon({ date, scriptBase }), release);
		files[directory + "/Siri.LLM.quanx.remote.conf"] = heading.replace(/^#/gm, ";") + renderQuanX({ scriptBase, remote: true });
		files[directory + "/Siri.LLM.stoverride"] = renderStash({ version: release, date, scriptBase }) + "\n" + heading;
	}
	files["local-configs/Siri.LLM.loon.local.txt"] = heading + renderLoonLocal();
	files["local-configs/Siri.LLM.quanx.local.conf"] = heading.replace(/^#/gm, ";") + renderQuanX({});
	files["local-configs/Siri.LLM.stash.offline.stoverride"] = renderStash({ version: release, date, scriptPayloads: payloads }) + "\n" + heading;
	for (const name of scriptNames) files["licensed-scripts/" + fileFor(name)] = payloads[name];
	files["runtime-manifest.json"] = JSON.stringify({
		version: release,
		pinnedPublicScriptCommit: pin,
		scripts: Object.fromEntries(scriptNames.map(name => [fileFor(name), {
			runtimeSha256: sha256(scripts[name]),
			runtimeGitBlob: gitBlob(scripts[name]),
			licensedScriptSha256: sha256(payloads[name]),
		}])),
	}, null, 2) + "\n";
	return files;
}

async function main([pin, output = "release-out/companions-" + version, ...rest]) {
	if (!pin || rest.length) throw new Error("Usage: node dev/package-companions.mjs <public-script-commit> [output-directory]");
	const dest = resolve(output);
	if (existsSync(dest)) throw new Error("Output already exists; choose a new directory.");
	const { outputFiles } = await build({ ...bundleOptions, absWorkingDir: root, write: false, logLevel: "silent" });
	const scripts = Object.fromEntries(outputFiles.map(file => [basename(file.path).match(/^SiriLLM\.([a-z]+)\.js$/)[1], file.text]));
	const date = new Date().toISOString().slice(0, 19).replace("T", " ");
	const files = companionFiles({ date, pin, scripts, mit: read("LICENSE"), apache: read(licenses[2]) });
	for (const name of licenses) files[name] = read(name);
	files["试用说明.md"] = "版本：" + version + "\n固定运行脚本提交：" + pin + "\n\n" + read("docs/COMPANIONS.md");
	files["SHA256SUMS.txt"] = Object.keys(files).sort().map(name => sha256(files[name]) + "  " + name).join("\n") + "\n";
	for (const [name, text] of Object.entries(files)) {
		const path = join(dest, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
	console.log(dest);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv.slice(2));
