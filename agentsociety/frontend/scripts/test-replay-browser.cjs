// Run against the production build with the same Chrome installation as the Setup tests.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
const { chromium } = require('playwright-core')

async function openReplay(t, profiles = [], retryTiles = false) {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(8000)
  await page.clock.install()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const timeline = ['08:20', '08:50', '09:20'].map((t, step) => ({ t, step }))
  const bundle = step => ({
    // The first frame uses the timeline fallback while the next step is in flight.
    step, t: step === 0 ? null : timeline[step].t,
    env_state_rows: { town: { row: { latest_event: ['Opening', 'Meeting', 'Closing'][step] } } },
  })
  const pending = Promise.withResolvers()
  const requests = { tiles: 0, map: 0, sessions: 0 }
  const socket = Promise.withResolvers()
  await page.routeWebSocket('**/ws*', route => socket.resolve(route))
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const reply = json => route.fulfill({ json })
    if (path.endsWith('/map')) return reply({
      map_id: 'town', tiled_map_url: '/api/tiled', tile_size: 32, locations: [], interactions: [],
      tilesets: retryTiles ? [{ name: 'ground', image_url: '/api/ground.png' }] : [],
    })
    if (path.endsWith('/ground.png')) {
      if (++requests.tiles === 1) return route.fulfill({ status: 503 })
      return route.fulfill({ path: join(__dirname, '../public/pixel-town/characters/Maria_Lopez.png') })
    }
    if (path.endsWith('/tiled')) requests.map++
    if (path.endsWith('/sessions')) requests.sessions++
    if (path.endsWith('/tiled')) return reply({
      type: 'map', orientation: 'orthogonal', width: 1, height: 1, tilewidth: 32, tileheight: 32,
      tilesets: retryTiles ? [{ firstgid: 1, name: 'ground', tilewidth: 32, tileheight: 32, image: 'ground.png' }] : [],
      layers: [{ name: 'Collisions', type: 'tilelayer', width: 1, height: 1, data: [0] }],
    })
    if (path.endsWith('/sessions')) return reply({ status: 'waiting', step_count: timeline.length })
    if (path.endsWith('/timeline')) return reply(timeline)
    if (path.endsWith('/agents/profiles')) return reply(profiles)
    if (path.endsWith('/steps/1/bundle')) return pending.resolve(route)
    if (path.endsWith('/bundle')) return reply(bundle(Number(path.split('/').at(-2))))
    return reply({})
  })

  await page.goto(server.resolvedUrls.local[0] + 'pixel-replay/town/1?workspace_path=sample')
  await page.locator('.pixel-step-card').getByText('Closing').waitFor()
  return { page, errors, pending, bundle, requests, socket: socket.promise }
}

test('A missing tileset can be retried without restarting the experiment or losing an unsent question', { timeout: 30000 }, async t => {
  const { page, requests, errors } = await openReplay(t, [{ id: 7, name: 'Lin' }], true)
  const map = page.locator('.pixel-town-canvas')
  await map.getByRole('alert').waitFor()
  assert.equal(await map.locator('.pixel-agent-name-label').count(), 0)
  const text = page.locator('.pixel-command-input textarea').first()
  await text.fill('/ask @Lin #7 Hello')
  const sessions = requests.sessions
  await map.getByRole('button', { name: 'Try again' }).click()
  await map.locator('.pixel-agent-name-label').waitFor()
  assert.equal(await text.inputValue(), '/ask @Lin #7 Hello')
  assert.deepEqual(requests, { map: 1, tiles: 2, sessions })
  assert.deepEqual(errors, [])
})

