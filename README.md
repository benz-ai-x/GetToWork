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
npm run dev -- --empty
```

在浏览器中打开终端打印的本机地址，从侧栏进入 **Get To Work**。启动脚本使用临时 HOME 和独立 Web 配置，不改动日常 DSH 配置。空配置没有安装企微和飞书，点击「打开插件管理」可核对入口。开发服务器地址带临时访问凭据，请勿转发。

## 浏览器验收与打包

```sh
npx playwright install chromium
npm run test:dsh
npm pack
```

使用已有 Chromium 时，可设置 `CHROMIUM_PATH` 为可执行文件的绝对路径，跳过浏览器安装。端到端测试在回环地址启用临时 DSH 服务。`npm pack` 生成本地安装包，不发布到 npm。
