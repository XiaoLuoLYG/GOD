// Run after vite build. CI keeps playwright-core in a separate NODE_PATH.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
require('./test-agent-builder-browser.cjs')
const { chromium } = require('playwright-core')

async function smallScreen(t, locale) {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale, viewport: { width: 320, height: 568 } })
  page.setDefaultTimeout(8000)
  return { page, root: server.resolvedUrls.local[0] }
}

test('Setup updates the document language and title when switching languages', { timeout: 25000 }, async t => {
  const { page, root } = await smallScreen(t, 'zh-CN')
  await page.route('**/api/**', route => route.fulfill({ json: { setup_mode: true, model_config: {} } }))
  await page.goto(root + 'setup')
  await page.waitForFunction(() => document.documentElement.lang === 'zh-CN' && document.title === 'GOD 实验初始化')
  await page.getByRole('button', { name: '切换到英文' }).click()
  await page.waitForFunction(() => document.documentElement.lang === 'en' && document.title === 'GOD Experiment Setup')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
})

test('Map Studio distinguishes local drafts from billable or unknown image settings', { timeout: 30000 }, async t => {
  const { page, root } = await smallScreen(t, 'en-US')
  const writes = []
  let saved = { IMAGE_GEN_API_KEY: { configured: false, value: '' } }
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method())
    if (!saved) return route.fulfill({ status: 503, body: 'Settings unavailable' })
    return route.fulfill({ json: { image_model_default: 'next-model', image_model_config: saved } })
  })
  await page.goto(root + 'map-studio')
  const options = page.locator('[data-testid="map-image-config"]')
  const summary = options.locator('summary')
  await summary.getByText('Local placeholder').waitFor()
  assert.equal(await options.evaluate(el => el.open), false)
  assert(await page.locator('.map-studio-canvas-panel').isHidden())
  const generate = page.getByRole('button', { name: /Generate map/ })
  const bounds = await generate.boundingBox()
  assert(bounds.y >= 0 && bounds.y + bounds.height <= 568)
  await summary.press('Enter')
  await options.getByRole('button', { name: 'Save to local .env' }).waitFor()
  assert.doesNotMatch(await options.innerText(), /mapStudio\./)
  await options.getByLabel('Provider', { exact: true }).waitFor()
  await options.getByLabel('API base URL', { exact: true }).waitFor()
  const key = options.getByLabel('Image API key', { exact: true })
  await key.fill('local-test')
  await summary.press('Enter')
  await summary.getByText('May incur charges').waitFor()
  assert(await key.isHidden())

  saved = {
    IMAGE_GEN_API_BASE: { value: 'https://api.openai.com/v1' },
    IMAGE_GEN_MODEL_NAME: { value: 'gpt-image-1.5' },
    IMAGE_GEN_API_KEY: { configured: true, value: '***' },
  }
  await page.reload()
  await summary.getByText('May incur charges').waitFor()
  await page.getByRole('button', { name: 'Use next-model' }).click()
  assert.equal(await options.getByLabel('Model name', { exact: true }).inputValue(), 'next-model')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  saved = null
  await page.reload()
  await summary.getByText('May incur charges').waitFor()
  assert.deepEqual(writes, [])
})

