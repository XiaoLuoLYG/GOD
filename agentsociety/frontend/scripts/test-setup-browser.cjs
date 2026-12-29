// Run after vite build. CI keeps playwright-core in a separate NODE_PATH.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
require('./test-agent-builder-browser.cjs')
const { chromium } = require('playwright-core')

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

test('Package import only enables the current file and retires late previews', { timeout: 40000 }, async t => {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(7000)
  const status = {
    setup_mode: true,
    model_config: {
      GOD_AGENT_BACKEND: { value: 'openai_compat' },
      GOD_LLM_MODEL: { value: 'demo-model', configured: true },
      GOD_LLM_API_KEY: { configured: true },
    },
  }
  const actions = []
  const slow = Promise.withResolvers()
  const uploadStarted = Promise.withResolvers()
  let count = 0
  await page.route('**/api/**', async route => {
    const req = route.request()
    const url = new URL(req.url()).pathname
    if (url.endsWith('/setup/status')) return route.fulfill({ json: status })
    if (url.endsWith('/packages/import-preview')) {
      const id = ++count
      if (id === 2) return route.fulfill({ status: 400, json: { detail: 'Invalid ZIP' } })
      if (id === 4) {
        uploadStarted.resolve()
        await slow.promise
      }
      return route.fulfill({ json: {
        preview_token: 'token-' + id, package_type: id === 3 ? 'map' : 'experiment',
        resource_id: 'demo-' + id, conflict: true, dependencies: [],
        install_path: 'example', validation: { ok: true, errors: [], warnings: [] },
      } })
    }
    if (url.endsWith('/packages/install')) {
      const op = req.postDataJSON()
      actions.push([op.preview_token, op.conflict_strategy])
      return route.fulfill({ json: { status: op.conflict_strategy === 'cancel' ? 'cancelled' : 'installed' } })
    }
    return route.fulfill({ json: {} })
  })
  await page.goto(server.resolvedUrls.local[0] + 'setup')
  await page.locator('#GOD_LLM_MODEL:not([disabled])').waitFor()
  await page.getByText('Choose', { exact: true }).click()
  const open = page.getByRole('button', { name: 'Import Experiment Zip' })
  const dialog = page.getByRole('dialog')
  const install = dialog.getByRole('button', { name: 'Install', exact: true })
  const select = name => dialog.locator('input[type="file"]').setInputFiles({
    name, mimeType: 'application/zip', buffer: Buffer.from(name),
  })
  await open.click()
  await select('one.zip')
  await dialog.getByText('Overwrite', { exact: true }).click()
  await select('bad.zip')
  await dialog.getByText('Invalid ZIP').waitFor()
  assert(await install.isDisabled())
  assert.equal(await dialog.getByText(/demo-1/).count(), 0)
  assert(await dialog.evaluate(node => node.contains(document.activeElement)))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await open.click()
  await select('map.zip')
  await dialog.getByText(/This zip is a map/).waitFor()
  assert(await install.isDisabled())

  await select('slow.zip')
  await uploadStarted.promise
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await open.click()
  await select('five.zip')
  await dialog.getByText(/package ready: demo-5/).waitFor()
  const retired = page.waitForRequest(r => r.url().endsWith('/packages/install')
    && r.postDataJSON().preview_token === 'token-4')
  slow.resolve()
  await retired
  assert(await dialog.getByText(/package ready: demo-5/).isVisible())
  assert(await dialog.getByRole('textbox', { name: 'Save as new ID' }).isVisible())
  await dialog.locator('.ant-upload-list-item-actions button').click()
  await dialog.getByText(/package ready/).waitFor({ state: 'hidden' })
  assert(await install.isDisabled())
  assert(await dialog.evaluate(node => node.contains(document.activeElement)))
  await select('six.zip')
  await dialog.getByText(/package ready: demo-6/).waitFor()
  await install.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, [
    ['token-1', 'cancel'], ['token-3', 'cancel'], ['token-4', 'cancel'],
    ['token-5', 'cancel'], ['token-6', 'save_as'],
  ])
})