test('Auto Run needs confirmation and can be paused immediately', { timeout: 30000 }, async t => {
  const { page, errors } = await openReplay(t)
  const calls = []
  await page.route(/\/(auto|pause)(\?|$)/, route => {
    const action = new URL(route.request().url()).pathname.split('/').pop()
    calls.push(action)
    return route.fulfill({ json: { status: action === 'auto' ? 'auto' : 'waiting', step_count: 3 } })
  })
  const run = page.getByRole('button', { name: 'Auto Run', exact: true })
  const dialog = page.getByRole('dialog')
  await run.click()
  await dialog.getByText(/model charges/).waitFor()
  await page.waitForFunction(() => document.activeElement.closest('.ant-modal-wrap'))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(calls, [])
  await run.click()
  await dialog.getByRole('button', { name: 'Start running' }).click()
  await page.getByRole('button', { name: 'Pause Run', exact: true }).click()
  await run.waitFor()
  assert.deepEqual(calls, ['auto', 'pause'])
  assert.deepEqual(errors, [])
})

test('Late auto and pause responses cannot undo newer live events', { timeout: 30000 }, async t => {
  const { page, socket, errors } = await openReplay(t)
  const ws = await socket
  const auto = Promise.withResolvers()
  const pause = Promise.withResolvers()
  await page.route(/\/auto(\?|$)/, route => auto.resolve(route))
  await page.route(/\/pause(\?|$)/, route => pause.resolve(route))
  const start = page.getByRole('button', { name: 'Auto Run', exact: true })
  const stop = page.getByRole('button', { name: 'Pause Run', exact: true })
  const status = (state, count) => ({ status: state, auto_running: state === 'auto', step_count: count })
  await start.click()
  await page.getByRole('button', { name: 'Start running' }).click()
  const started = await auto.promise
  ws.send(JSON.stringify({ type: 'step_started', status: status('auto', 4) }))
  await page.getByText('Live run · 4 steps').waitFor()
  await started.fulfill({ json: status('auto', 3) })
  await stop.click()
  const paused = await pause.promise
  assert.equal(await page.getByText('Live run · 4 steps').count(), 1)
  ws.send(JSON.stringify({ type: 'auto_paused', status: status('waiting', 4) }))
  await start.waitFor()
  await paused.fulfill({ json: status('auto', 4) })
  await page.locator('.pixel-rail-auto-actions button:enabled').first().waitFor()
  assert.equal(await start.isEnabled(), true)
  assert.deepEqual(errors, [])
})

test('Play from the last recorded step restarts the replay without running a new step', { timeout: 30000 }, async t => {
  const { page, requests, errors } = await openReplay(t)
  const sessions = requests.sessions
  await page.getByRole('button', { name: 'Play', exact: true }).click()
  await page.locator('.pixel-step-card').getByText('Opening').waitFor()
  await page.getByText('Pause', { exact: true }).click()
  assert.equal(await page.locator('.pixel-replay-range').inputValue(), '0')
  assert.equal(requests.sessions, sessions)
  assert.deepEqual(errors, [])
})

test('Replay keeps step, time and event together while a frame is pending', { timeout: 30000 }, async t => {
  const { page, errors, pending, bundle } = await openReplay(t)
  const header = page.locator('.pixel-rail-control-header')
  const card = page.locator('.pixel-step-card')
  const slider = page.locator('.pixel-replay-range')
  await slider.press('Home')
  await card.getByText('Opening').waitFor()
  await page.getByText('Play', { exact: true }).click()
  const middle = await pending.promise
  // Delay the response for longer than one playback interval.
  await page.clock.fastForward(1500)
  assert.equal(await slider.inputValue(), '1')
  assert.match(await header.innerText(), /Replay step 1[\s\S]*08:20/)
  assert.match(await card.innerText(), /Step 1[\s\S]*Opening/)
  await middle.fulfill({ json: bundle(1) })
  await card.getByText('Meeting').waitFor()
  assert.match(await header.innerText(), /Replay step 2[\s\S]*08:50/)
  assert.match(await card.innerText(), /Step 2[\s\S]*Meeting/)
  await card.getByText('Closing').waitFor()
  assert.match(await header.innerText(), /Replay step 3[\s\S]*09:20/)
  assert.deepEqual(errors, [])
})