test('Mobile skill actions keep the target name in view and identify it before removal', { timeout: 25000 }, async t => {
  const { page, root } = await smallScreen(t, 'en-US')
  const name = 'reading.club.notice'
  const writes = []
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method())
    return route.fulfill({ json: { success: true, skills: [{ name, source: 'custom', enabled: true }] } })
  })
  await page.goto(root + 'skills')
  const label = page.getByRole('button', { name, exact: true })
  const remove = page.getByRole('button', { name: 'Remove ' + name })
  await label.waitFor()
  const table = page.locator('.ant-table-content')
  const toggle = page.getByRole('switch', { name: name + ' Status' })
  const description = page.getByRole('columnheader', { name: 'Description', exact: true })
  const arrange = page.getByRole('button', { name: 'Arrange columns' })
  for (const width of [320, 390, 576, 768, 1024]) {
    await page.setViewportSize({ width, height: 568 })
    await description.waitFor({ state: width < 576 ? 'hidden' : 'visible' })
    assert(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await toggle.click({ trial: true })
    await remove.click({ trial: true })
    assert.equal(await table.evaluate(el => el.scrollLeft), 0)
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await description.waitFor({ state: 'hidden' })
  const dialog = page.getByRole('dialog')
  await arrange.click()
  await dialog.getByRole('checkbox', { name: 'Description' }).check()
  assert(await dialog.locator('.ant-modal-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await description.waitFor()
  await table.evaluate(el => { el.scrollLeft = el.scrollWidth })
  await toggle.click({ trial: true })
  await remove.click()
  await page.getByText('Remove the custom skill “' + name + '”?', { exact: false }).waitFor()
  const box = await label.boundingBox()
  assert(box.x >= 0 && box.x + box.width <= (await remove.boundingBox()).x)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.setViewportSize({ width: 1366, height: 820 })
  await page.getByRole('columnheader', { name: 'Script', exact: true }).waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole('columnheader', { name: 'Script', exact: true }).waitFor({ state: 'hidden' })
  assert(await description.isVisible())
  await arrange.click()
  await dialog.getByRole('button', { name: 'Reset columns' }).click()
  await dialog.locator('.ant-modal-close').click()
  await dialog.waitFor({ state: 'hidden' })
  await description.waitFor({ state: 'hidden' })
  assert(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  assert.deepEqual(writes, [])
})

test('Batch append syncs saved residents and retries without another import or save', { timeout: 30000 }, async t => {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(8000)
  const changes = []
  const status = { status: 'waiting', step_count: 1 }
  const agent = { agent_id: 2, agent_type: 'ScriptedPixelTownAgent', kwargs: { id: 2, name: 'Bob' } }
  const config = { env_modules: [], agents: [] }
  await page.routeWebSocket('**/ws*', () => {})
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const reply = json => route.fulfill({ json })
    if (path.endsWith('/map')) return reply({
      map_id: 'town', tiled_map_url: '/api/tiled', tile_size: 32, locations: [], interactions: [],
    })
    if (path.endsWith('/tiled')) return reply({
      type: 'map', orientation: 'orthogonal', width: 1, height: 1, tilewidth: 32, tileheight: 32,
      tilesets: [], layers: [{ name: 'Collisions', type: 'tilelayer', width: 1, height: 1, data: [0] }],
    })
    if (path.endsWith('/sessions') || path.endsWith('/status')) return reply(status)
    if (path.endsWith('/timeline')) return reply([{ step: 0, t: '08:20' }])
    if (path.endsWith('/agents/profiles')) return reply([])
    if (path.endsWith('/bundle')) return reply({ step: 0, t: '08:20', env_state_rows: {} })
    if (path.endsWith('/init')) {
      if (request.method() === 'PUT') changes.push('save')
      return reply({ config })
    }
    if (path.endsWith('/import-preview')) return reply({ valid_count: 1, invalid_count: 0, rows: [{ row_index: 1, valid: true, agent, errors: [] }] })
    if (path.endsWith('/agents/apply')) {
      changes.push(request.postDataJSON().mode)
      config.agents = [agent]
      return reply({ config })
    }
    if (path.endsWith('/sync-agents')) {
      const retry = changes.includes('sync')
      changes.push('sync')
      return retry ? reply({ status, added_agent_ids: [2] })
        : route.fulfill({ status: 500, json: { detail: 'Check the launcher logs.' } })
    }
    return reply({})
  })
  await page.goto(server.resolvedUrls.local[0] + 'pixel-replay/town/1?workspace_path=sample&lang=en')
  await page.getByRole('tab', { name: 'Residents' }).click()
  await page.getByRole('button', { name: 'Add Agent' }).click()
  const batch = page.getByRole('button', { name: 'Batch Import' })
  await batch.click()
  const dialog = page.getByRole('dialog', { name: 'Batch Import Agents' })
  await dialog.locator('textarea').fill(JSON.stringify([agent]))
  await dialog.getByRole('button', { name: 'Preview' }).click()
  await dialog.getByRole('button', { name: 'Apply Valid Rows' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(/HTTP 500 · Check the launcher logs/).waitFor()
  assert.deepEqual(changes, ['append', 'sync'])
  await page.getByRole('button', { name: 'Retry live sync' }).click()
  await batch.waitFor({ state: 'hidden' })
  assert.deepEqual(changes, ['append', 'sync', 'sync'])

  await page.getByRole('button', { name: 'Add Agent' }).first().click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.locator('.ant-popconfirm .ant-btn-primary').click()
  await page.getByText(/Add or import at least one/).waitFor()
  const close = page.locator('.ant-drawer-close:visible').last()
  const prompts = []
  page.on('dialog', dialog => {
    prompts.push(dialog.message())
    return prompts.length === 1 ? dialog.dismiss() : dialog.accept()
  })
  await close.click()
  assert(await batch.isVisible())
  await close.click()
  await batch.waitFor({ state: 'hidden' })
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /Discard unsaved changes/)
  assert.deepEqual(changes, ['append', 'sync', 'sync'])
})

test('Setup keeps the selected runtime when a reload and a failed launch overlap', async t => {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'),
    configFile: false,
    preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())

  for (const olderFirst of [true, false]) {
    await t.test(olderFirst ? 'reload responds first' : 'reload responds last', { timeout: 25000 }, async t => {
      const page = await browser.newPage({ locale: 'en-US' })
      t.after(() => page.close())
      page.setDefaultTimeout(10000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      // Hold the initial read and the one from Back until the tested response order is known.
      const reads = [Promise.withResolvers(), Promise.withResolvers()]
      let requests = 0
      await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname
        if (path.endsWith('/setup/status')) return reads[requests++].resolve(route)
        if (path.endsWith('/setup/start-request')) return route.fulfill({ json: { phase: 'setupFailed' } })
        if (path.endsWith('/setup/model-config')) return route.fulfill({ status: 409, json: { detail: 'End of test' } })
        return route.fulfill({ json: {} })
      })
      await page.addInitScript(() => {
        sessionStorage.setItem('god.setup.pendingLaunch', JSON.stringify({
          request_id: 'retry', hypothesis_id: 'town', experiment_id: '1', workspace_path: 'sample',
        }))
      })
      await page.goto(server.resolvedUrls.local[0] + '?lang=en')
      await page.waitForURL('**/setup?lang=en')
      await page.getByRole('button', { name: 'Back to model settings' }).click()
      const tryLink = page.getByRole('link', { name: /book club notice/ })
      assert.equal(await tryLink.getAttribute('href'), 'https://xiaoluolyg.github.io/GOD/replays/kev/?lang=en')
      assert.equal(await tryLink.getAttribute('rel'), 'noopener noreferrer')
      const runtime = page.locator('#GOD_AGENT_BACKEND')
      const model = page.locator('#GOD_LLM_MODEL')
      const resume = page.getByRole('button', { name: 'Save and Resume Current Experiment' })
      await runtime.waitFor({ state: 'attached' })
      const respond = async index => {
        await (await reads[index].promise).fulfill({ json: {
          setup_mode: true, can_resume_current: true,
          model_config: {
            GOD_AGENT_BACKEND: { value: 'jiuwenclaw' },
            GOD_LLM_MODEL: { value: index ? 'current' : 'stale' },
            GOD_LLM_API_KEY: { configured: true },
          },
        } })
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      }
      await reads[1].promise
      if (olderFirst) {
        await respond(0)
        assert(await runtime.isDisabled() && await model.isDisabled())
      }
      await respond(1)
      await resume.waitFor()
      await page.locator('.ant-form-item').filter({ has: runtime }).locator('.ant-select-selector').click()
      await page.getByText('OpenAI-compatible API', { exact: true }).click()
      if (!olderFirst) await respond(0)
      const saved = page.waitForRequest('**/api/v1/god/setup/model-config')
      await resume.click()
      const config = (await saved).postDataJSON()
      assert.equal(config.GOD_AGENT_BACKEND, 'openai_compat')
      assert.equal(config.GOD_LLM_MODEL, 'current')
      assert.equal(requests, 2)
      assert.deepEqual(errors, [])
    })
  }
})

