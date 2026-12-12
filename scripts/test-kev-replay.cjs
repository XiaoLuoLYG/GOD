// Reuse the setup smoke test's temporary playwright-core and system Chrome.
const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')

test('Kev renders real receipts and previews a threshold without sending anything', { timeout: 45000 }, async t => {
  const root = join(__dirname, '..')
  const server = spawn('python3', ['-I', '-S', 'scripts/preview.py', '--kev', '--no-browser'], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => server.kill('SIGINT'))
  const [line] = await once(server.stdout, 'data')
  const url = line.toString().match(/http:\/\/127\.0\.0\.1:\d+\/replays\/kev\//)[0]
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const errors = []
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(8000)
  page.on('pageerror', err => errors.push(err.message))
  const requests = []
  page.on('request', req => requests.push(req.url()))
  await page.goto(url + '?lang=zh')
  await page.locator('#cases button').first().waitFor()
  assert.equal(await page.locator('#meet').getAttribute('href'), 'meet.html?lang=zh')
  const local = page.frameLocator('#local')
  await local.locator('#notice').waitFor()
  await local.getByRole('button', { name: '取消' }).click()
  assert.match(await local.locator('output').innerText(), /等一等/)
  await local.locator('#notice').fill('三点在公园碰头！')
  assert.match(await local.locator('output').innerText(), /公园/)
  assert.equal(new URL(page.url()).searchParams.get('case'), 'library')
  const data = JSON.parse(readFileSync(join(root, 'docs/site/replays/kev/decisions.json')))
  for (const [i, key] of ['library', 'market', 'park', 'cancelled', 'tentative', 'away', 'hesitant', 'cautious'].entries()) {
    const run = data.runs[key]
    await page.locator('#cases button').nth(i).click()
    assert.equal(new URL(page.url()).searchParams.get('case'), key)
    assert.equal(await page.locator('#events li').count(), 5)
    const dest = { library: '图书馆', market: '柳树市场', park: '公园' }[key]
    assert.equal(await page.locator('#outcome').textContent(), dest ? '小林出发去' + dest : '小林留在原地')
    assert.equal(await page.locator('#answers tr').count(), 4)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    assert.equal(run.requests.kev + run.requests.idle + run.requests.waiting, 20)
    assert.equal(run.requests.llm + run.requests.errors, 0)
  }
  assert.equal(requests.some(url => url.includes('/map/')), false)
  const initial = requests.length
  await page.locator('#threshold').press('Home')
  assert.match(await page.locator('#estimate').innerText(), /会出发/)
  assert.equal(await page.locator('#outcome').textContent(), '小林留在原地')
  await page.getByRole('button', { name: '活动取消' }).click()
  await page.locator('#threshold').press('Home')
  assert.match(await page.locator('#estimate').innerText(), /会等候/)
  const upload = custom => page.locator('#file').setInputFiles({
    name: 'kev-decisions.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ custom })),
  })
  await upload({ ...data.runs.market, notice: '<b>private</b>' })
  await page.getByText('我的通知', { exact: true }).waitFor()
  assert.match(await page.locator('#source').textContent(), /<b>private<\/b>/)
  assert.equal(await page.locator('#source b').count(), 0)
  await upload({ decisions: [] })
  await page.getByText(/请选择一次完整/).waitFor()
  assert.equal(await page.locator('#outcome').textContent(), '小林出发去柳树市场')
  assert.equal(requests.length, initial)
  await page.locator('[data-town-map] summary').click()
  await page.waitForFunction(() => document.querySelector('canvas').width > 1200)
  await page.locator('[data-step-range]').press('Home')
  assert.equal(await page.locator('[data-step-label]').textContent(), '第 1 步')
  await page.goto(url + '?lang=en&case=market')
  await page.getByRole('heading', { name: 'Lin left for the market' }).waitFor()
  await page.frameLocator('#local').getByRole('button', { name: 'Maybe' }).click()
  assert.match(await local.locator('output').innerText(), /wait/)
  const download = page.waitForEvent('download')
  await page.locator('[download]').click()
  const saved = await download
  // Chromium needs an HTML extension for file://. Use Playwright's own temporary download directory.
  const path = (await saved.path()) + '.html'
  await saved.saveAs(path)
  assert.deepEqual(readFileSync(path), readFileSync(join(root, 'docs/site/replays/kev/try.html')))
  const offline = await browser.newPage({ offline: true, locale: 'en-US', viewport: { width: 320, height: 750 } })
  offline.on('request', req => { if (!req.url().startsWith('file:')) errors.push(req.url()) })
  offline.on('pageerror', err => errors.push(err.message))
  await offline.goto(pathToFileURL(path).href + '?lang=zh')
  await offline.getByRole('button', { name: 'English' }).click()
  await offline.locator('#notice').fill('Meet at the library or the market.')
  assert.match(await offline.locator('output').innerText(), /one supported venue/)
  await offline.locator('#notice').fill('The club is confirmed at the park.')
  assert.match(await offline.locator('output').innerText(), /to the park/)
  assert.equal(await offline.evaluate(() => document.documentElement.scrollWidth), 320)
  const panel = JSON.parse(execFileSync('python3', ['deploy/kev/notices.py', '--panel'], { cwd: root }))
  assert.equal(panel.length, 64)
  const results = await offline.evaluate(rows => rows.map(([, text]) => predict(text)), panel)
  let correct = 0
  results.forEach((action, i) => {
    const [group, text] = panel[i]
    const dest = /图书馆|library/.test(text) ? 'library' : /市场|market/.test(text) ? 'market' : 'park'
    const expected = group.endsWith('_wait') ? 'wait' : dest
    if (expected === 'wait') assert.ok(['wait', 'review'].includes(action), text)
    if (!group.startsWith('hard') && expected === action) correct++
  })
  assert.ok(correct >= 40)
  for (const [message, expected] of [
    ['Meet us by the front door of the park today.', 'park'],
    ['我想选图书馆，正在征询大家意见。', 'review'],
    ['We nearly canceled. It is now definitely on at the market.', 'review'],
    ['No need to wait for permission, come to the market.', 'review'],
    ['原来定在图书馆，现在改去市场。', 'venue'],
    ['No parking available.', 'venue'],
  ]) assert.equal(await offline.evaluate(text => predict(text), message), expected, message)
  assert.deepEqual(errors, [])
})

test('Kev compares attendance without a connection and saves the selected hours', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 740 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()) })
  const file = join(__dirname, '../docs/site/replays/kev/meet.html')
  await page.goto(pathToFileURL(file).href + '?lang=zh')
  assert.equal(await page.locator('select').count(), 3)
  assert.equal(await page.locator('#p0-0 b').innerText(), '报名到场')
  const time = page.locator('#slot0')
  // A slot ending at noon is feasible. A slot overlapping the afternoon is not.
  await time.press('ArrowRight')
  assert.equal(await page.locator('#p0-0 b').innerText(), '报名到场')
  await time.press('ArrowRight')
  assert.equal(await page.locator('#p0-0 b').innerText(), '这次不参加')
  await page.locator('select').first().selectOption('0')
  assert.equal(await page.locator('#p0-0 b').innerText(), '报名到场')
  await page.locator('#lang').click()
  assert.equal(await page.locator('#p0-0 b').innerText(), 'Attend in person')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  const download = page.waitForEvent('download')
  await page.locator('#save').click()
  const saved = await download
  const path = (await saved.path()) + '.html'
  await saved.saveAs(path)
  await page.goto(pathToFileURL(path).href)
  assert.equal(await time.inputValue(), '11')
  assert.equal(await page.locator('select').first().inputValue(), '0')
  await page.locator('#reset').click()
  assert.equal(await time.inputValue(), '9')
  assert.equal(await page.locator('select').first().inputValue(), '2')
  assert.deepEqual(errors, [])
})
