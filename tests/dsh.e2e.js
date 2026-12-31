import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { startDsh } from '../scripts/dev.mjs'

function address(child) {
  return new Promise((resolve, reject) => {
    let log = ''
    const timer = setTimeout(() => reject(new Error('DSH startup timed out')), 30000)
    function read(chunk) {
      log += chunk.toString()
      const match = log.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('exit', () => {
      clearTimeout(timer)
      reject(new Error(log.replace(/token=[\w-]+/g, 'token=…')))
    })
  })
}

async function openBoard(t, lab, mock, timezoneId) {
  const child = startDsh({ lab, root: process.env.GTW_PACKED_ROOT, mock })
  t.after(() => child.kill('SIGTERM'))
  const url = await address(child)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1360, height: 960 }, locale: 'zh-CN', timezoneId })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.goto(url)
  try {
    // A new profile asks for the preview notice and a model. No key is needed.
    await page.getByRole('button', { name: '继续', exact: true }).click()
    if (!mock) {
      await page.getByRole('button', { name: '添加 API Key', exact: true }).click()
      await page.getByRole('button', { name: '稍后配置', exact: true }).click()
    }
    await page.getByText('Get To Work', { exact: true }).first().click()
    await page.getByRole('heading', { name: 'Get To Work' }).waitFor()
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(0, 600), errors)
    throw error
  }
  t.after(() => assert.deepEqual(errors, []))
  return page
}

test('opens in a clean DSH Web profile and navigates to Plugins', async t => {
  const page = await openBoard(t, false)
  const board = page.locator('.gtw-board')
  await board.getByText('未安装', { exact: true }).nth(1).waitFor()
  await board.getByRole('button', { name: '打开插件管理' }).first().click()
  await board.waitFor({ state: 'hidden' })
  await page.getByText('Get To Work', { exact: true }).first().click()
  await board.getByText('未安装', { exact: true }).nth(1).waitFor()
})

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const taskRow = (page, name) => page.getByRole('article', { name, exact: true })
const shot = async (page, name) => {
  if (process.env.GTW_SHOTS) await page.screenshot({ path: process.env.GTW_SHOTS + '/' + name + '.png' })
}

test('uses the DSH registry and a keyless mock model to rank real plugin inputs',
  { skip: !process.env.DSH_MOCK_DIR }, async t => {
    const page = await openBoard(t, true, process.env.DSH_MOCK_DIR)
    const board = page.locator('.gtw-board')
    await button(board, '帮我排今天').click()
    await button(page.getByRole('dialog'), '开始分析').click()
    await board.getByText(/宿主模拟模型已核对截止时间/).waitFor()
    assert.equal(await board.locator('.gt-suggestion').count(), 1)
  })

