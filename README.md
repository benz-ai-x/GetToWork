# Get To Work

在 DeepSeek Harness（DSH）桌面端集中查看企微和飞书的日程、空档与本人待办。点击「帮我排今天」获得最多三条建议。采纳只保存本地计划，写入日历和完成原待办都需要单独确认。

**v0.1 候选版，限隔离验收。** 插件已包含真实读写路径。未在真实账号上验证权限、改期或多人完成结果。请使用下方隔离启动器体验，勿向测试窗口添加真实账号或密钥。

[产品能力](docs/Get-To-Work-能力说明.md) · [版本规划](docs/Get-To-Work-版本规划.md) · [验收清单](docs/validation.md) · [开发任务](https://github.com/benz-ai-x/GetToWork/issues)

![DSH 的 Get To Work 时间轴和待办](docs/assets/v01-board.png)

## 本机启动

使用 Node.js `^24.22.3 || >=26.13.1`、npm 和 DSH `0.4.0-rc.2`。在仓库根目录执行安装与构建。

```sh
npm ci
npm run build
```

**macOS 桌面版**　安装匹配版本的 DeepSeek Harness 后双击 [启动文件](scripts/Get-To-Work-Desktop.command)，或运行下方命令。默认打开 `/Applications/DeepSeek Harness.app`，其他安装位置可设置 `DSH_APP` 为应用包的绝对路径。

```sh
npm run dev:desktop
```

桌面和 Web 启动器都会新建临时 HOME，把 DSH 配置和默认工作区放在其中。桌面版还使用独立的 Electron 用户目录、本地占位值和不可用的回环模型地址。遇到预览版说明可点「继续」。看板标有「隔离演练」，模拟时间固定在当天 09:00。完全退出该测试实例后重新启动可重置数据。

**Web 开发环境**　将 `DSH_CLI` 指向匹配版本的可执行文件，未设置时使用 PATH 上的 `dsh`。从相邻源码构建启动的示例如下。

```sh
export DSH_CLI="$PWD/../deepseek-harness/apps/cli/lib/bin.js"
npm run dev
# 结束前一个服务后，另行验证空配置
npm run dev -- --empty
```

打开终端给出的本机地址，勿转发带凭据的链接。首次启动依次点击「继续」「添加 API Key」「稍后配置」，从侧栏进入 Get To Work。空配置只用来检查插件管理和未连接状态。

## 操作流程

1. 在「来源与设置」中检查来源、授权和工作时间。隔离模式默认启用两个虚构身份，可切换模拟故障。普通配置下先核对本人和组织，试读后明确选择「确认此账号并读取看板」。可暂停单个平台，飞书主日历外可加选可见的共享日历。
2. 点摘要查看今天的冲突双方，或切到未来七天中的某一天。待办跨天列出，可按截止分组和来源筛选。筛选不改变忙碌时间计算。点「原件」查看链接或定位信息。
3. 点「安排」，填写连续用时、优先级或固定时段。可以只保存用时。点「帮我排今天」选择分析范围，再逐条采纳、调整或忽略。点击「刷新」或返回看板会重新核对来源。缺少日程时暂停空档推荐，手动排期仍可用。
4. 已排期的待办可以写入来源的个人日历。勾选待办时先核对账号、原件及影响，企微只完成本人部分，飞书多人任务请到原平台处理。待核对的操作只回查，不重复发送。

[建议示例](docs/assets/v01-advice.png) · [日程确认示例](docs/assets/v01-confirm.png)

## 数据和权限

- 普通配置使用当前 DSH profile 中官方飞书、企微插件随附的 CLI。暂不支持自定义 `binDir`。企微列表受机器人授权范围限制。平台未返回组织时，需先在原客户端核对并勾选确认，再试读或启用。点「查看清单入口」时按需获取该清单的链接，未授权时保留清单和分组编号。
- 日程与待办的读写状态分开显示。没有授权范围信息时标明写权限待核实，不做隐式试写。「上次写入已核对」只说明上一次操作的结果，后续提交仍需核对权限。写入遭拒后，先在插件管理或企微机器人授权管理补充权限，再重新核对并确认账号。
- 页面时间按宿主电脑的本地时区展示。个人设置、账号指纹、计划、原件标识与写入状态保存在该 profile 的 `get-to-work/personal.json`。演练另用 `lab.json`。未核对写入时请保留文件。暂停来源不会删除记录。
- 普通模式仅在用户请求分析时调用 DSH 默认模型。模型接收所选候选待办的标题、来源、临时序号、截止、用时、优先标记、最早可行时间、该空档的富余分钟及当天的时间信息。日程、原件 ID、人员信息和正文不随请求发送。演练固定在当天 09:00，使用模拟建议。普通模式的即时建议预留两分钟供阅读和确认。

## 测试与打包

```sh
npm test
npx playwright install chromium
npm run test:dsh
npm pack
```

`npm test` 构建并运行 Node 测试。浏览器验收使用独立的回环 DSH 服务。已有 Chromium 时可设置 `CHROMIUM_PATH` 并跳过下载。以下两项测试需要本机已构建的同版本 DSH 源码，未设置对应变量时测试报告会标为跳过。

- `DSH_MOCK_DIR` 加载 DSH 本机无密钥模型，验证建议能通过模型接口返回。
- `DSH_CONNECTORS_DIR` 在 macOS 或 Linux 临时配置中加载官方企微、飞书连接插件。Get To Work 走普通模式，平台命令行程序由测试替身提供。验收身份核对、两端试读、同名待办写入、原端模拟改期和本人完成范围，不访问真实账户。

```sh
export DSH_MOCK_DIR="$PWD/../deepseek-harness/packages/experimental/llm-mock"
export DSH_CONNECTORS_DIR="$PWD/../deepseek-harness/packages/connector"
npm run test:dsh
```

`npm pack` 生成本地插件包，不发布到 npm。将 `GTW_PACKED_ROOT` 设为解包后的 `package/` 绝对路径，可用 `npm run test:dsh` 和 `npm run dev:desktop` 验收实际包内容。
