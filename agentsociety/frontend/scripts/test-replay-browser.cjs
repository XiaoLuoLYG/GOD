// Run against the production build with the same Chrome installation as the Setup tests.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
const { chromium } = require('playwright-core')

test('Replay keeps step, time and event together while a frame is pending', { timeout: 30000 }, async t => {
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
  await page.routeWebSocket('**/ws*', () => {})
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const reply = json => route.fulfill({ json })
    if (path.endsWith('/map')) return reply({
      map_id: 'town', tiled_map_url: '/api/tiled', tile_size: 32, locations: [], interactions: [],
    })
    if (path.endsWith('/tiled')) return reply({
      type: 'map', orientation: 'orthogonal', width: 1, height: 1, tilewidth: 32, tileheight: 32,
      tilesets: [], layers: [{ name: 'Collisions', type: 'tilelayer', width: 1, height: 1, data: [0] }],
    })
    if (path.endsWith('/sessions')) return reply({ status: 'waiting', step_count: timeline.length })
    if (path.endsWith('/timeline')) return reply(timeline)
    if (path.endsWith('/agents/profiles')) return reply([])
    if (path.endsWith('/steps/1/bundle')) return pending.resolve(route)
    if (path.endsWith('/bundle')) return reply(bundle(Number(path.split('/').at(-2))))
    return reply({})
  })

  await page.goto(server.resolvedUrls.local[0] + 'pixel-replay/town/1?workspace_path=sample')
  const header = page.locator('.pixel-rail-control-header')
  const card = page.locator('.pixel-step-card')
  const slider = page.locator('.pixel-replay-range')
  await card.getByText('Closing').waitFor()
  await slider.press('Home')
  await card.getByText('Opening').waitFor()
  await page.getByRole('combobox', { name: 'Replay speed' }).waitFor({ state: 'attached' })
  assert.equal(await slider.getAttribute('aria-label'), 'Replay position')
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Replay step 1')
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