test('shows both sides of a clash, rejects a split gap and retains manual planning when data or AI fails', async t => {
  const page = await openBoard(t, true)
  const board = page.locator('.gtw-board')
  const modal = page.getByRole('dialog')
  await board.getByText('隔离演练', { exact: true }).waitFor()
  const shared = taskRow(board, '确认跨部门评审结论')
  await button(shared, '查看影响范围').click()
  await modal.getByText(/这项待办有多位负责人/).waitFor()
  await modal.getByText(/原件 ID.*f-team/).waitFor()
  assert.equal(await button(modal, '确认完成本人待办').count(), 0)
  await button(modal, '返回看板').click()
  const conflict = board.getByRole('button', { name: /今日冲突/ })
  assert.match(await conflict.innerText(), /10:15–10:30/)
  await shot(page, 'board')
  await conflict.click()
  assert.equal(await board.locator('.gt-focus').count(), 2)
  await button(board, '来源与设置').click()
  for (const name of ['企业微信', '飞书']) {
    const source = modal.getByRole('region', { name, exact: true })
    await button(source, '核对身份').click()
    for (const service of ['日程', '待办']) {
      await button(source, '试读' + service).click()
      await source.getByText(new RegExp(service + '.*可读取')).first().waitFor()
    }
  }
  await modal.getByLabel('客户沟通提前半小时').click()
  await button(modal, '关闭').click()
  await button(board, '帮我排今天').click()
  await button(modal, '开始分析').click()
  await board.getByText(/最长仅 15 分钟/).waitFor()
  await shot(page, 'moved')
  await button(board, '来源与设置').click()
  await modal.getByLabel('企微日程过期').click()
  await button(modal, '关闭').click()
  await board.getByText('部分日程缺失，暂停显示空档。').waitFor()
  assert.equal(await board.locator('.gt-gap').count(), 0)
  assert.ok(await button(board, '帮我排今天').isDisabled())
  await button(board, '来源与设置').click()
  await modal.getByLabel('企微日程过期').click()
  await modal.getByLabel('模型不可用').click()
  await button(modal, '关闭').click()
  await button(board, '帮我排今天').click()
  await button(modal, '开始分析').click()
  await board.getByText(/模型暂不可用/).waitFor()
  await button(taskRow(board, '整理客户沟通纪要'), '安排').click()
  await modal.getByLabel('开始').fill('11:00')
  await modal.getByLabel('固定这个时段').check()
  await button(modal, '保存个人计划').click()
  await board.getByText(/已固定 今天 11:00/).waitFor()
  await page.setViewportSize({ width: 880, height: 800 })
  assert.ok(await board.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
})

test('adopts locally, cancels and confirms personal writes on both platforms, retaining the original calendar', async t => {
  const page = await openBoard(t, true)
  const board = page.locator('.gtw-board')
  const modal = page.getByRole('dialog')
  await button(board, '帮我排今天').click()
  await button(modal, '开始分析').click()
  const first = board.locator('.gt-suggestion').first()
  await first.waitFor()
  assert.match(await first.innerText(), /发送客户报价单.*09:00–09:30/)
  await shot(page, 'advice')
  await button(first, '安排到今天').click()
  await board.getByText(/已保存个人计划/).waitFor()
  await button(board, '收起建议').click()
  for (const [platform, title] of [['飞书', '发送客户报价单'], ['企业微信', '整理客户沟通纪要']]) {
    const task = taskRow(board, title)
    if (platform === '企业微信') {
      await button(task, '安排').click()
      await modal.getByLabel('开始').fill('11:00')
      await button(modal, '保存个人计划').click()
    }
    const calendar = button(task, '写入' + platform + '日历')
    await calendar.click()
    await button(modal, '取消').click()
    await board.getByText('已取消，未写入。').waitFor()
    await calendar.click()
    await modal.getByText(/仅本人参加/).waitFor()
    if (platform === '飞书') await shot(page, 'confirm')
    await button(modal, '确认创建个人日程').click()
    await task.getByText(/已写入日历/).waitFor()
    await button(task, '完成 ' + title).click()
    if (platform === '企业微信') await modal.getByText(/仅完成本人部分/).waitFor()
    await button(modal, '确认完成本人待办').click()
    await task.waitFor({ state: 'detached' })
    await board.locator('.gt-agenda').getByText(title, { exact: true }).waitFor()
  }
  assert.equal(await board.locator('.gt-event.local').count(), 0)
  await board.getByText(/写入记录 · 4/).waitFor()
  await button(board, '来源与设置').click()
  for (const name of ['飞书', '企业微信']) {
    const account = modal.getByRole('region', { name, exact: true })
    await account.getByText(/日程.*上次写入已核对/).waitFor()
    await account.getByText(/待办.*上次写入已核对/).waitFor()
  }
})

test('keeps the host clock and an accepted plan across a meeting change, and separates write refusals', async t => {
  const page = await openBoard(t, true, undefined, 'America/Los_Angeles')
  const board = page.locator('.gtw-board')
  const modal = page.getByRole('dialog')
  const enableDemo = async label => {
    await modal.getByLabel(label).click()
    await modal.getByRole('checkbox', { name: label, checked: true }).waitFor()
  }
  const quote = taskRow(board, '发送客户报价单')
  await board.locator('.gt-status').getByText(/09:00/).waitFor()
  await button(board, '帮我排今天').click()
  await button(modal, '开始分析').click()
  await button(board.locator('.gt-suggestion').first(), '安排到今天').click()
  await quote.getByText(/个人计划 今天 09:00–09:30/).waitFor()
  await button(board, '来源与设置').click()
  await enableDemo('客户沟通提前半小时')
  await button(modal, '关闭').click()
  await button(board, '帮我排今天').click()
  await button(modal, '开始分析').click()
  await board.getByText(/最长仅 15 分钟/).waitFor()
  await quote.getByText(/计划受影响/).waitFor()
  const notes = taskRow(board, '整理客户沟通纪要')
  await button(notes, '安排').click()
  await modal.getByLabel('开始').fill('11:15')
  await button(modal, '保存个人计划').click()
  await notes.getByText(/个人计划 今天 11:15–11:45/).waitFor()
  await button(board, '来源与设置').click()
  await enableDemo('拒绝写入')
  await button(modal, '关闭').click()
  await button(quote, '完成 发送客户报价单').click()
  await button(modal, '确认完成本人待办').click()
  await quote.getByText(/缺少写权限/).waitFor()
  assert.equal(await button(quote, '完成 发送客户报价单').isDisabled(), true)
  await button(board, '来源与设置').click()
  const source = modal.getByRole('region', { name: '飞书', exact: true })
  await source.getByText(/待办.*缺少写权限/).waitFor()
  await source.getByText(/日程.*写权限待核实/).waitFor()
})
