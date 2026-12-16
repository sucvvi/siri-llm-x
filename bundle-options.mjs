import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/**
 * esbuild 打包选项。build.mjs 和测试共用，保证测试跑的就是最终发布的那份代码。
 * 输出到 dist/，每个入口一个文件：SiriLLM.request.js、SiriLLM.account.js、SiriLLM.image.js、SiriLLM.panel.js、SiriLLM.web.js。
 */
export const bundleOptions = {
	entryPoints: {
		"SiriLLM.request": "src/request.entry.mjs",
		"SiriLLM.account": "src/account.entry.mjs",
		"SiriLLM.image": "src/image.entry.mjs",
		"SiriLLM.panel": "src/panel.entry.mjs",
		"SiriLLM.web": "src/web.entry.mjs",
	},
	outdir: "dist",
	bundle: true,
	// Surge 把脚本当普通脚本执行（不是 ES 模块），所以打成自执行函数
	format: "iife",
	// 取 util 的通用入口，不会带进 Node 专用的 node-fetch
	platform: "browser",
	target: "es2022",
	minify: true,
	legalComments: "none",
	// 固定严格模式，产物不随上级目录里的 tsconfig 变
	tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
	// 文件首行可直接核对缓存，运行时用同一版本号（见 src/version.mjs）。
	banner: { js: `// Siri-LLM ${version}` },
	define: { __SIRI_LLM_VERSION__: JSON.stringify(version) },
};
