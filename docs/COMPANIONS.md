# Siri-LLM x 三端试用

仓库 install 目录中的四种客户端配置使用同一版本脚本。改的是客户端加载格式，不是模型接口、原生账号或 iOS 确认方式。使用前备份原配置，关闭同类旧版，选一套测试；不要把密钥填进订阅地址或导入文件。请自己决定是否向所选服务发出图片，先用不含隐私的问题和照片。

## 先用不需要上传文件的方式试

| 客户端 | 文件与步骤 |
|---|---|
| **Loon** | 将「licensed-scripts」里的 request、image、web 三个 JS 放进 Loon 的本地脚本目录。照「local-configs/Siri.LLM.loon.local.txt」合并脚本与主机名到测试配置的对应段，不替换整个配置。本地方式没有插件参数，在网页设置面板里填。 |
| **Quantumult X** | 将同样三个 JS 放进「文件 → 我的 iPhone（或 iCloud Drive）→ Quantumult X → Scripts」。把「local-configs/Siri.LLM.quanx.local.conf」的规则合并到测试配置的 [rewrite_local]，主机名合并到已有 [mitm]，不要重复创建段。只在网页设置面板配置模型。QX 的反馈入口和面板页不等待请求体，已有的面板 API 才等请求体。 |
| **Stash** | 在「配置 → 覆写」添加「local-configs/Siri.LLM.stash.offline.stoverride」。这份覆写内置脚本，不需要额外托管；使用 Stash 5.0 或更高版本以支持覆写参数。设置也可以在网页面板保存。 |

Loon 本地片段及 QX 本地片段不是完整网络配置。保留你原来的网络设置；仅用于已有授权的测试配置。QX 对关闭接管的类别使用它原有的原服务转发分支，不保证和 Surge 的直接放行完全等效；若要恢复 QX 原生路径，停用这一套重写。

## 插件与订阅格式

- **Loon 插件**：pinned-configs/Siri.LLM.lpx，沿用该插件已有的 Loon 3.5.1 (978)+ 声明与旧式参数。Loon 的「插件 → 添加 URL」需要能读取 .lpx 的 HTTPS 地址。
- **Quantumult X 远程重写**：pinned-configs/Siri.LLM.quanx.remote.conf。它是无段名的重写资源，需可下载的 HTTPS 地址，才能添加到「重写资源」或 [rewrite_remote]。不要把完整本地片段当成远程资源，也不要以资源解析器改写规则。
- **Stash 远程覆写**：pinned-configs/Siri.LLM.stoverride，可导入本地文件，脚本仍从固定公开提交下载。添加远程覆写则需要它自己的 HTTPS 文件地址。
- 仓库 install 目录中的脚本 URL 指向本仓库 **固定提交**，不是私有库地址。下文涉及的 pinned-configs 等目录是本地测试包目录，与 install 目录分开。若要自行托管，替换「hosting-templates」里的 example.invalid 目录指向自己托管的「licensed-scripts」，再发布配置文件。不要用 GitHub 私库链接冒充免登录订阅。

## 验证与来源

在 **iOS 设置 → 千问 → 反馈与申诉** 打开模块网页面板。打开「概览」，核对面板脚本版本。问一句无隐私的问题，再打开「最近请求」确认该条也写着同一脚本版本。测试图片时先看系统确认和当前实际选用的服务。从模块概览可复制一条脱敏诊断；不要分享完整请求、照片、密钥或日志。

三种配置对照官方文档及模拟客户端执行验证；没有做 Loon、Quantumult X、Stash 真机导入或模型实网验证。account 仅为旧配置兼容，本包没有任何原生账号改写条目，也没有修改 iOS 确认。

上游 Siri-LLM 由 baby (Yu9191) 发布，MIT；编译时验证引入的第三方依赖只有 @nsnanocat/util 2.7.5（Apache-2.0）。见本包 LICENSE、NOTICE、licenses/NSNanoCat-util.txt；licensed-scripts 的每个 JS 也包含许可。

参考：[Loon 插件](https://nsloon.app/docs/Plugin/) ｜ [Loon 脚本](https://nsloon.app/en/docs/Script/script_v2/) ｜ [Quantumult X 示例配置](https://github.com/crossutility/Quantumult-X/blob/master/sample.conf) ｜ [Quantumult X 远程重写样例](https://github.com/crossutility/Quantumult-X/blob/master/sample-import-rewrite.snippet) ｜ [Stash 覆写](https://stash.wiki/en/configuration/override) ｜ [Stash 管理脚本](https://stash.wiki/en/script/manage-script)
