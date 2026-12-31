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

test('First visit and returning users can tell what Setup will save and run', async t => {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const open = async (t, { configured = true, mobile = false, setup = true, savedContext, extraAgents = [] } = {}) => {
    const page = await browser.newPage({
      locale: 'en-US', viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    })
    t.after(() => page.close())
    page.setDefaultTimeout(5000)
    const posts = []
    const status = {
      setup_mode: setup, can_resume_current: configured, launcher_platform: 'windows',
      model_config: {
        GOD_AGENT_BACKEND: { value: 'openai_compat' },
        GOD_LLM_MODEL: { value: 'demo-model', configured: true },
        GOD_LLM_API_KEY: { configured },
      },
      default_experiments: [
        { key: 'campus', label: 'Campus', map_id: 'pku', config_exists: true, agent_count: 22 },
        { key: 'empty', label: 'Empty', map_id: 'town', config_exists: true, agent_count: null },
      ],
    }
    await page.route('**/api/**', route => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (req.method() === 'POST') posts.push([path.split('/').pop(), req.postDataJSON()])
      if (path.endsWith('/setup/status') || path.endsWith('/setup/model-config')) {
        return route.fulfill({ json: status })
      }
      if (path.endsWith('/setup/latest-draft') && mobile && configured) return route.fulfill({ json: { draft: {
        experiment_context: savedContext ?? { title: 'Campus Reading', localized: { zh: { title: '读书会' } } }, steps: {},
        init_config: {
          agents: [{ agent_id: 1, kwargs: { name: 'Lin', profile: { role: 'reader' } } }, ...extraAgents],
          env_modules: [{ kwargs: { initial_locations: {} } }],
        },
      } } })
      if (path.endsWith('/setup/test-connection')) {
        const model = req.postDataJSON().GOD_LLM_API_KEY === 'bad' ? 'unauthorized' : 'connected'
        return route.fulfill({ json: { model, codex: null } })
      }
      if (path.endsWith('/setup/start-default')) {
        status.default_experiments[0].agent_count = 21
        return route.fulfill({ status: 409, json: { detail: 'Roster changed' } })
      }
      return route.fulfill({ json: {} })
    })
    await page.goto(server.resolvedUrls.local[0] + 'setup?lang=en')
    await page.locator('#GOD_LLM_MODEL:not([disabled])').waitFor()
    return { page, posts, button: name => page.getByRole('button', { name }) }
  }

  await t.test('a rejected replacement key cannot silently replace a saved key', async t => {
    const { page, posts, button } = await open(t)
    const key = page.locator('#GOD_LLM_API_KEY')
    const save = button('Save and Choose Experiment')
    const resume = button('Save and Resume Current Experiment')
    await key.fill('bad')
    await button('Test Connection').click()
    await page.getByText(/service rejected the key/).waitFor()
    assert(await save.isDisabled() && await resume.isDisabled())
    await page.getByText('Choose', { exact: true }).click()
    assert(await save.isVisible())
    const consent = page.getByRole('checkbox', { name: /Save anyway/ })
    await consent.check()
    assert(await save.isEnabled())
    await button('Test Connection').click()
    await page.getByText(/service rejected the key/).waitFor()
    assert(await save.isDisabled())
    await key.fill('corrected')
    assert(await save.isDisabled())
    await button('Test Connection').click()
    await page.getByText(/returned a test reply/).waitFor()
    await save.click()
    await button('Browse Built-Ins').waitFor()
    assert.deepEqual(posts.map(([path]) => path), ['test-connection', 'test-connection', 'test-connection', 'model-config'])
    assert.equal(posts.at(-1)[1].GOD_LLM_API_KEY, 'corrected')
    await page.getByText('Model', { exact: true }).first().click()
    assert.equal(await key.inputValue(), '')
  })

  await t.test('one click uses the displayed roster and only a custom run asks for a count', async t => {
    const { page, posts, button } = await open(t)
    await button('Use Saved Settings').click()
    await button('Browse Built-Ins').click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    assert.equal(await dialog.getByRole('spinbutton').count(), 0)
    assert.equal(await button(/Start Now/).count(), 1)
    assert.deepEqual(posts, [])
    await button(/Start Now.*22 residents/).click()
    await page.getByText(/roster changed/i).first().waitFor()
    await button(/Start Now.*21 residents/).waitFor()
    assert.deepEqual(posts, [['start-default', { experiment_key: 'campus', expected_agent_count: 22 }]])
    await button('Customize a New Experiment').first().click()
    await page.locator('#agent_count').fill('1')
    assert.equal(await page.locator('#agent_count').inputValue(), '1')
    assert.equal(posts.length, 1)
  })

  await t.test('mobile first visit shows the key and validates locally without a model call', async t => {
    const { page, posts, button } = await open(t, { configured: false, mobile: true })
    const key = page.locator('#GOD_LLM_API_KEY')
    const box = await key.boundingBox()
    assert(box && box.y + box.height < 844)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
    await page.setViewportSize({ width: 320, height: 568 })
    const narrowKey = await key.boundingBox()
    assert(narrowKey && narrowKey.y + narrowKey.height <= 568)
    const cost = page.locator('#setup-test-cost')
    assert.match(await cost.innerText(), /charges/)
    assert(await cost.isVisible())
    assert.equal(await button('Test Connection').getAttribute('aria-describedby'), 'setup-test-cost')
    await page.locator('.setup-offline summary').press('Enter')
    assert.match(await page.locator('.setup-offline').innerText(), /py scripts\/preview\.py/)
    await page.locator('.setup-offline summary').press('Enter')
    assert.deepEqual(posts, [])
    await button('Test Connection').click()
    await page.locator('#GOD_LLM_API_KEY_help').waitFor()
    assert.equal(await page.locator(':focus').getAttribute('id'), 'GOD_LLM_API_KEY')
    await button('Save and Choose Experiment').click()
    assert.equal(await key.getAttribute('aria-invalid'), 'true')
    assert.deepEqual(posts, [])
  })

  await t.test('narrow screens keep every experiment action and draft edit button in reach', async t => {
    const { page, button } = await open(t, { mobile: true })
    await button('Use Saved Settings').click()
    await button('Browse Built-Ins').waitFor()
    await page.setViewportSize({ width: 320, height: 568 })
    const actions = page.locator('.setup-choice-grid').getByRole('button')
    assert.equal(await actions.count(), 3)
    for (const action of await actions.all()) {
      const box = await action.boundingBox()
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 320 && box.y + box.height <= 568)
      assert(box.height >= 44)
      assert(await action.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    }
    assert.match(await actions.nth(1).innerText(), /Starts on install/)
    await page.setViewportSize({ width: 320, height: 790 })
    await button('Browse Built-Ins').click()
    const dialog = page.getByRole('dialog')
    await dialog.waitFor()
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
    await dialog.locator('.ant-modal-close').click()
    await dialog.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('combobox', { name: 'Setup step' }).press('Enter')
    await page.getByText('5 / 6 Edit', { exact: true }).click()
    await page.setViewportSize({ width: 320, height: 568 })
    const tabs = page.locator('.setup-edit-tabs').getByRole('tab')
    assert.equal(await tabs.count(), 4)
    for (const tab of await tabs.all()) {
      const box = await tab.boundingBox()
      assert(box.x >= 0 && box.x + box.width <= 320)
      await tab.click({ trial: true })
    }
    const context = page.getByRole('tab', { name: 'Context', exact: true })
    const titleField = page.getByRole('textbox', { name: 'Experiment title', exact: true })
    const background = page.getByRole('textbox', { name: 'Experiment Context', exact: true })
    assert.equal(await titleField.inputValue(), 'Campus Reading')
    const source = page.getByRole('textbox', { name: 'experiment_context.json', exact: true })
    assert(await source.isHidden())
    await titleField.fill('Reading Club')
    await background.fill('Meet at the library.\n讨论下周的书。')
    await button('Edit JSON').click()
    const updated = JSON.parse(await source.inputValue())
    assert.deepEqual(updated, {
      title: 'Reading Club', background: 'Meet at the library.\n讨论下周的书。', localized: { zh: { title: '读书会' } },
    })
    await source.fill(JSON.stringify({ ...updated, background: 'Meet outside.' }))
    await button('Back to form').click()
    assert.equal(await background.inputValue(), 'Meet outside.')
    const steps = page.getByRole('tab', { name: 'Steps', exact: true })
    await steps.click()
    const rawSteps = page.locator('[role="tabpanel"]:visible textarea').first()
    await rawSteps.fill('{')
    await context.click()
    await background.fill('Meet here.')
    await steps.click()
    assert.equal(await rawSteps.inputValue(), '{')
    assert(await button('Confirm Launch').isDisabled())
    await rawSteps.fill('{}')
    await context.click()
    await context.press('ArrowRight')
    await page.keyboard.press('Enter')
    await page.getByRole('tab', { name: 'Agents', selected: true }).waitFor()
    const expand = page.locator('.setup-agent-table .ant-table-row-expand-icon').first()
    await expand.press('Enter')
    await page.getByRole('combobox', { name: /#1/ }).waitFor()
    const profile = page.getByRole('region', { name: 'Lin · Profile' })
    assert.equal(await profile.getAttribute('tabindex'), '0')
    assert.match(await profile.innerText(), /Meet here\./)
    await expand.press('Enter')
    await button('Complete Role Images').click()
    await page.getByText(/The image service may charge/).waitFor()
    await page.locator('.ant-popconfirm:visible').getByRole('button', { name: 'Cancel' }).click()
    await page.locator('.ant-popconfirm:visible').waitFor({ state: 'hidden' })
    await button('Delete agent').click()
    await page.getByText('Delete Lin #1?', { exact: true }).waitFor()
    await page.locator('.ant-popconfirm:visible').getByRole('button', { name: 'Cancel' }).click()
    const edit = button('Edit agent')
    await edit.waitFor()
    const bounds = await edit.boundingBox()
    assert(bounds.x >= 0 && bounds.x + bounds.width <= 320)
    await page.setViewportSize({ width: 390, height: 844 })
    await button('Confirm Launch').click()
    const title = await page.locator('.setup-confirm-grid > div').first().boundingBox()
    assert(title.width > 250)
    await page.locator('.setup-confirm-grid').getByText('Reading Club', { exact: true }).waitFor()
  })

  await t.test('batch images preserve later edits and never restore a deleted resident', async t => {
    const { page, button } = await open(t, {
      mobile: true, extraAgents: [{ agent_id: 2, kwargs: { name: 'Sam', profile: { role: 'host' } } }],
    })
    await button('Use Saved Settings').click()
    await button('Browse Built-Ins').waitFor()
    await page.getByRole('combobox', { name: 'Setup step' }).press('Enter')
    await page.getByText('5 / 6 Edit', { exact: true }).click()
    const agents = page.getByRole('tab', { name: 'Agents', exact: true })
    const context = page.getByRole('tab', { name: 'Context', exact: true })
    const title = page.getByRole('textbox', { name: 'Experiment title', exact: true })
    const pending = Promise.withResolvers()
    await page.route('**/agent-studio/complete-role-visuals', route => pending.resolve(route))
    await agents.click()
    await button('Complete Role Images').click()
    const prompt = page.locator('.ant-popconfirm:visible')
    await prompt.getByRole('button', { name: 'OK' }).click()
    const route = await pending.promise
    await prompt.waitFor({ state: 'hidden' })
    const { draft } = route.request().postDataJSON()
    assert.equal(draft.experiment_context.title, 'Campus Reading')
    assert(await button('Edit agent').first().isDisabled())
    await button('Delete agent').last().click()
    await prompt.getByText('Delete Sam #2?', { exact: true }).waitFor()
    await prompt.getByRole('button', { name: 'OK' }).click()
    await prompt.waitFor({ state: 'hidden' })
    await page.getByText('Images 0 / 1', { exact: true }).waitFor()
    await context.click()
    await title.fill('Friday')
    await title.blur()
    await agents.click()
    const results = draft.init_config.agents.map(({ agent_id, kwargs }) => {
      kwargs.profile.appearance = { character_sprite: 'late-' + agent_id }
      return { agent_id, name: kwargs.name, status: 'completed' }
    })
    await route.fulfill({ json: { draft, completed_count: 2, failed_count: 0, results } })
    await page.getByText('Images 1 / 1', { exact: true }).waitFor()
    assert(await button('Edit agent').isEnabled())
    assert(await page.getByText('Sam', { exact: true }).isHidden())
    await context.click()
    assert.equal(await title.inputValue(), 'Friday')
    await button('Edit JSON').click()
    const source = page.getByRole('textbox', { name: 'experiment_context.json', exact: true })
    assert.equal(JSON.parse(await source.inputValue()).localized.zh.title, '读书会')
  })

  await t.test('a malformed saved context can be repaired without losing the original input', async t => {
    const { page, button, posts } = await open(t, { mobile: true, savedContext: ['old'] })
    await button('Use Saved Settings').click()
    await button('Browse Built-Ins').waitFor()
    await page.getByRole('combobox', { name: 'Setup step' }).press('Enter')
    await page.getByText('5 / 6 Edit', { exact: true }).click()
    const source = page.getByRole('textbox', { name: 'experiment_context.json', exact: true })
    assert.deepEqual(JSON.parse(await source.inputValue()), ['old'])
    assert(await button('Confirm Launch').isDisabled())
    await source.fill('{')
    await page.getByRole('tab', { name: 'Steps' }).click()
    await page.getByRole('tab', { name: 'Context' }).click()
    assert.equal(await source.inputValue(), '{')
    await source.fill('{"title":"Friday","background":"Meet at the gate."}')
    await button('Back to form').click()
    assert.equal(await page.getByRole('textbox', { name: 'Experiment title', exact: true }).inputValue(), 'Friday')
    assert(await button('Confirm Launch').isEnabled())
    assert.deepEqual(posts, [])
  })

  await t.test('a running session explains how to switch without overwriting settings', async t => {
    const { page, posts, button } = await open(t, { setup: false })
    await button('Use Saved Settings').click()
    await button('Browse Built-Ins').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByText('.\\scripts\\god.cmd configure', { exact: true }).waitFor()
    assert.equal(await button(/Start Now/).count(), 0)
    assert.deepEqual(posts, [])
  })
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