test('A failed live start needs a recorded frame before opening the replay', { timeout: 30000 }, async t => {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())

  for (const state of ['empty', 'missing', 'recorded', 'failed session', 'still preparing']) {
    await t.test(state, async t => {
      const page = await browser.newPage({ locale: 'en-US' })
      t.after(() => page.close())
      page.setDefaultTimeout(6000)
      let starts = 0
      let reads = 0
      await page.routeWebSocket('**/ws*', () => {})
      await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname
        const reply = json => route.fulfill({ json })
        if (path.endsWith('/map')) return reply({
          map_id: 'town', tiled_map_url: '/api/tiled', locations: [], interactions: [],
        })
        if (path.endsWith('/tiled')) return reply({
          type: 'map', orientation: 'orthogonal', width: 1, height: 1, tilewidth: 32, tileheight: 32,
          tilesets: [], layers: [{ name: 'Collisions', type: 'tilelayer', width: 1, height: 1, data: [0] }],
        })
        if (path.endsWith('/sessions')) return state === 'failed session'
          ? reply({ status: 'failed', error: 'Private runtime details' })
          : reply({ status: 'waiting', step_count: 0, default_tick: 60 })
        if (path.endsWith('/run-step')) {
          starts++
          if (state === 'still preparing') return reply({ status: 'waiting', step_count: 1 })
          return route.fulfill({ status: 504, json: { detail: 'First step timed out.' } })
        }
        if (path.endsWith('/timeline')) {
          reads++
          if (state === 'missing' || (state === 'still preparing' && reads === 1)) {
            return route.fulfill({ status: 404, json: { detail: 'Database not found' } })
          }
          return reply(state === 'recorded' || state === 'still preparing' ? [{ step: 0, t: '08:20' }] : [])
        }
        if (path.endsWith('/agents/profiles')) return reply([])
        if (path.endsWith('/bundle')) return reply({
          step: 0, t: '08:20', env_state_rows: { town: { row: { latest_event: 'Recorded event' } } },
        })
        return reply({})
      })
      await page.goto(server.resolvedUrls.local[0] + 'pixel-replay/town/1?workspace_path=sample&lang=en')
      if (state === 'recorded' || state === 'still preparing') {
        await page.locator('.pixel-step-card').getByText('Recorded event').waitFor()
      } else {
        await page.locator('.pixel-replay-error, .pixel-rail-control-header').first().waitFor()
        const text = await page.locator('body').innerText()
        assert.match(text, /The live experiment failed to start/)
        assert.doesNotMatch(text, /Private runtime details/)
        if (state !== 'failed session') assert.match(text, /HTTP 504 · First step timed out\./)
        assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 1)
        assert.equal(await page.getByRole('button', { name: 'Open Setup' }).count(), 1)
        assert.equal(await page.locator('.pixel-rail-control-header').count(), 0)
      }
      assert.equal(starts, state === 'failed session' ? 0 : 1)
      assert.equal(reads, state === 'still preparing' ? 2 : 1)
    })
  }
})
