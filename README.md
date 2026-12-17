# Siri-LLM x

让 Siri 在支持的问答、视觉和写作场景中，使用你自己配置的大模型。这个仓库只维护 **Siri-LLM**，不包含上游仓库里的其他代理脚本。普通 Siri 指令仍由 Siri 处理，不是每个问题都会转给自定义模型。

- **原作者**：baby（Yu9191），原项目见 [githubdulong/Script · BabyBackup/siri-llm](https://github.com/githubdulong/Script/tree/master/BabyBackup/siri-llm)。
- **修改及维护**：[酥脆（@sucvvi）](https://github.com/sucvvi)。
- **版本**：`1.6.2-x.9`，基于[上游 1.6.2](https://github.com/githubdulong/Script/tree/e4f002ae48fc294ad190370ae8eb2d819dad1d7e/BabyBackup/siri-llm)。这是独立衍生版，不是上游官方发布。

## 安装

复制对应链接到客户端的导入入口。测试前先停用旧版或同类规则，不要同时开启两份。

| 客户端 | 安装文件 | 导入方式 |
| --- | --- | --- |
| Surge | [模块 .sgmodule](https://raw.githubusercontent.com/sucvvi/siri-llm-x/main/install/Siri.LLM.sgmodule) | 模块 → 从 URL 安装 |
| Loon | [插件 .lpx](https://raw.githubusercontent.com/sucvvi/siri-llm-x/main/install/Siri.LLM.lpx) | 插件 → 添加 URL |
| Quantumult X | [远程重写](https://raw.githubusercontent.com/sucvvi/siri-llm-x/main/install/Siri.LLM.quanx.remote.conf) | 重写资源 → 添加；不要当作完整配置文件 |
| Stash | [覆写 .stoverride](https://raw.githubusercontent.com/sucvvi/siri-llm-x/main/install/Siri.LLM.stoverride) | 覆写 → 从 URL 添加；参数表单需 Stash 5.0+ |

旧 Surge 安装地址仍可使用，不必为此重装。安装配置与运行脚本分开更新；每份新配置指向固定的脚本提交，便于核对实际加载版本。更多步骤见[三端使用说明](docs/COMPANIONS.md)。

## 改了什么，有什么效果

| 改动 | 效果 |
| --- | --- |
| 一键测试全部或搜索匹配的对话模型 | 逐个发送，实时查看进度、成功数和失败数；滑动列表仍可停止 |
| 对话模型列表增加逐项文本测试 | 无需切换或保存就能看耗时和失败原因；在同一列表内手动重测可看成功次数 |
| 统一 Mac 宽屏侧栏和顶栏，标题与正文对齐，侧栏展示当前脚本版本 | 窗口缩小时导航可滚动，手机仍用底部标签栏 |
| 修复续聊的本地会话读取错误，并区分首次发图和复用上一轮图片 | 会话读取失败不会直接让整个请求崩掉；收不到有效图片时明确提示，不让模型猜图 |
| 不再改写原生账号信息 | 保留 Siri 原有的账号与截图发送确认；版本和模型状态在模块面板里看 |
| 面板可编辑中转地址、密钥和模型；连接测试可使用未保存的配置 | 不用反复改代理配置，可先测通再保存 |
| 自定义提示词按对话、视觉、写作分别传递 | 不再拼上模块预设角色；写作只保留接口所需的输出格式。保留上游拒答，不把空回复当成功 |
| 面板和「最近请求」显示完整脚本版本、实际回复来源与带图状态 | 能判断是否更新成功，区分配置服务回复、模块本地提示和原样放行。诊断复制不包含问题、图片或密钥 |
| 增加三个客户端的独立安装格式 | Loon 用插件、Quantumult X 用远程重写、Stash 用覆写。QX 的无请求体面板入口和需要正文的 API 分开处理 |

## 使用与验证

先确认系统的 Apple 智能与千问扩展能正常工作，并按客户端说明启用必要的请求处理。可先用不含隐私的文本问一句「嘿 Siri，问千问，帮我写两句活动开场词」。iOS 的面板入口是「设置 → 千问 → 反馈与申诉」；问过一次后，在「概览 → 最近请求」检查脚本版本和回复来源。自定义服务收到的是你选定发送的内容，先用无隐私的文字或小图测试，不要分享完整请求、图片或密钥。

**先测再选**：打开「模型 → 对话模型 → 模型 → 选择」。每个被测试的型号会发出一次短文本请求，**可能产生上游费用**。测试不会切换或保存模型。

- 测一个：点型号右侧的「测试」或「重测」。再次测试同一项会累计显示成功次数。
- 测一批：点「全部测试」按顺序测试列表里的对话模型；也可以先搜索（例如 `gemini`），点「测试筛选」只测匹配项。按钮显示本轮数量，已测过的型号也会再测一次。超过 50 项时先确认；列表最多读取 500 个型号。展开其他类型的模型不会把绘图、嵌入等非对话项加入队列。
- 看结果：顶部显示当前型号、进度和成功/失败数。每个型号返回后再依次测试下一项，不自动重试。点「停止」保留已有结果，已发出的请求仍会完成；关闭列表会停止后续测试并清空本次列表记录。

测试使用当前服务商的地址、密钥和未保存设置，保留常用推理参数，不带 Siri 对话、自定义提示词、图片或工具。搜索不会清空各行结果，也不改概览里的「最近测试」。想切换时点模型名，再点「保存」。

「已连通」表示本次收到了非空文本，不代表模型长期稳定、支持识图或可核验底层身份。原「测试连接」仍可用自己的问题与对话提示词试用；绘图模型请用「画一张试试」。

**验证范围**：旧版 Surge 在 iOS、macOS 有实机反馈；本次 x.9 面板使用云端浏览器及模拟上游验证，未在原生 Mac 或 iPhone 上实测。Loon、Quantumult X、Stash 已通过配置检查与模拟运行，尚无三端实机验证。完整回归测试 698 项通过、4 项因缺真机样本跳过。QX 关闭接管时的转发不等同于 Surge 的原生放行；想恢复原生流程，请停用该重写。

## 构建

需要 Node.js 20.3+。构建不会自动上传文件。

```sh
npm ci --ignore-scripts --audit=false --fund=false --registry=https://registry.npmjs.org --replace-registry-host=always
npm test
npm run build
```

## 许可

保留原作者版权及 [MIT 许可](LICENSE)。编译脚本包含 VirgilClyne（NSNanoCat）的 `@nsnanocat/util`，使用 Apache 2.0，详见 [NOTICE](NOTICE) 和[许可全文](licenses/NSNanoCat-util.txt)。
