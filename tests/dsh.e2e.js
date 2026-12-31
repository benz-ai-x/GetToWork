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

async function openBoard(t, lab) {
  const child = startDsh({ lab, root: process.env.GTW_PACKED_ROOT })
  t.after(() => child.kill('SIGTERM'))
  const url = await address(child)
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1220, height: 840 }, locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.goto(url)
  try {
    // A new profile asks for the preview notice and a model. No key is needed.
    await page.getByRole('button', { name: '继续', exact: true }).click()
    await page.getByRole('button', { name: '添加 API Key', exact: true }).click()
    await page.getByRole('button', { name: '稍后配置', exact: true }).click()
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

test('checks two identities and independent read permissions without a live account', async t => {
  const page = await openBoard(t, true)
  await page.getByText('隔离演练', { exact: true }).waitFor()
  for (const name of ['企业微信', '飞书']) {
    const source = page.getByRole('region', { name, exact: true })
    await source.getByRole('button', { name: '核对身份' }).click()
    await source.getByText(/组织 …200[12]/).waitFor()
    for (const kind of ['日程', '待办']) {
      await source.getByRole('button', { name: '试读' + kind }).click()
      await source.getByRole('button', { name: '再查' + kind }).waitFor()
    }
    assert.equal(await source.locator('.gtw-ok').count(), 2)
  }
  await page.getByText('可读取 · 本次为空').waitFor()
  if (process.env.GTW_SCREENSHOT) await page.screenshot({ path: process.env.GTW_SCREENSHOT })
  for (const name of ['企业微信', '飞书']) {
    const source = page.getByRole('region', { name, exact: true })
    const calendar = source.getByRole('button', { name: '演练创建日程' })
    await calendar.click()
    await source.getByRole('button', { name: '取消', exact: true }).click()
    await source.getByText('已取消，未写入').waitFor()
    await calendar.click()
    await source.getByRole('button', { name: '确认演练' }).click()
    await source.getByText('演练通过 · 个人日程已核对').waitFor()
    await source.getByRole('button', { name: '演练完成待办' }).click()
    await source.getByText(name === '企业微信' ? /仅完成本人部分/ : /唯一负责人/).waitFor()
    await source.getByRole('button', { name: '确认演练' }).click()
    await source.getByText(name === '企业微信' ? /其他成员未变/ : /本人任务已核对完成/).waitFor()
  }
  if (process.env.GTW_RESULT) await page.screenshot({ path: process.env.GTW_RESULT })
  await page.getByRole('button', { name: '刷新状态' }).click()
  await page.getByRole('button', { name: '核对身份' }).nth(1).waitFor()
  assert.equal(await page.locator('.gtw-ok').count(), 0)
})
