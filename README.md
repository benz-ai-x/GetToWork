# Get To Work

Get To Work 是 DSH 电脑端的个人工作看板。v0.1 从连接企业微信、飞书开始。[产品能力说明](docs/Get-To-Work-能力说明.md) · [版本规划](docs/Get-To-Work-版本规划.md) · [开发任务](https://github.com/benz-ai-x/GetToWork/issues)

## 开发环境

使用 Node.js `^24.22.3 || >=26.13.1`、npm 和已构建的 DSH `0.4.0-rc.2`。可将 `DSH_CLI` 指向该版本的可执行文件或源码构建产物。未设置时读取 PATH 上的 `dsh`。依赖安装、构建和单元测试无需启动 DSH。

```sh
npm ci
npm run build
npm test
```

从相邻的 DSH 源码构建启动时，在项目根目录运行以下命令。

```sh
export DSH_CLI="$PWD/../deepseek-harness/apps/cli/lib/bin.js"
npm run dev
# 如需验证没有连接器时的界面，关闭上一个进程后运行
npm run dev -- --empty
```

在浏览器中打开终端打印的本机地址。首次启动时按「继续」「添加 API Key」「稍后配置」跳过模型配置，再从侧栏进入 **Get To Work**。启动脚本使用临时 HOME 和独立 Web 配置，不改动日常 DSH 配置。开发服务器地址带临时访问凭据，请勿转发。

## M1 连接检查

- `npm run dev` 默认使用进程内的虚构账号。页面标注「隔离演练」。对每个平台点击「核对身份」，再分别试读日程和待办。服务重启后演练数据重置。
- `npm run dev -- --empty` 使用不含第三方连接器的临时配置，可验证安装提示和「打开插件管理」入口。不要在测试环境中绑定个人账号。
- 将插件单独装入普通 DSH 配置时，默认通过 DSH 连接器注册表识别状态，使用当前配置中官方插件附带的 CLI。当前只支持默认的 CLI 安装位置，不回退到 PATH。试读只验证授权和返回结构，不统计总数，不保存内容。

核对本人及组织后再试读。身份确认五分钟内有效。组织未返回时请在原平台核实。企微某项授权过期时，前往企业微信的机器人授权管理续期对应服务。飞书缺少权限时，在 DSH 飞书插件页检查登录和授权范围。返回看板刷新状态再试读。

## 浏览器验收与打包

```sh
npx playwright install chromium
npm run test:dsh
npm pack
```

使用已有 Chromium 时，可设置 `CHROMIUM_PATH` 为可执行文件的绝对路径，跳过浏览器安装。端到端测试在回环地址启用临时 DSH 服务。`npm pack` 生成本地安装包，不发布到 npm。