test('Replay camera controls stay tappable and the command box leaves the map visible', { timeout: 30000 }, async t => {
  const { page, errors } = await openReplay(t)
  const map = page.locator('.pixel-town-canvas')
  const composer = page.locator('.pixel-map-command-composer')
  const buttons = page.locator('.pixel-canvas-controls button, .pixel-canvas-actions button')

  const placeholder = await page.locator('.pixel-command-input textarea').first().getAttribute('placeholder')
  assert.doesNotMatch(placeholder, /@/)
  await page.locator('[data-map-state="ready"]').waitFor()
  for (const [width, height] of [[1366, 768], [1280, 720], [1024, 768], [390, 844], [320, 568], [768, 1024]]) {
    await page.setViewportSize({ width, height })
    await page.getByRole('button', { name: 'New Experiment' }).hover()
    await page.clock.fastForward(600)
    const blocked = await buttons.evaluateAll(nodes => nodes.flatMap(button => {
      const { left, top, width, height } = button.getBoundingClientRect()
      const target = document.elementFromPoint(left + width / 2, top + height / 2)
      return button.contains(target) ? [] : [button.innerText || button.querySelector('span[role=img]')?.ariaLabel]
    }))
    assert.deepEqual(blocked, [], 'Covered map actions at ' + width + 'px')
    const bounds = await map.boundingBox()
    const input = await composer.boundingBox()
    assert(input.y >= bounds.y + bounds.height, 'The command box covers the map at ' + width + 'px')
    assert(input.x >= 0 && input.x + input.width <= width)
    if (width >= 1024) {
      const live = await page.getByRole('tab', { name: 'Live Console', exact: true }).boundingBox()
      const strip = await page.locator('.pixel-rail-tabs .ant-tabs-nav-wrap').boundingBox()
      assert(live && strip && live.x + live.width <= Math.min(width, strip.x + strip.width) + 1,
        'Live Console is clipped at ' + width + 'px')
      assert(input.x >= bounds.x && input.x + input.width <= bounds.x + bounds.width + 1)
      assert(input.y + input.height <= height + 1)
    }
    assert.equal(await buttons.count(), 6)
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    await page.getByRole('button', { name: 'Zoom out', exact: true }).click()
    await page.getByRole('button', { name: /Reset to fit map area/ }).click()
    await page.clock.fastForward(600)
    await page.getByRole('button', { name: 'New Experiment' }).hover()
    assert.match(page.url(), /pixel-replay\/town\/1/)
  }
  assert.deepEqual(errors, [])
})

test('The first question uses the current roster and keeps the chosen tab when a reply arrives', { timeout: 30000 }, async t => {
  const profiles = [{ id: 7, name: 'Lin' }]
  const { page, errors } = await openReplay(t, profiles)
  const answer = Promise.withResolvers()
  await page.route('**/ask*', route => answer.resolve(route))
  await page.setViewportSize({ width: 390, height: 844 })
  const input = page.locator('.pixel-command-input textarea').first()
  const example = await input.getAttribute('placeholder')
  assert.equal(example, '/ask @Lin #7 How are you feeling?')
  await input.fill('/ask @1 Hello')
  await page.getByText(/choose a resident from the list/).waitFor()
  assert(await page.locator('.pixel-command-send').isDisabled())
  await input.fill(example)
  await page.getByRole('button', { name: /Send/ }).click()
  const request = await answer.promise
  assert.deepEqual(request.request().postDataJSON().target, { type: 'agent', agent_id: 7 })
  const live = page.getByRole('tab', { name: 'Live Console' })
  const result = page.locator('.pixel-live-result-text')
  await result.waitFor()
  assert.equal(await live.getAttribute('aria-selected'), 'true')
  assert.equal(await page.locator('.pixel-live-target').innerText(), 'Ask Lin · #7')
  const box = await result.boundingBox()
  assert(box.y >= 0 && box.y < 844)
  const summary = page.getByRole('tab', { name: 'Summary' })
  await summary.click()
  await request.fulfill({ json: { status: 'waiting', step_count: 3, result: 'Ready to read.' } })
  await page.getByText('Ready to read.', { exact: true }).waitFor({ state: 'attached' })
  assert.equal(await summary.getAttribute('aria-selected'), 'true')
  await live.click()
  const info = page.locator('.pixel-live-result-card details')
  await info.locator('summary').press('Enter')
  assert((await info.innerText()).includes(example))
  await page.getByText('Ready to read.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Switch to Chinese' }).click()
  assert.equal(await input.getAttribute('placeholder'), '/ask @Lin #7 你现在感觉如何？')

  // A reserved name could be interpreted as a broadcast. Never offer that example.
  profiles[0].name = 'All'
  await page.reload()
  await input.waitFor()
  assert.doesNotMatch(await input.getAttribute('placeholder'), /@/)
  assert.deepEqual(errors, [])
})

