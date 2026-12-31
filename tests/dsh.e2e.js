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
