/**
 * 设置面板的网页端程序。它在手机的浏览器里运行，不在 Surge 里运行。
 *
 * 页面把这个函数的源码（toString）原样放进 <script>，所以它必须自给自足：
 * 不能引用本文件以外的任何变量、函数或模块，源码里也不能出现 </script 和 <!--。
 * 界面一律用 textContent / 文本节点生成（见 h），不用 innerHTML：
 * 服务商返回的模型名、错误说明、模型的回答都是外面来的文字，不能当成网页代码。
 *
 * 界面是一个「应用壳」：手机上底部是标签栏，宽屏上左边是侧栏；五个页面——概览、模型、提示词、接管、设置。
 * 只画当前这个页面的卡片；换页面不会丢失已经填的内容（它们都在 draft 里）。
 * 数据流：打开页面 → api("state") 取回当前设置 → 用户的修改先存进 draft（草稿）→
 * 「测试」「选择模型」把草稿一起交给 Surge 试用 → 点「保存」才真正写入。
 *
 * @param {{token:string,app?:string}} boot 页面启动时由服务端传入的信息（访问令牌；运行在哪个代理工具里，没传就当 Surge）
 */
export function client(boot) {
	"use strict";

	const SEP = " · ";
	const SVG_NS = "http://www.w3.org/2000/svg";
	const app = document.getElementById("app");
	const layer = document.getElementById("layer");
	const tool = boot.app || "Surge";
	/** 面板之外的另一份配置：Surge 的模块参数、Loon 的插件参数、Stash 的覆写参数；Quantumult X 没有，退回内置默认值 */
	const source = {
		Surge: { name: "模块参数", reset: "改用 Surge 模块参数里填的值" },
		Loon: { name: "插件参数", reset: "改用 Loon 插件参数里填的值" },
		Stash: { name: "覆写参数", reset: "改用 Stash 覆写参数里填的值" },
	}[tool] || { name: "默认值", reset: "恢复成默认值" };

	/** 服务端的最新数据（设置、服务商清单、接管项、统计、请求记录、运行状态） */
	let view = null;
	/** 改过但还没保存的项：名称 → 文字。密钥项为空字符串表示「要清除」 */
	let draft = {};
	// 提交后仍可继续编辑；回包不能覆盖这段时间内输入的新值。
	let pendingEdits = null;
	let toastTimer = 0;
	/** 只属于界面的临时状态 */
	const ui = { page: "overview", open: {}, promptMode: {}, testText: "", testResult: null, testBusy: false, probeBusy: false, drawText: "", drawResult: null, drawBusy: false, balanceBusy: false, sheet: null };

	/** 要当成元素属性（而不是网页标签属性）来设置的几项，它们的当前值和用户的操作有关 */
	const LIVE = new Set(["value", "disabled", "selected"]);

	/**
	 * 生成一个元素。子元素里的字符串一律变成文本节点（不会被当成网页代码）。
	 * @param {string} tag 标签名
	 * @param {object} [props] class、on 开头的事件、value / disabled / selected，其余都按网页标签属性设置；值为 null / false 的忽略
	 * @param {...unknown} kids 子元素或文字，可以嵌套数组
	 * @returns {HTMLElement} 元素
	 */
	const h = (tag, props, ...kids) => {
		const node = document.createElement(tag);
		for (const [name, value] of Object.entries(props || {})) {
			if (value === undefined || value === null || value === false) continue;
			if (name === "class") node.className = value;
			else if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
			else if (LIVE.has(name)) node[name] = value;
			else node.setAttribute(name, value === true ? "" : String(value));
		}
		node.append(...kids.flat(Infinity).filter(kid => kid !== undefined && kid !== null && kid !== false));
		return node;
	};

	/** 生成一个 SVG 元素（图标、进度条）。页面的内容安全策略不让写 style 属性，所以样式都靠 class 和 SVG 自己的属性 */
	const svg = (tag, attrs, ...kids) => {
		const node = document.createElementNS(SVG_NS, tag);
		for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
		node.append(...kids);
		return node;
	};

	// ---------- 图标（线条风格，颜色跟随文字） ----------

	const ICONS = {
		home: [["path", { d: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" }], ["polyline", { points: "9 22 9 12 15 12 15 22" }]],
		cpu: [["rect", { x: 4, y: 4, width: 16, height: 16, rx: 2 }], ["rect", { x: 9, y: 9, width: 6, height: 6 }], ["path", { d: "M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" }]],
		text: [["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }], ["polyline", { points: "14 2 14 8 20 8" }], ["path", { d: "M16 13H8M16 17H8M10 9H8" }]],
		toggle: [["rect", { x: 1, y: 5, width: 22, height: 14, rx: 7 }], ["circle", { cx: 16, cy: 12, r: 3 }]],
		sliders: [["path", { d: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" }]],
		message: [["path", { d: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" }]],
		pen: [["path", { d: "M12 20h9" }], ["path", { d: "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" }]],
		eye: [["path", { d: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" }], ["circle", { cx: 12, cy: 12, r: 3 }]],
		user: [["path", { d: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" }], ["circle", { cx: 12, cy: 7, r: 4 }]],
		alert: [["path", { d: "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" }], ["path", { d: "M12 9v4M12 17h.01" }]],
		chevron: [["polyline", { points: "9 18 15 12 9 6" }]],
		image: [["rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 }], ["circle", { cx: 8.5, cy: 8.5, r: 1.5 }], ["polyline", { points: "21 15 16 10 5 21" }]],
		bolt: [["polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }]],
		play: [["polygon", { points: "5 3 19 12 5 21 5 3" }]],
	};

	/** 画一个图标。size 是边长（像素） */
	const icon = (name, size) =>
		svg("svg", { viewBox: "0 0 24 24", width: size || 20, height: size || 20, fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "ic" }, ...ICONS[name].map(([tag, attrs]) => svg(tag, attrs)));

	/** 细长的进度条：宽度写成百分比，放在 SVG 的属性里 */
	const meter = (percent, tone) =>
		svg("svg", { width: "100%", height: 6, class: "meter", role: "img", "aria-label": "成功率 " + percent + "%" }, svg("rect", { class: "track", width: "100%", height: 6, rx: 3 }), svg("rect", { class: "fill " + tone, width: percent + "%", height: 6, rx: 3 }));

	/**
	 * 调用 Surge 里的接口。永远不会抛出：失败时返回 { ok: false, error }。
	 * @param {string} action 操作名
	 * @param {object} [body] 提交的内容
	 * @returns {Promise<object>} 接口返回的内容
	 */
	const api = async (action, body) => {
		try {
			const response = await fetch("api/" + action, {
				method: "POST",
				credentials: "omit",
				cache: "no-store",
				headers: { "Content-Type": "application/json", "X-Siri-Token": boot.token },
				body: JSON.stringify(body || {}),
			});
			const data = await response.json().catch(() => ({ ok: false, error: "返回的内容看不懂。" }));
			if (response.status === 401) {
				expire();
				return { ok: false, error: data.error || "链接已过期。" };
			}
			return data;
		} catch {
			return { ok: false, error: "连不上 " + tool + "。请确认 " + tool + " 正在运行。" };
		}
	};

	// ---------- 数据 ----------

	const saved = name => view.values[name] ?? "";
	const val = name => (Object.hasOwn(draft, name) ? draft[name] : saved(name));
	const isSecret = name => Object.hasOwn(view.secrets, name);
	// 自定义服务商：编号清单和每一项设置都在 values 里（名字的规则见 src/custom.mjs），草稿里改了的也算
	const fieldName = (id, field) => "Custom_" + id + "_" + field;
	const idsOf = read => read("CustomIds").split(",").filter(Boolean);
	const formatInfo = id => view.formats.find(item => item.id === id) || view.formats[0];
	/** 一份自定义服务商，整理成和内置服务商差不多的样子（read 决定读草稿 val 还是读已保存的 saved）。OpenAI 兼容和 Responses 格式的能画图 */
	const customItem = (id, read) => {
		const format = read(fieldName(id, "Format")) || "openai";
		return { id: "custom:" + id, cid: id, custom: true, label: read(fieldName(id, "Name")) || "未命名服务商", arg: "Custom_" + id + "_", model: "", format, image: format === "openai" || format === "responses" ? { model: "" } : null };
	};
	const providers = read => [...view.providers, ...idsOf(read).map(id => customItem(id, read))];
	/** Provider 还指着一份已经删掉的自定义服务商 */
	const missingItem = raw => ({ id: raw, label: "已删除的服务商", arg: "Missing_", model: "", missing: true, image: null });
	const pickProvider = (read, name) => providers(read).find(item => item.id === read(name)) || (read(name).startsWith("custom:") ? missingItem(read(name)) : null);
	const provider = () => pickProvider(val, "Provider") || view.providers[0];
	const savedProvider = () => pickProvider(saved, "Provider") || view.providers[0];
	const imageProvider = () => providers(val).find(item => item.id === val("ImageProvider")) || null;
	const keyName = item => item.arg + "Key";
	const modelName = item => item.arg + "Model";
	/** 密钥可以不填：自己搭的中转、自定义服务商 */
	const keyOptional = item => item.relay || item.custom;
	const seconds = ms => (ms / 1000).toFixed(1) + " 秒";
	/** 这一项接管现在是不是打开（含还没保存的修改） */
	const featureOn = item => val(item.arg) !== "0";
	const featureName = id => view.features.find(item => item.id === id)?.name || id;

	/**
	 * 记下一项修改。改回原来的值就不再算修改；密钥项留空表示不动。
	 * @param {string} name 设置项名称
	 * @param {string} value 现在填的文字
	 * @param {boolean} [clearKey] 只在主动点「清除密钥」时为 true
	 */
	const edit = (name, value, clearKey = false) => {
		if (pendingEdits) pendingEdits.set(name, { value, clearKey });
		if (!clearKey && (isSecret(name) ? value === "" : value === saved(name))) delete draft[name];
		else draft[name] = value;
		syncBar();
	};

	// ---------- 通用小部件 ----------

	const label = text => h("span", { class: "label" }, text);
	const grow = (...kids) => h("div", { class: "grow" }, ...kids);
	const foot = text => h("p", { class: "foot" }, text);
	const row = (...kids) => h("div", { class: "row" }, ...kids);
	const list = rows => h("div", { class: "list" }, rows.filter(Boolean));
	const staticRow = (title, value, tone) => row(label(title), h("span", { class: "value " + (tone || "") }, value));
	const wait = text => h("div", { class: "row wait" }, h("span", { class: "spin" }), text);
	const badge = (text, tone) => h("span", { class: "badge " + (tone || "") }, text);
	const chip = (name, tone) => h("span", { class: "chip " + (tone || "") }, icon(name, 20));
	const linkButton = (text, onclick) => h("button", { type: "button", class: "link", onclick }, text);

	/** 按钮。primary 是主要操作（实心），danger 是危险操作（红色），small 是小号 */
	const button = ({ text, onclick, primary, danger, small, disabled, busy, glyph }) =>
		h("button", { type: "button", class: "btn" + (primary ? " primary" : "") + (danger ? " danger" : "") + (small ? " small" : ""), disabled: Boolean(disabled || busy), onclick }, busy ? h("span", { class: "spin" }) : glyph ? icon(glyph, 16) : null, text);

	/** 一行按钮 */
	const actionRow = (...buttons) => h("div", { class: "row actions" }, ...buttons);

	/** 卡片：标题 + 说明 + 右上角的操作；后面是任意内容 */
	const card = ({ title, hint, action }, ...body) => h("section", { class: "card" }, title ? h("div", { class: "card-head" }, grow(h("h2", {}, title), hint ? h("p", { class: "hint" }, hint) : null), action || null) : null, ...body);

	/** 卡片 + 一组行 + 底部说明 */
	const group = (title, rows, footer, hint) => card({ title, hint }, list(rows), footer ? foot(footer) : null);

	/** 一行输入框：左边是名称，右边填内容 */
	const textRow = ({ title, name, placeholder, numeric, after, onedit }) => {
		const input = h("input", {
			type: "text",
			value: val(name),
			placeholder,
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			inputmode: numeric ? "numeric" : null,
			enterkeyhint: "done",
			oninput: () => {
				edit(name, input.value);
				onedit?.(input.value);
			},
		});
		return row(h("span", { class: "label", onclick: () => input.focus() }, title), input, after);
	};

	/** 密钥输入框：已保存的密钥只显示遮住的样子，留空表示不改；输入的内容在界面上用圆点遮住 */
	const secretRow = (title, item) => {
		const name = keyName(item);
		const info = view.secrets[name];
		const clearing = Object.hasOwn(draft, name) && draft[name] === "";
		let hint = keyOptional(item) ? "没有可以留空" : "必填";
		if (info) hint = "已填写" + (info.hint ? " " + info.hint : "");
		if (clearing) hint = "保存后会清除";
		const input = h("input", {
			type: "text",
			class: "secret",
			value: Object.hasOwn(draft, name) ? draft[name] : "",
			placeholder: hint,
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			enterkeyhint: "done",
			oninput: () => edit(name, input.value),
		});
		return row(h("span", { class: "label", onclick: () => input.focus() }, title), input);
	};

	/** 「清除密钥」按钮：只在这把密钥已经保存、而且这次还没动它的时候出现 */
	const clearKeyRow = (item, cardId) =>
		view.secrets[keyName(item)] && !Object.hasOwn(draft, keyName(item))
			? actionRow(
					button({
						text: "清除密钥",
						small: true,
						danger: true,
						onclick: () => {
							edit(keyName(item), "", true);
							renderOne(cardId);
						},
					}),
				)
			: null;

	/** 下拉选择：点一下弹出系统自带的选择器 */
	const selectRow = ({ title, name, options, fallback, after, intercept }) => {
		const original = val(name) || fallback || "";
		const choices = options.some(option => option.value === original) ? options : [...options, { value: original, label: original }];
		const select = h(
			"select",
			{
				"aria-label": title,
				onchange: () => {
					// intercept 返回 true：选的这一项不是一个值（比如「添加服务商」），做它自己的事，下拉框退回原来的选择
					if (intercept?.(select.value)) {
						select.value = original;
						return;
					}
					edit(name, select.value);
					after();
				},
			},
			choices.map(option => h("option", { value: option.value, selected: option.value === original }, option.label)),
		);
		return h("div", { class: "row chevron" }, label(title), h("span", { class: "value" }, choices.find(option => option.value === original).label), select);
	};

	/** 分段选择（两三个选项） */
	const segmented = (options, current, onpick) =>
		h(
			"div",
			{ class: "segmented", role: "group" },
			options.map(option => h("button", { type: "button", "aria-pressed": option.value === current ? "true" : "false", onclick: () => onpick(option.value) }, option.label)),
		);

	/** 整行宽的多行输入框 */
	const areaRow = ({ title, hint, value, placeholder, readonly, rows, oninput }) =>
		h("div", { class: "row block" }, title ? h("p", { class: "sublabel" }, title) : null, h("textarea", { value, placeholder, rows, readonly: readonly ? true : null, spellcheck: "false", autocapitalize: "off", autocorrect: "off", "aria-label": title || null, oninput }), hint ? h("p", { class: "hint" }, hint) : null);

	/** 测试结果：第一行是状态，下面是内容 */
	const resultRow = ({ ok, meta, body, image }) =>
		h("div", { class: "row block result " + (ok ? "good" : "bad") }, h("div", { class: "meta" }, meta), body ? h("div", { class: "reply" }, body) : null, image ? h("img", { src: image, alt: "测试画出的图片" }) : null);

	/** 开关：点一下在打开和关闭之间切换 */
	const switchControl = (on, name, onchange) =>
		h("button", { type: "button", class: "switch", role: "switch", "aria-checked": on ? "true" : "false", "aria-label": name, onclick: () => onchange(!on) }, h("span", { class: "knob" }));

	/** 自定义的确认框：比浏览器自带的 confirm 好看，也不会写着「某某网站显示」。返回 Promise<boolean> */
	const ask = (title, message, options) =>
		new Promise(resolve => {
			const { confirm, danger, owner } = { confirm: "确定", danger: false, ...options };
			const finish = answer => {
				if (owner) delete owner.dismissConfirm;
				mask.remove();
				resolve(answer);
			};
			const mask = h(
				"div",
				{
					class: "mask center",
					onclick: event => {
						if (event.target === mask) finish(false);
					},
				},
				h("div", { class: "dialog", role: "alertdialog", "aria-label": title }, h("h3", {}, title), h("p", {}, message), h("div", { class: "actions" }, button({ text: "取消", onclick: () => finish(false) }), button({ text: confirm, primary: !danger, danger, onclick: () => finish(true) }))),
			);
			if (owner) owner.dismissConfirm = () => finish(false);
			layer.append(mask);
		});

	// ---------- 概览页 ----------

	/** 一类请求在界面上用的图标 */
	const FEATURE_ICON = { chat: "message", compose: "pen", vision: "eye" };

	/** 测试结果（概览和模型页共用） */
	const testResultRow = result => {
		const meta = [result.ok ? "成功" : "失败", result.ms === undefined ? "" : seconds(result.ms), result.label ? result.label + SEP + result.model : ""].filter(Boolean).join(SEP);
		return resultRow({ ok: result.ok, meta, body: result.ok ? result.reply || "（模型没有返回内容）" : result.error });
	};

	const heroCard = () => {
		const { config, status } = view;
		const item = savedProvider();
		const key = view.secrets[keyName(item)];
		const blank = item.relay ? "未填写（中转可以不填）" : item.custom ? "未填写（可以不填）" : "未填写";
		const rows = item.missing ? [] : [staticRow("密钥", key ? "已填写" + (key.hint ? " " + key.hint : "") : blank, key || keyOptional(item) ? "" : "bad")];
		if (status.balanceSupported) rows.push(row(label("余额"), h("span", { class: "value" }, ui.balanceBusy ? "查询中……" : status.balance || "查不到"), linkButton("刷新", refreshBalance)));
		rows.push(staticRow("模型状态", status.accountName));
		rows.push(staticRow("面板脚本版本", view.version || "开发版"));
		rows.push(staticRow("绘图", config.image ? (config.image.ok ? config.image.label + SEP + config.image.model : config.image.error) : "未启用", config.image && !config.image.ok ? "bad" : ""));
		if (status.test) rows.push(staticRow("最近测试", status.test, status.testOk ? "good" : "bad"));
		return card(
			{},
			h("div", { class: "hero" }, chip("cpu"), grow(h("p", { class: "eyebrow" }, config.label || "还没选好服务商"), h("p", { class: "big" }, config.model || "没有模型")), badge(config.ok ? "已就绪" : "未配置", config.ok ? "good" : "bad")),
			config.ok ? null : h("div", { class: "banner bad" }, icon("alert", 18), h("span", {}, config.error)),
			list(rows),
			actionRow(button({ text: "测试连接", primary: true, busy: ui.testBusy, glyph: "play", onclick: runTest }), button({ text: "模型设置", onclick: () => go("models") }), button({ text: "配置中转", onclick: openRelay })),
			ui.testBusy ? wait("正在等待模型回答，最多 50 秒。") : ui.testResult ? testResultRow(ui.testResult) : null,
		);
	};

	const tile = (name, value, note, extra) => h("div", { class: "tile" }, h("p", { class: "k" }, name), h("p", { class: "v" }, value), extra || null, h("p", { class: "s" }, note));

	const statsCard = () => {
		const { stats, status } = view;
		const rate = stats.rate;
		return card(
			{ title: "数据" },
			h(
				"div",
				{ class: "stats" },
				tile("成功率", rate === null ? "—" : rate + "%", stats.total ? "成功 " + stats.ok + " 次" + SEP + "失败 " + stats.fail + " 次" : "还没有请求", rate === null ? null : meter(rate, rate >= 90 ? "good" : rate >= 60 ? "warn" : "bad")),
				tile("请求", String(stats.total), "原样交给千问 " + stats.passed + " 次"),
				tile("余额", status.balance || "—", status.balanceSupported ? "在上面可以刷新" : "这家服务商查不了"),
				tile("平均耗时", stats.average || "—", "最近成功的请求"),
			),
		);
	};

	const takeoverCard = () =>
		card(
			{ title: "接管状态", hint: "哪些请求交给你的模型，哪些仍交给千问。", action: linkButton("管理", () => go("features")) },
			list(view.features.map(item => row(chip(FEATURE_ICON[item.id], item.enabled ? "" : "muted"), grow(label(item.name)), badge(item.enabled ? "已开启" : "已关闭", item.enabled ? "good" : "")))),
		);

	// 这些状态只描述模块处理的输入及其对配置模型的传输，不推断 iOS 截屏或原生服务的行为。
	const IMAGE_LABEL = {
		missing: "未解析到可用图片",
		not_sent: "已解析图片，未发给配置的模型",
		unconfirmed: "已尝试带图提交，未确认送达",
		submitted: "已带图提交，收到上游响应",
		rejected: "上游报告拒收图片",
	};

	async function copyDiagnostic(diagnostic) {
		// 只复制服务端 requestDiagnostic 生成的白名单对象，不用记录原文、页面文字或 URL。
		const text = JSON.stringify(diagnostic, null, 2);
		try {
			if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(text);
				return toast("诊断已复制");
			}
		} catch {
			// iOS 内置页面可能不开放剪贴板权限，给出可直接选择的白名单文本。
		}
		const body = openSheet("复制诊断");
		const field = areaRow({ title: "诊断内容", value: text, readonly: true, rows: 9, hint: "长按文本复制。内容不含图片、问题、密钥或原始错误。" });
		const select = () => {
			const input = field.querySelector("textarea");
			input?.focus();
			input?.select?.();
		};
		body.append(field, actionRow(button({ text: "选择全文", onclick: select })));
	}

	const logRow = entry => {
		const tone = entry.pass ? "muted" : entry.ok ? "good" : "bad";
		const name = featureName(entry.feature) + (entry.kind === "image" ? SEP + "绘图" : "");
		const detail = entry.pass ? [entry.when, "原样交给千问"] : [entry.when, entry.seconds, entry.chars ? entry.chars + " 字" : "", entry.model];
		const source = {
			configured_text: entry.feature === "compose" ? "正文来自已配置服务" : "答复来自已配置服务",
			configured_image: "图片来自已配置的绘图服务",
			local_notice: "模块提示，不是模型答复",
			native: "模块未生成答复",
		};
		if (Object.hasOwn(source, entry.replySource)) detail.push(source[entry.replySource]);
		if (entry.search) detail.push("联网搜索：" + entry.search);
		if (entry.scriptVersion) detail.push("脚本 " + entry.scriptVersion);
		const diagnostic = entry.diagnostic;
		const image = diagnostic && Object.hasOwn(IMAGE_LABEL, diagnostic.image)
			? [IMAGE_LABEL[diagnostic.image], diagnostic.imageSource === "request" ? "本次请求附图" : diagnostic.imageSource === "history" ? "沿用会话图片" : ""].filter(Boolean).join(SEP)
			: "";
		return h(
			"div",
			{ class: "row log" },
			chip(FEATURE_ICON[entry.feature] || "message", tone),
			grow(
				h("p", { class: "l1" }, name),
				h("p", { class: "l2" }, detail.filter(Boolean).join(SEP)),
				image ? h("p", { class: "l2 image-state" }, image) : null,
				entry.error ? h("p", { class: "err" }, entry.error) : null,
				diagnostic ? h("div", { class: "diagnostic-actions" }, linkButton("复制诊断", () => copyDiagnostic(diagnostic))) : null,
			),
			badge(entry.pass ? "放行" : entry.ok ? "成功" : "失败", tone),
		);
	};

	const historyCard = () => {
		const items = view.history.slice(0, 8);
		return card(
			{ title: "最近请求", hint: items.length ? "最近 " + items.length + " 条" : "", action: items.length ? linkButton("清除", clearStats) : null },
			items.length ? list(items.map(logRow)) : h("div", { class: "empty" }, h("p", { class: "t" }, "还没有请求"), h("p", {}, "用 Siri、写作工具或视觉智能问一次，这里就会有记录。")),
		);
	};

	// ---------- 模型页 ----------

	const ADD = "__add__";
	const MODEL_HINT = "Siri 对话、写作工具、视觉智能都用这里选的模型。";

	/** 复用中转表单，只在草稿里选中；不保存也不发测试请求。 */
	const openRelay = () => {
		if (val("Provider") !== "relay") edit("Provider", "relay");
		go("models");
	};

	/** 下拉框里要有的选项：内置的和自定义的；当前值指着一份已经删掉的自定义服务商时，补一项「已删除」，免得显示成一串编号 */
	const providerOptions = (name, first) => {
		const raw = val(name);
		const options = [...first, ...providers(val).filter(entry => name !== "ImageProvider" || entry.image).map(entry => ({ value: entry.id, label: entry.label }))];
		if (raw && !options.some(option => option.value === raw)) {
			const item = providers(val).find(entry => entry.id === raw);
			if (item) options.push({ value: raw, label: item.label + "（不支持绘图）" });
			else if (raw.startsWith("custom:")) options.push({ value: raw, label: "（已删除，请重选）" });
		}
		return options;
	};

	/** 对话用的服务商下拉框：最后一项「添加服务商」不是一个值，点它会弹出模板列表 */
	const providerRow = () =>
		selectRow({
			title: "服务商",
			name: "Provider",
			options: [...providerOptions("Provider", []), { value: ADD, label: "+ 添加服务商……" }],
			after: renderPage,
			intercept: value => {
				if (value !== ADD) return false;
				openTemplates();
				return true;
			},
		});

	/** 一份自定义服务商的卡片：名称、接口格式、地址、模型、密钥，高级选项折叠着，最后是删除 */
	const customCard = item => {
		const id = item.cid;
		const field = name => fieldName(id, name);
		const info = formatInfo(item.format);
		const open = Boolean(ui.open["adv:" + id]);
		const changed = ["Vision", "UserAgent", "Headers", "Body", "TokensField"].filter(name => val(field(name)) && val(field(name)) !== "auto").length;
		const toggleAdvanced = () => {
			ui.open["adv:" + id] = !open;
			renderOne("model");
		};
		// 改名字时，上面服务商下拉框里的名字跟着变（原地改文字，不重画整张卡片，免得输入框丢了焦点）
		const picker = providerRow();
		const shown = picker.querySelector(".value");
		const entry = [...picker.querySelector("select").children].find(option => option.value === item.id);
		const rename = text => {
			shown.textContent = text.trim() || "未命名服务商";
			entry.textContent = text.trim() || "未命名服务商";
		};
		const rows = [
			picker,
			textRow({ title: "名称", name: field("Name"), placeholder: "给它起个名字", onedit: rename }),
			selectRow({ title: "接口格式", name: field("Format"), options: view.formats.map(entry => ({ value: entry.id, label: entry.label })), fallback: "openai", after: renderPage }),
			textRow({ title: "地址", name: field("URL"), placeholder: info.urlPlaceholder }),
			textRow({ title: info.modelTitle, name: field("Model"), placeholder: "必填", after: item.format === "azure" ? null : linkButton("选择", () => pickModel("chat")) }),
			secretRow("密钥", item),
			clearKeyRow(item, "model"),
			h(
				"div",
				{
					class: "row disclosure",
					role: "button",
					tabindex: "0",
					"aria-expanded": open ? "true" : "false",
					onclick: toggleAdvanced,
					onkeydown: event => {
						if (event.key !== "Enter" && event.key !== " ") return;
						event.preventDefault();
						toggleAdvanced();
					},
				},
				label("高级选项"),
				h("span", { class: "value" }, changed ? "已设置 " + changed + " 项" : "默认"),
				h("span", { class: "chev" }, icon("chevron", 18)),
			),
		];
		if (open) {
			rows.push(
				selectRow({
					title: "识图能力",
					name: field("Vision"),
					options: [
						{ value: "auto", label: "自动（按能识图处理）" },
						{ value: "yes", label: "能识图" },
						{ value: "no", label: "不能识图" },
					],
					fallback: "auto",
					after: () => {},
				}),
				textRow({ title: "User-Agent", name: field("UserAgent"), placeholder: view.defaults.userAgent }),
				areaRow({ title: "额外请求头", hint: "一行一个「名称: 值」，值只能是英文。", value: val(field("Headers")), placeholder: "HTTP-Referer: https://example.com\nX-Title: Siri", rows: 3, oninput: event => edit(field("Headers"), event.target.value) }),
				areaRow({ title: "额外请求体参数", hint: "写成 JSON 对象，会合并进每次请求；不能覆盖当前接口的模型、提示词或消息字段。\n推理模型想关掉思考，一般在这里加一个参数，具体看服务商的文档。", value: val(field("Body")), placeholder: '{"enable_thinking": false}', rows: 3, oninput: event => edit(field("Body"), event.target.value) }),
			);
			if (item.format === "openai" || item.format === "azure") {
				rows.push(
					selectRow({
						title: "长度字段",
						name: field("TokensField"),
						options: [
							{ value: "", label: "默认（max_tokens）" },
							{ value: "max_tokens", label: "max_tokens" },
							{ value: "max_completion_tokens", label: "max_completion_tokens" },
						],
						after: () => {},
					}),
				);
			}
		}
		rows.push(actionRow(button({ text: "删除这个服务商", small: true, danger: true, onclick: () => deleteCustom(id) })));
		return group("对话模型", rows, info.note + (open ? "\n「长度字段」只在设置了回答长度上限时才会用到。" : ""), MODEL_HINT);
	};

	const modelCard = () => {
		const item = provider();
		if (item.custom) return customCard(item);
		const rows = [providerRow()];
		if (item.missing) return group("对话模型", rows, "这个服务商已经删除了，请重新选一家。", MODEL_HINT);
		if (item.relay) {
			rows.push(textRow({ title: "地址", name: "RelayURL", placeholder: "https://example.com/v1" }));
			rows.push(
				row(
					label("接口格式"),
					segmented(
						[
							{ value: "openai", label: "OpenAI" },
							{ value: "anthropic", label: "Claude" },
						],
						val("RelayFormat") || "openai",
						pick => {
							edit("RelayFormat", pick);
							renderOne("model");
						},
					),
				),
			);
		}
		rows.push(textRow({ title: "模型", name: modelName(item), placeholder: item.model || "必填", onedit: () => renderOne("webSearch"), after: linkButton("选择", () => pickModel("chat")) }));
		rows.push(secretRow("密钥", item), clearKeyRow(item, "model"));
		const note = item.relay
			? (!savedProvider().relay ? "中转是草稿，点「保存」后才会切换；保留原服务商请点「放弃」。\n" : "") + "自己搭的中转不需要密钥时，密钥可以留空。\n地址写到 /v1 为止，只写域名会自动补上 /v1。"
			: "密钥在服务商的开发者平台创建。\n网页版订阅的登录用不了。";
		return group("对话模型", rows, note, MODEL_HINT);
	};

	/** 开关是持久偏好，状态跟随当前表单；换到不支持的主模型时不切换服务商。 */
	const webSearchCard = () => {
		const selected = provider();
		const id = val(modelName(selected)).trim() || selected.model;
		const on = val("EnableWebSearch") === "1";
		const reason = selected.id === "gemini"
			? "Gemini 的 Google 搜索要求同时展示搜索建议，Siri 纯文本回答无法完整呈现。仍用 Gemini 回答，不切换模型。"
			: selected.id !== "deepseek" || !["deepseek-flash", "deepseek-v4-pro"].includes(id)
				? "仅适配内置 DeepSeek 的 deepseek-flash 和 deepseek-v4-pro。不切换模型或借用其他搜索服务。"
				: val("EnableChat") === "0" ? "Siri 对话接管已关闭。"
				: val("ImageProvider") ? "绘图优先，搜索暂停。请在下方绘图中选择「不画图」再保存。"
				: "";
		const toggle = switchControl(on, "联网搜索", next => {
			edit("EnableWebSearch", next ? "1" : "0");
			renderOne("webSearch");
		});
		return card(
			{ title: "联网搜索", hint: "跟随主模型 · 保存一次，后续自动生效", action: toggle },
			list([staticRow("当前设置", reason ? (on ? "已开启 · 暂不生效" : "当前不可用") : on ? (id === "deepseek-v4-pro" ? "V4 Pro 按需搜索" : "Flash 按需搜索") : "已关闭", reason ? "warn" : on ? "good" : "")]),
			reason ? foot(reason) : null,
			foot("仅限 Siri 纯文字对话，不影响识图、写作、绘图或连接测试。搜索词由主模型根据对话生成，模型用量正常计费。请勿发送敏感内容。"),
		);
	};

	const testCard = () =>
		card(
			{ title: "测试连接", hint: "用上面还没保存的设置问一句，看通不通。" },
			list([
				areaRow({ value: ui.testText, placeholder: "问点什么，不填就问「只回复：pong」", rows: 2, oninput: event => (ui.testText = event.target.value) }),
				actionRow(button({ text: "发送测试", primary: true, busy: ui.testBusy, glyph: "play", onclick: runTest })),
				ui.testBusy ? wait("正在等待模型回答，最多 50 秒。") : ui.testResult ? testResultRow(ui.testResult) : null,
			]),
			foot("这里只测试普通对话，不调用联网搜索。要验证联网，请保存后直接问 Siri，再看「最近请求」。测试会使用未保存的提示词，不能证明中转的底层模型身份。"),
		);

	const imageCard = () => {
		const item = imageProvider();
		const chat = provider();
		const rows = [selectRow({ title: "服务商", name: "ImageProvider", options: providerOptions("ImageProvider", [{ value: "", label: "不画图" }]), after: renderPage })];
		if (val("ImageProvider") && !item?.image) return group("绘图", rows, "此服务商或当前接口不支持绘图，请换一家或选「不画图」。");
		if (item) {
			rows.push(textRow({ title: "模型", name: "ImageModel", placeholder: item.image.model || "必填", after: linkButton("选择", () => pickModel("image")) }));
			if (item.image.model) {
				const useDefault = () => {
					edit("ImageModel", "");
					renderOne("image");
				};
				rows.push(row(grow(h("p", { class: "hint" }, "默认：" + item.image.model)), linkButton("用默认模型", useDefault)));
			}
			if (item.id !== chat.id) rows.push(secretRow("密钥", item), clearKeyRow(item, "image"));
			rows.push(areaRow({ value: ui.drawText, placeholder: "画什么，不填就画一只小企鹅", rows: 2, oninput: event => (ui.drawText = event.target.value) }));
			rows.push(actionRow(button({ text: "画一张试试", primary: true, busy: ui.drawBusy, glyph: "image", onclick: runDraw })));
			if (ui.drawBusy) rows.push(wait("正在等待画图，最多 55 秒。"));
			else if (ui.drawResult) {
				const result = ui.drawResult;
				const meta = [result.ok ? "成功" : "失败", result.ms === undefined ? "" : seconds(result.ms), result.label ? result.label + SEP + result.model : "", result.ok ? result.width + "×" + result.height + SEP + Math.round(result.size / 1024) + " KB" : ""].filter(Boolean).join(SEP);
				rows.push(resultRow({ ok: result.ok, meta, body: result.ok ? "" : result.error, image: result.ok ? "data:" + result.mime + ";base64," + result.b64 : null }));
			}
		}
		const same = item && item.id === chat.id ? "和对话用的是同一把密钥。\n" : "";
		const notice = "切换服务商时沿用已填的绘图模型，请核对模型名。\n";
		return group("绘图", rows, item ? same + notice + "对话模型需要支持工具调用，才能自己决定要不要画图。\n图片要小于 9 MB。" : "选一家，就能让 Siri 画图。\n画图和对话用同一家的密钥。", "Siri 对话里让它画图时用。");
	};

	// ---------- 提示词页 ----------

	/** 示例只在界面展示，不会被发送。 */
	const PROMPT_EXAMPLE = "例如：先直接回答；没有足够信息就说不确定，不要编造来源或声称做了未做的操作。";

	/** 三份提示词：每一类请求一份 */
	const PROMPTS = {
		SystemPrompt: { title: "Siri 对话提示词", builtin: () => (val("ImageProvider") ? view.builtin.draw : view.builtin.plain), notes: "用于普通 Siri 对话，也用于「模型 → 测试连接」。自定义时不加内置人设或时钟信息。" },
		ComposePrompt: { title: "写作工具提示词", builtin: () => view.builtin.compose, notes: "只用于写作工具里的「撰写」。自定义时仅加显示所需的固定格式（正文加三条修改建议）。" },
		VisionPrompt: { title: "视觉智能提示词", builtin: () => view.builtin.vision, notes: "只用于视觉智能的识图和续问。可用图片与提示词交给支持识图的配置服务；自定义时不加内置人设或时钟信息。" },
	};

	/** 一份提示词：折叠着只显示是「内置」还是「自定义」，点开才能看和改。未填自定义内容时显示示例，但示例不发给模型 */
	const promptCard = name => {
		const def = PROMPTS[name];
		const builtin = def.builtin();
		const mode = ui.promptMode[name] || (val(name) ? "custom" : "builtin");
		const open = Boolean(ui.open[name]);
		const toggleOpen = () => {
			ui.open[name] = !open;
			renderOne("prompt:" + name);
		};
		const head = h(
			"div",
			{
				class: "card-head click",
				role: "button",
				tabindex: "0",
				"aria-expanded": open ? "true" : "false",
				onclick: toggleOpen,
				onkeydown: event => {
					if (event.key !== "Enter" && event.key !== " ") return;
					event.preventDefault();
					toggleOpen();
				},
			},
			grow(h("h2", {}, def.title), h("p", { class: "hint" }, mode === "custom" ? val(name).trim() ? "自定义" + SEP + Array.from(val(name)).length + " 字" : "尚未填写，仍用内置" : "使用内置")),
			badge(mode === "custom" ? "自定义" : "内置", mode === "custom" ? "accent" : ""),
			h("span", { class: "chev" }, icon("chevron", 18)),
		);
		const body = open
			? [
					list([
						row(
							segmented(
								[
									{ value: "builtin", label: "内置" },
									{ value: "custom", label: "自定义" },
								],
								mode,
								pick => {
									ui.promptMode[name] = pick;
									if (pick === "builtin") edit(name, "");
									renderOne("prompt:" + name);
								},
							),
						),
						mode === "custom" ? areaRow({ value: val(name), placeholder: PROMPT_EXAMPLE, rows: 12, oninput: event => edit(name, event.target.value) }) : areaRow({ value: builtin, rows: 9, readonly: true }),
					]),
					foot((mode === "custom" ? "这里只发你填写的提示词，不会发送占位示例。留空恢复内置。\n" : "内置提示词会附上设备时间。想换成自己的，点「自定义」。\n") + def.notes),
				]
			: [];
		return h("section", { class: "card" + (open ? " open" : "") }, head, ...body);
	};

	// ---------- 接管页 ----------

	const introCard = () => h("div", { class: "intro" }, h("p", {}, "这里决定哪些请求交给你的模型。"), h("p", {}, "靠请求里的 User-Agent 认出是哪个功能发的。"), h("p", {}, "关掉的那一项，原样交给千问。"), h("p", {}, "这三项默认开启，改完要点「保存」。原生账号与截屏确认由 iOS 管理。"));

	/** 一类接管：开关 + 说明（做什么、打开会怎样、关闭会怎样）+ 识别依据。当前的状态那一条会高亮 */
	const featureCard = item => {
		const on = featureOn(item);
		return h(
			"section",
			{ class: "card" },
			h(
				"div",
				{ class: "card-head" },
				chip(FEATURE_ICON[item.id], on ? "" : "muted"),
				grow(h("h2", {}, item.name), h("p", { class: "hint" }, "识别：" + item.basis)),
				switchControl(on, item.name, next => {
					edit(item.arg, next ? "1" : "0");
					renderOne("feature:" + item.id);
				}),
			),
			h("div", { class: "explain" }, h("p", { class: "summary" }, item.summary), h("p", { class: "state" + (on ? " active" : "") }, item.on), h("p", { class: "state" + (on ? "" : " active") }, item.off)),
		);
	};

	// ---------- 设置页 ----------

	const generalCard = () => {
		const levels = [
			["OFF", "关闭"],
			["ERROR", "只记错误"],
			["WARN", "警告（默认）"],
			["INFO", "信息"],
			["DEBUG", "调试"],
			["ALL", "全部"],
		].map(([value, text]) => ({ value, label: text }));
		const rows = [
			textRow({ title: "最多等待（秒）", name: "Timeout", placeholder: String(view.limits.timeout.default), numeric: true }),
			textRow({ title: "回答长度上限", name: "MaxTokens", placeholder: "不限制", numeric: true }),
			textRow({ title: "请求策略", name: "Policy", placeholder: "自动" }),
			textRow({ title: "模型状态格式", name: "AccountText", placeholder: "{model} · {balance}" }),
			selectRow({ title: "日志等级", name: "LogLevel", options: levels, fallback: "WARN", after: () => {} }),
		];
		return group(
			"通用",
			rows,
			"最多等待：要等模型写完才会显示，范围 " + view.limits.timeout.min + " 到 " + view.limits.timeout.max + "。\n请求策略：连不上时，填你的代理策略组名称。\n模型状态格式：仅显示在模块的「概览」，不修改 iOS 账号。可以用 {provider} 服务商、{model} 模型名、{balance} 余额，用「 · 」隔开；某一段是空的就不显示。",
		);
	};

	const maintenanceCard = () => {
		const count = view.saved.filter(name => !name.startsWith("Custom")).length;
		const customs = idsOf(saved).length;
		return card(
			{ title: "维护" },
			list([actionRow(button({ text: "清除统计", onclick: clearStats }), button({ text: "恢复为" + source.name, danger: true, onclick: resetAll }))]),
			foot([count ? "面板里保存了 " + count + " 项设置，它们优先于" + source.name + "。" : "还没有在面板里保存过设置，现在用的都是" + source.name + "。", customs ? "另有 " + customs + " 个自定义服务商，恢复时会保留。" : ""].filter(Boolean).join("\n")),
		);
	};

	const aboutCard = () => card({ title: "关于" }, list([staticRow("版本", view.version || "开发版"), staticRow("运行位置", "本机（" + tool + " 本地）")]), foot("接管的请求在本机处理，不会发给千问。\n只有你选的模型服务商会收到问题。"));

	// ---------- 外观 ----------

	// 没有 siriGlass（旧页面、测试）就不显示「外观」
	const glassApi = () => (typeof siriGlass === "undefined" ? null : siriGlass);
	const LOOK_SLIDERS = [
		{ key: "depth", title: "深度", step: 0.01 },
		{ key: "bend", title: "弯曲度", step: 0.05 },
		{ key: "dispersion", title: "色散", step: 0.05 },
		{ key: "zoom", title: "缩放", step: 0.01 },
		{ key: "frost", title: "磨砂", step: 0.01 },
	];

	// 拖动时只更新数字和填充，不重画整张卡片（重画会打断拖动）
	const sliderRow = ({ key, title, step }, api, look) => {
		const [low, high] = api.ranges()[key];
		const output = h("span", { class: "value" }, look[key].toFixed(2));
		const paint = value => input.style?.setProperty("--p", ((value - low) / (high - low)) * 100 + "%");
		const input = h("input", {
			type: "range",
			min: low,
			max: high,
			step,
			"aria-label": title,
			disabled: !look.on,
			oninput: () => {
				const value = Number(input.value);
				api.set({ [key]: value });
				output.textContent = value.toFixed(2);
				paint(value);
			},
			value: look[key],
		});
		paint(look[key]);
		return h("div", { class: "row block slider" }, h("div", { class: "slider-head" }, label(title), output), input);
	};

	const lookCard = () => {
		const api = glassApi();
		if (!api) return null;
		if (api.supported() === false) return card({ title: "外观" }, foot(["玻璃折射用不了，现在用的是普通毛玻璃。", api.failure() ? "原因：" + api.failure() : ""].filter(Boolean).join("\n")));
		const look = api.look();
		const flip = (key, name) =>
			row(
				grow(label(name)),
				switchControl(look[key], name, next => {
					api.set({ [key]: next });
					renderOne("look");
				}),
			);
		const reset = () => {
			api.reset();
			renderOne("look");
		};
		return card(
			{ title: "外观", hint: "调玻璃的样子，马上看得到。" },
			list([flip("on", "玻璃折射"), flip("motion", "动态背景"), ...LOOK_SLIDERS.map(item => sliderRow(item, api, look)), actionRow(button({ text: "恢复默认", onclick: reset }))]),
			foot("深度、弯曲度、色散、缩放、磨砂要先打开「玻璃折射」。\n动态背景会让色块一直飘，更费电。\n这些只改外观，保存在当前浏览器里。"),
		);
	};

	// ---------- 应用壳：页面、头部、导航 ----------

	/** 页面 → 里面的卡片（id 就是 renderOne 用的名字） */
	const PAGES = [
		{ id: "overview", label: "概览", glyph: "home", cards: ["hero", "stats", "takeover", "history"] },
		{ id: "models", label: "模型", glyph: "cpu", cards: ["model", "webSearch", "test", "image"] },
		{ id: "prompts", label: "提示词", glyph: "text", cards: ["prompt:SystemPrompt", "prompt:ComposePrompt", "prompt:VisionPrompt"] },
		{ id: "features", label: "接管", glyph: "toggle", cards: ["intro", "feature:vision", "feature:compose", "feature:chat"] },
		{ id: "settings", label: "设置", glyph: "sliders", cards: ["look", "general", "maintenance", "about"] },
	];

	const BUILDERS = { hero: heroCard, stats: statsCard, takeover: takeoverCard, history: historyCard, model: modelCard, webSearch: webSearchCard, test: testCard, image: imageCard, intro: introCard, look: lookCard, general: generalCard, maintenance: maintenanceCard, about: aboutCard };

	/** 按 id 生成一张卡片 */
	const build = id => {
		if (id.startsWith("prompt:")) return promptCard(id.slice(7));
		if (id.startsWith("feature:")) return featureCard(view.features.find(item => item.id === id.slice(8)));
		return BUILDERS[id]();
	};

	const logo = () => h("span", { class: "logo" }, icon("bolt", 20));

	/** 右上角的状态：没配好 / 接管项有关着的 / 运行中 */
	const statusPill = () => {
		if (!view.config.ok) return { text: "未配置", tone: "bad" };
		const off = view.features.filter(item => !item.enabled).length;
		if (off === 0) return { text: "运行中", tone: "good" };
		return { text: off === view.features.length ? "已全部关闭" : "部分已关闭", tone: "warn" };
	};

	const headerKids = () => {
		const pill = statusPill();
		const page = PAGES.find(item => item.id === ui.page);
		return [
			h("div", { class: "brand" }, logo(), h("div", { class: "brand-text" }, h("p", { class: "app-name" }, "Siri 大模型"), h("p", { class: "sub" }, view.config.label ? view.config.label + SEP + view.config.model : "还没选好服务商"))),
			h("h1", { class: "page-title" }, page.label),
			h("span", { class: "pill " + pill.tone }, pill.text),
		];
	};

	const navKids = () => [
		h("div", { class: "side-brand" }, logo(), h("span", { class: "brand-text" }, "Siri 大模型", h("span", { class: "side-version" }, view.version || "开发版"))),
		...PAGES.map(item => h("button", { type: "button", class: "tab", "aria-current": item.id === ui.page ? "page" : null, onclick: () => go(item.id) }, h("span", { class: "ico" }, icon(item.glyph, 22)), h("span", { class: "tab-label" }, item.label))),
	];

	/** 应用壳的三个部分，和当前页面里每张卡片的容器 */
	const chrome = {};
	const slots = new Map();

	/** 重画整个应用壳和当前页面（保存、恢复这类会改变设置的操作之后用） */
	function renderAll() {
		chrome.header = h("header", { class: "appbar" });
		chrome.nav = h("nav", { class: "tabs", "aria-label": "页面" });
		chrome.page = h("div", { class: "page" });
		app.replaceChildren(h("div", { class: "shell" }, chrome.nav, h("main", { class: "main" }, chrome.header, chrome.page)));
		renderChrome();
		renderPage();
	}

	function renderChrome() {
		chrome.header.replaceChildren(...headerKids());
		chrome.nav.replaceChildren(...navKids());
	}

	/** 重画当前页面里的全部卡片（服务商这类会改变页面结构的选项变化时用） */
	function renderPage() {
		slots.clear();
		chrome.page.replaceChildren(
			...PAGES.find(item => item.id === ui.page).cards.flatMap(id => {
				const node = build(id);
				if (!node) return [];
				const slot = h("div", { class: "slot" }, node);
				slots.set(id, slot);
				return [slot];
			}),
		);
	}

	/** 只重画一张卡片（不打断别处正在输入的内容）；这张卡片不在当前页面、或者页面已经过期时什么也不做 */
	function renderOne(id) {
		if (view) slots.get(id)?.replaceChildren(build(id));
	}

	/** 换到另一个页面。草稿不受影响 */
	function go(id) {
		ui.page = id;
		renderChrome();
		renderPage();
		if (typeof window !== "undefined") window.scrollTo(0, 0);
	}

	// ---------- 保存栏、提示、过期 ----------

	const countEl = h("span", { class: "count" });
	const saveButton = h("button", { type: "button", class: "btn primary small", onclick: () => save() }, "保存");
	const discardButton = h("button", { type: "button", class: "btn small", onclick: () => discard() }, "放弃");
	const bar = h("div", { class: "savebar", role: "region", "aria-label": "未保存的修改" }, countEl, discardButton, saveButton);
	const toastEl = h("div", { class: "toast", role: "status" });
	layer.append(bar, toastEl);

	function syncBar() {
		const count = Object.keys(draft).length;
		bar.classList.toggle("show", count > 0 && view !== null);
		countEl.textContent = count + " 项未保存";
		saveButton.disabled = discardButton.disabled = pendingEdits !== null;
	}

	function toast(message, tone) {
		toastEl.textContent = message;
		toastEl.className = "toast show " + (tone || "");
		clearTimeout(toastTimer);
		toastTimer = setTimeout(
			() => {
				toastEl.className = "toast";
			},
			tone === "bad" ? 6000 : 2200,
		);
	}

	/** 没有设置数据可以显示时（载入中、过期、连不上）整个页面换成一张说明 */
	function notice(title, message) {
		app.replaceChildren(h("main", { class: "notice" }, logo(), h("h1", {}, title), h("p", {}, message)));
	}

	function expire() {
		view = null;
		closeSheet();
		syncBar();
		notice("链接已过期", "回到 iOS 设置，点千问的「反馈与申诉」。\n会重新打开设置面板。");
	}

	async function save(reset = false) {
		if (pendingEdits) return;
		pendingEdits = new Map();
		syncBar();
		const result = reset ? await api("reset") : await api("save", { set: draft });
		const edits = pendingEdits;
		pendingEdits = null;
		if (!view) return;
		if (!result.ok) {
			syncBar();
			return toast(result.error, "bad");
		}
		view = result;
		draft = {};
		ui.promptMode = {};
		// 重新与本次实际保存的值比较。即使用户改回提交前的原值，也不能漏掉。
		for (const [name, { value, clearKey }] of edits) edit(name, value, clearKey);
		renderAll();
		syncBar();
		const message = reset ? "已恢复" : "已保存";
		toast(Object.keys(draft).length ? message + "，后续修改尚未保存" : message);
		if (!reset) refreshBalance();
	}

	function discard() {
		draft = {};
		ui.promptMode = {};
		renderPage();
		syncBar();
	}

	// ---------- 操作 ----------

	/** 把接口返回的运行信息放进 view，并重画受影响的卡片（不动设置项，不打断正在输入的内容） */
	function applyRuntime(result) {
		Object.assign(view, { status: result.status, config: result.config, stats: result.stats, history: result.history });
		for (const id of ["hero", "stats", "takeover", "history"]) renderOne(id);
		chrome.header.replaceChildren(...headerKids());
	}

	async function reloadStatus() {
		const result = await api("state");
		if (result.ok && view) applyRuntime(result);
	}

	async function refreshBalance() {
		if (!view || !view.status.balanceSupported) return;
		ui.balanceBusy = true;
		renderOne("hero");
		const result = await api("balance");
		ui.balanceBusy = false;
		if (result.ok && view) {
			view.status.balance = result.balance;
			if (result.accountName) view.status.accountName = result.accountName;
		}
		if (view) {
			renderOne("hero");
			renderOne("stats");
		}
	}

	async function runTest() {
		if (ui.probeBusy) return toast("请等待模型列表的测试完成。");
		ui.testBusy = true;
		ui.testResult = null;
		renderOne("hero");
		renderOne("test");
		ui.testResult = await api("test", { values: draft, prompt: ui.testText });
		ui.testBusy = false;
		ui.sheet?.syncProbes?.();
		renderOne("hero");
		renderOne("test");
		reloadStatus();
	}

	async function runDraw() {
		if (ui.probeBusy) return toast("请等待模型列表的测试完成。");
		ui.drawBusy = true;
		ui.drawResult = null;
		renderOne("image");
		ui.drawResult = await api("draw", { values: draft, prompt: ui.drawText });
		ui.drawBusy = false;
		ui.sheet?.syncProbes?.();
		renderOne("image");
	}

	async function clearStats() {
		if (!(await ask("清除统计", "清除累计次数、请求记录、最近一次请求和测试结果？", { confirm: "清除" }))) return;
		const result = await api("clear-stats");
		if (!result.ok) return toast(result.error, "bad");
		ui.testResult = null;
		applyRuntime(result);
		toast("已清除");
	}

	async function resetAll() {
		if (!(await ask("恢复为" + source.name, "清掉面板里保存的设置，" + source.reset + "？\n自定义服务商会保留。", { confirm: "恢复", danger: true }))) return;
		await save(true);
	}

	// ---------- 弹层：选择模型、添加服务商 ----------

	function closeSheet() {
		ui.sheet?.dismissConfirm?.();
		ui.sheet = null;
		layer.querySelector(".sheet-mask")?.remove();
	}

	/** 从底部弹出一层（点遮罩或「取消」收起），返回放内容的容器 */
	function openSheet(title, tools) {
		const body = h("div", { class: "sheet-body" });
		const mask = h(
			"div",
			{
				class: "mask bottom sheet-mask",
				onclick: event => {
					if (event.target === mask) closeSheet();
				},
			},
			h("div", { class: "sheet", role: "dialog", "aria-label": title }, h("div", { class: "sheet-head" }, h("strong", {}, title), linkButton("取消", closeSheet)), tools, body),
		);
		layer.querySelector(".sheet-mask")?.remove();
		layer.append(mask);
		return body;
	}

	/**
	 * 向服务商取模型列表，弹出来让用户点选。
	 * 选对话模型时，名字看起来不是对话的（嵌入、语音、画图……）默认藏起来，列表最后有一行可以展开。
	 */
	async function pickModel(target) {
		const chat = target === "chat";
		const selected = provider();
		const name = chat ? modelName(selected) : "ImageModel";
		const sheet = { target, query: "", models: [], hidden: [], showAll: false };
		const results = new Map();
		const controls = new Map();
		const eligible = new Set();
		let candidates = [];
		let batch = null;
		let confirming = false;
		const busy = () => Boolean(ui.probeBusy || ui.testBusy || ui.drawBusy || confirming);
		ui.sheet = sheet;
		const items = h("div", { class: "list boxed" });
		const search = h("input", {
			type: "search",
			class: "search",
			placeholder: "搜索",
			"aria-label": "搜索模型",
			autocomplete: "off",
			autocapitalize: "off",
			autocorrect: "off",
			spellcheck: "false",
			oninput: () => {
				if (batch?.active || confirming) return;
				batch = null;
				sheet.query = search.value;
				sheet.expanded = false;
				body.scrollTop = 0;
				fill();
			},
		});
		// 搜索和操作条在列表滚动区域之外，翻到任意一项都能看到进度、随时停止。
		const tools = h("div", { class: "sheet-tools" });
		const status = h("p", { class: "batch-status" });
		const detail = h("p", { class: "batch-detail", id: "batch-note" });
		const progress = h("progress", { class: "batch-progress", "aria-label": "本轮已测试数量" });
		const action = h("button", {
			type: "button",
			"aria-describedby": "batch-note",
			onclick: event => {
				if (ui.sheet !== sheet || event.detail > 1) return;
				if (!batch?.active) return probe(candidates.slice(), true);
				batch.stopped = true;
				syncBatch();
			},
		});
		const bar = h("div", { class: "probe-batch" }, h("div", { class: "grow", role: "status", "aria-atomic": "true" }, status, detail, progress), action);
		const body = openSheet("选择模型", tools);
		body.append(wait("正在向服务商获取模型列表……"));

		function syncBatch() {
			const active = Boolean(batch?.active);
			const count = candidates.length;
			search.disabled = active || confirming;
			action.disabled = active ? batch.stopped : busy() || !count;
			action.className = "btn batch-action " + (active ? "danger" : "primary");
			action.textContent = active ? (batch.stopped ? "停止中" : "停止") : (sheet.query.trim() ? "测试筛选" : "全部测试") + "（" + count + "）";
			progress.hidden = !active;
			if (batch) {
				const { done, total, success } = batch;
				const phase = active ? "已测" : done === total ? "已完成" : "已停止";
				status.textContent = phase + " " + done + "/" + total + SEP + "成功 " + success + SEP + "失败 " + (done - success);
				progress.max = total;
				progress.value = done;
			} else {
				status.textContent = count ? "逐个测试，不切换模型" : "没有可测试的对话模型";
			}
			detail.classList.toggle("current", active && !batch.stopped);
			if (active) {
				detail.textContent = batch.stopped
					? (sheet.pending ? "已停止排队，等待当前请求返回" : "已停止排队")
					: (sheet.pending ? "正在测试：" + sheet.pending : "下一项：" + batch.ids[batch.done]);
			} else {
				const left = batch && batch.done < batch.total ? "剩余 " + (batch.total - batch.done) + " 个未测" : "每项 1 次请求";
				detail.textContent = count ? left + "，可能计费" : "试试其他搜索词";
			}
			detail.setAttribute("title", detail.textContent);
		}

		// 结果只属于当前列表；搜索后按模型名恢复。每项完成时只刷新这一行。
		function syncRow(id) {
			const row = controls.get(id);
			if (!row) return;
			const { control, pick, line } = row;
			pick.disabled = Boolean(batch?.active || confirming);
			if (!control) return;
			const result = results.get(id);
			const waiting = sheet.pending === id;
			control.disabled = busy();
			control.textContent = waiting ? "测试中" : result ? "重测" : "测试";
			control.setAttribute("aria-label", control.textContent + " " + id);
			line.className = "probe-result" + (!result || waiting ? "" : result.ok ? " good" : " bad");
			if (waiting) line.textContent = "等待文本回复…";
			else if (result) {
				const elapsed = Number.isFinite(result.ms) ? (result.ms < 1000 ? result.ms + " ms" : seconds(result.ms)) : "";
				const count = result.total > 1 ? result.success + "/" + result.total + " 次成功" : "";
				line.textContent = [result.ok ? "已连通" : result.error || "测试失败", elapsed, count].filter(Boolean).join(SEP);
			}
		}

		sheet.syncProbes = () => {
			if (!chat) return;
			syncBatch();
			for (const id of controls.keys()) syncRow(id);
		};

		async function probe(ids, all = false) {
			if (ui.sheet !== sheet || busy() || !ids.length) return;
			if (all && ids.length > 50) {
				confirming = true;
				sheet.syncProbes();
				const confirmed = await ask("逐个测试 " + ids.length + " 个模型？", "最多发送 " + ids.length + " 次文本请求，可能产生费用。也可以先搜索缩小范围。停止或关闭列表后，不再发起下一项。", { confirm: "开始测试", owner: sheet });
				confirming = false;
				if (ui.sheet !== sheet) return;
				sheet.syncProbes();
				if (!confirmed || busy()) return;
			}
			// 整轮（含两项间的间隔）只占一把锁，使用打开列表时的草稿，不改设置或概览。
			ui.probeBusy = true;
			batch = all ? { ids, total: ids.length, done: 0, success: 0, active: true, stopped: false } : null;
			try {
				sheet.syncProbes();
				for (const id of ids) {
					if (ui.sheet !== sheet || (all && batch.stopped)) break;
					sheet.pending = id;
					syncRow(id);
					if (all) syncBatch();
					const result = await api("probe", { model: id, values });
					sheet.pending = null;
					if (ui.sheet !== sheet) break;
					const old = results.get(id);
					const ok = result?.ok === true && result.model === id;
					results.set(id, { ok, ms: result?.ms, error: result?.error, total: (old?.total || 0) + 1, success: (old?.success || 0) + Number(ok) });
					if (!all) break;
					batch.done++;
					if (ok) batch.success++;
					if (batch.stopped || batch.done === batch.total) break;
					syncRow(id);
					syncBatch();
					await new Promise(resolve => setTimeout(resolve, 300));
				}
			} finally {
				if (all) batch.active = false;
				ui.probeBusy = false;
				sheet.pending = null;
				// 关闭再打开时只解除新列表的锁，不展示旧请求的结果。
				ui.sheet?.syncProbes?.();
			}
		}

		function modelRow(id) {
			const pick = h("button", {
				type: "button",
				class: "row pick",
				onclick: () => {
					if (ui.sheet !== sheet || batch?.active || confirming) return;
					edit(name, id);
					closeSheet();
					renderOne(chat ? "model" : "image");
					if (chat) renderOne("webSearch");
				},
			}, id);
			if (!chat) return pick;
			if (!eligible.has(id)) {
				controls.set(id, { pick });
				return pick;
			}
			const line = h("div", { class: "probe-result", role: "status" });
			const control = h("button", { type: "button", class: "probe", onclick: () => probe([id]) });
			controls.set(id, { control, pick, line });
			return h("div", { class: "probe-row" }, grow(pick, line), control);
		}

		function fill() {
			controls.clear();
			const query = sheet.query.trim().toLowerCase();
			const pool = sheet.showAll ? [...sheet.models, ...sheet.hidden].sort() : sheet.models;
			const shown = pool.filter(id => id.toLowerCase().includes(query));
			// 候选集取自完整搜索结果，不受已渲染行数或「显示另外」的影响。
			candidates = shown.filter(id => eligible.has(id));
			const rows = shown.length
				? (sheet.expanded ? shown : shown.slice(0, 200)).map(modelRow)
				: [h("div", { class: "row wait" }, pool.length || sheet.hidden.length ? "没有匹配的模型" : "服务商没有返回任何模型")];
			if (!sheet.expanded && shown.length > 200) {
				rows.push(h("button", { type: "button", class: "row link-row", onclick: () => {
					sheet.expanded = true;
					fill();
				} }, "显示剩余 " + (shown.length - 200) + " 个模型"));
			}
			if (sheet.hidden.length && !sheet.showAll) {
				rows.push(
					h(
						"button",
						{
							type: "button",
							class: "row link-row",
							onclick: () => {
								sheet.showAll = true;
								fill();
							},
						},
						"显示另外 " + sheet.hidden.length + " 个（嵌入、语音、画图等）",
					),
				);
			}
			sheet.syncProbes();
			items.replaceChildren(...rows);
		}

		const values = { ...draft, Provider: selected.id };
		const result = await api("models", { values: draft, target });
		if (ui.sheet !== sheet) return;
		if (!result.ok) {
			body.replaceChildren(h("p", { class: "sheet-note bad" }, result.error));
			return;
		}
		sheet.models = [...new Set(result.models)];
		sheet.hidden = result.hidden || [];
		body.replaceChildren();
		if (chat && sheet.models.length) {
			// 后端已按用途分组；只加入能通过模型名称校验的对话项。
			for (const id of sheet.models) {
				if (id && id.length <= 200 && !/[\s\u0000-\u001f\u007f]/.test(id) && !sheet.hidden.includes(id)) eligible.add(id);
			}
			tools.append(search, bar);
			if (sheet.models.length + sheet.hidden.length >= 500) body.append(h("p", { class: "probe-hint" }, "列表最多读取 500 个型号，仅测试列表中的对话模型。"));
		} else body.append(search);
		body.append(items);
		fill();
	}

	/** 添加服务商：弹出模板列表，点一个就照它新建一份自定义服务商（还只是草稿，点「保存」才写入） */
	function openTemplates() {
		ui.sheet = { target: "templates" };
		const body = openSheet("添加服务商");
		for (const group of ["通用", "常用服务", "本机"]) {
			body.append(
				h("p", { class: "group-title" }, group),
				h(
					"div",
					{ class: "list boxed" },
					view.templates
						.filter(item => item.group === group)
						.map(item =>
							h(
								"button",
								{ type: "button", class: "row tpl", onclick: () => addCustom(item) },
								grow(h("p", { class: "l1" }, item.name), h("p", { class: "l2" }, [item.name === formatInfo(item.format).label ? "" : formatInfo(item.format).label, item.note || item.url.replace(/^https?:\/\//, "")].filter(Boolean).join(SEP))),
								h("span", { class: "chev" }, icon("chevron", 16)),
							),
						),
				),
			);
		}
	}

	/** 照模板新建一份自定义服务商，并选用它；名字和已有的重复时加个序号 */
	function addCustom(template) {
		const ids = idsOf(val);
		closeSheet();
		if (ids.length >= view.limits.custom) return toast("最多添加 " + view.limits.custom + " 个自定义服务商。", "bad");
		let id = "";
		while (!id || ids.includes(id) || idsOf(saved).includes(id)) id = (Math.random().toString(36).slice(2) + "000000").slice(0, 6);
		const names = ids.map(other => val(fieldName(other, "Name")));
		let name = template.name;
		for (let number = 2; names.includes(name); number++) name = template.name + " " + number;
		edit("CustomIds", [...ids, id].join(","));
		edit(fieldName(id, "Name"), name);
		edit(fieldName(id, "Format"), template.format);
		if (template.url) edit(fieldName(id, "URL"), template.url);
		edit("Provider", "custom:" + id);
		renderPage();
	}

	/** 删除一份自定义服务商：先问一句；只是改草稿（把它从编号清单里去掉），点「保存」才真的删（它的设置、密钥由保存时一起清掉） */
	async function deleteCustom(id) {
		const name = customItem(id, val).label;
		if (!(await ask("删除服务商", "把「" + name + "」从列表里去掉？\n点「保存」后才真的删除，点「放弃」可以恢复。", { confirm: "删除", danger: true }))) return;
		for (const field of view.customFields) {
			delete draft[fieldName(id, field)];
			pendingEdits?.delete(fieldName(id, field));
		}
		edit("CustomIds", idsOf(val).filter(other => other !== id).join(","));
		if (val("Provider") === "custom:" + id) edit("Provider", view.providers[0].id);
		if (val("ImageProvider") === "custom:" + id) edit("ImageProvider", "");
		renderPage();
	}

	// ---------- 启动 ----------

	// 浏览器把页面放入往返缓存时，也不能让未发送的测试在返回后继续。
	globalThis.addEventListener?.("pagehide", closeSheet);
	notice("正在载入", "稍等一下……");
	(async () => {
		const result = await api("state");
		if (!result.ok) {
			// 过期的提示已经由 api 画好了，只有还停在「载入中」才换成失败的原因
			if (view === null && app.querySelector("h1")?.textContent === "正在载入") notice("打不开", result.error || "加载失败。");
			return;
		}
		view = result;
		renderAll();
		syncBar();
		refreshBalance();
		// 中途画不了时，「外观」卡片换成说明
		const glass = glassApi();
		let drawable = glass?.supported();
		glass?.subscribe(() => {
			if (glass.supported() === drawable) return;
			drawable = glass.supported();
			renderOne("look");
		});
	})();
}