test('a chosen recipient stays separate from the text, even when the question mentions another user', { timeout: 30000 }, async t => {
  const { page, errors } = await openReplay(t, [
    { id: 4, name: 'Lin' }, { id: 7, name: 'Lin' }, { id: 8, name: 'All' },
  ])
  await page.setViewportSize({ width: 320, height: 568 })
  const input = page.locator('.pixel-command-input textarea').first()
  const send = page.locator('.pixel-command-send')
  const sent = []
  await page.route(/\/(ask|intervene)(?:\?|$)/, route => {
    const payload = route.request().postDataJSON()
    sent.push(payload)
    return route.fulfill({ json: {
      status: 'waiting', step_count: 3, artifact_name: 'ask_live_step_3.md',
      result: 'Target: Lin (agent_id=7)\nSimulation time: 09:20\nCompleted steps: 3\n\n### Lin (agent_id=7)\nI am reading.',
    } })
  })
  const target = page.getByRole('combobox', { name: 'Ask a resident or the system' })
  const change = page.getByRole('button', { name: 'Change recipient' })
  await target.selectOption({ label: 'All #8' })
  assert.equal(await input.inputValue(), '')
  assert.match(await page.locator('.pixel-command-header').innerText(), /Ask All · #8/)
  assert(await send.isDisabled())
  await input.fill('What does @all mean?')
  await change.click()
  assert(await send.isDisabled())
  assert.equal(await input.inputValue(), 'What does @all mean?')
  await page.getByRole('combobox', { name: 'Choose an intervention target' }).selectOption({ label: 'Lin #4' })
  assert.match(await page.locator('.pixel-command-header').innerText(), /Intervene Lin · #4/)
  await change.click()
  await target.selectOption({ label: 'Lin #7' })
  assert.equal(await input.inputValue(), 'What does @all mean?')
  assert.match(await page.locator('.pixel-command-header').innerText(), /Ask Lin · #7/)
  await page.waitForFunction(() => document.activeElement.matches('.pixel-command-input textarea'))
  await input.press('End')
  await input.press('Shift+Enter')
  await page.keyboard.type('Ask @System too.')
  assert.deepEqual(sent, [])
  await send.click()
  const card = page.locator('.pixel-live-result-card').first()
  await card.getByText('I am reading.', { exact: true }).waitFor()
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].target, { type: 'agent', agent_id: 7 })
  assert.equal(sent[0].question, 'What does @all mean?\nAsk @System too.')
  assert.equal(await card.locator('.pixel-live-prompt').textContent(), sent[0].question)
  assert.equal(await card.locator('.pixel-live-result-text').textContent(), 'I am reading.')
  assert(!(await card.getByText('ask_live_step_3.md').isVisible()))
  await card.locator('summary').press('Enter')
  assert.match(await card.innerText(), /Simulation time: 09:20/)
  assert.doesNotMatch(await card.innerText(), /\/ask /)
  assert(await card.getByText('ask_live_step_3.md').isVisible())
  await target.waitFor()
  await input.fill('Meet at noon.')
  assert(await send.isDisabled())
  await page.getByRole('combobox', { name: 'Choose an intervention target' }).selectOption({ label: 'All #8' })
  await input.press('Enter')
  await page.waitForFunction(() => document.querySelectorAll('.pixel-live-result-card').length === 2)
  await target.waitFor()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1].target, { type: 'agent', agent_id: 8 })
  assert.equal(sent[1].instruction, 'Meet at noon.')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  assert.deepEqual(errors, [])
})
