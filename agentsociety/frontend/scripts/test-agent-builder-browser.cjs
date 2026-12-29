// Run against the production bundle with the same Chrome setup as the Setup tests.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
const { chromium } = require('playwright-core')

const agent = (id, name) => ({ agent_id: id, agent_type: 'PersonAgent', kwargs: { id, name } })

async function openStudio(t, respond, envModules = []) {
  const { preview } = await import('vite')
  const server = await preview({
    root: join(__dirname, '..'), configFile: false, preview: { host: '127.0.0.1', port: 0 },
  })
  t.after(() => server.close())
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ locale: 'en-US' })
  page.setDefaultTimeout(8000)
  await page.route('**/api/**', route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.endsWith('/agent_classes')) return route.fulfill({ json: { agents: {} } })
    if (path.endsWith('/1/init') && request.method() === 'GET') {
      return route.fulfill({ json: { path: 'town/1', config: { env_modules: envModules, agents: [agent(1, 'Alice')] } } })
    }
    return respond(route, path, request)
  })
  await page.goto(server.resolvedUrls.local[0] + 'agent-builder?lang=en&workspace_path=sample&hypothesis_id=town&experiment_id=1')
  const button = name => page.getByRole('button', { name: new RegExp(name + '$') })
  await button('Load').click()
  await page.getByRole('cell', { name: 'Alice', exact: true }).waitFor()
  return { page, button }
}

test('Role Studio cannot write a previous cast to an unloaded or failed destination', { timeout: 30000 }, async t => {
  const writes = []
  const { page, button } = await openStudio(t, (route, path, request) => {
    if (path.endsWith('/3/init')) return route.fulfill({ status: 404, body: 'No third experiment' })
    if (request.method() === 'PUT') writes.push([path, request.postDataJSON().agents[0].kwargs.name])
    return route.fulfill({ json: { path: 'town/2', config: { env_modules: [], agents: [agent(2, 'Bob')] } } })
  })
  const fields = page.locator('.agent-studio-shell-card input')
  for (const [i, value] of ['other', 'other', '2'].entries()) {
    const field = fields.nth(i)
    const original = await field.inputValue()
    await field.fill(value)
    assert(await button('Save').isDisabled())
    assert(await button('Batch Import').isDisabled())
    await field.fill(original)
    assert(await button('Save').isEnabled())
  }
  await fields.nth(2).fill('3')
  await button('Load').click()
  await page.getByText(/No third experiment/).waitFor()
  assert(await button('Save').isDisabled())
  await fields.nth(2).fill('2')
  await button('Load').click()
  await page.getByRole('cell', { name: 'Bob', exact: true }).waitFor()
  await button('Save').click()
  await page.getByText(/init_config.json saved/).waitFor()
  assert.deepEqual(writes, [['/api/v1/experiment-configs/town/2/init', 'Bob']])
})

test('Batch import accepts only a preview of the current text, format and file', { timeout: 30000 }, async t => {
  const pending = Promise.withResolvers()
  const submitted = Promise.withResolvers()
  const applied = []
  const preview = name => ({ valid_count: 1, invalid_count: 0, rows: [
    { row_index: 1, valid: true, errors: [], agent: agent(2, name) },
  ] })
  const { page, button } = await openStudio(t, (route, path, request) => {
    if (path.endsWith('/import-preview')) {
      const { content } = request.postDataJSON()
      if (content === 'Delayed') return pending.resolve(route)
      return route.fulfill({ json: preview(content) })
    }
    const { agents } = request.postDataJSON()
    applied.push(agents[0].kwargs.name)
    return submitted.resolve(route)
  })
  await button('Batch Import').click()
  const text = page.getByRole('dialog').locator('textarea')
  const apply = button('Apply Valid Rows')
  await text.fill('First')
  await button('Preview').click()
  await page.getByText(/2 · First/).waitFor()
  await button('Cancel').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await button('Batch Import').click()
  assert(await apply.isDisabled())
  await button('Preview').click()
  await page.getByText(/2 · First/).waitFor()
  await text.fill('Edited')
  assert(await apply.isDisabled())
  await button('Preview').click()
  await page.getByText(/2 · Edited/).waitFor()
  await page.getByText('CSV', { exact: true }).click()
  assert(await apply.isDisabled())
  const upload = page.locator('input[type=file][accept=".csv,.json"]')
  await upload.setInputFiles({ name: 'draft.csv', mimeType: 'text/csv', buffer: Buffer.from('Edited') })
  await page.waitForSelector('.ant-upload-list-item-actions button')
  await button('Preview').click()
  await page.getByText(/2 · Edited/).waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  const previewTable = page.getByRole('dialog').getByRole('table')
  await previewTable.getByRole('columnheader', { name: 'Preview' }).waitFor()
  const target = await previewTable.getByText(/2 · Edited/).boundingBox()
  assert(target.x >= 0 && target.x + target.width <= 320)
  await page.locator('.ant-upload-list-item-actions button').click()
  assert(await apply.isDisabled())
  assert.equal(await page.getByLabel('CSV or JSON content to import').inputValue(), 'Edited')
  await page.evaluate(() => {
    const read = File.prototype.text
    File.prototype.text = function () {
      return this.name === 'broken.csv' ? Promise.reject(new Error('Unreadable file')) : read.call(this)
    }
  })
  await upload.setInputFiles({ name: 'broken.csv', mimeType: 'text/csv', buffer: Buffer.from('broken') })
  await page.getByText(/Unreadable file/).waitFor()
  assert.equal(await text.inputValue(), 'Edited')
  assert(await apply.isDisabled())
  await text.fill('Delayed')
  await button('Preview').click()
  const older = await pending.promise
  await upload.setInputFiles({
    name: 'new.csv', mimeType: 'text/csv', buffer: Buffer.from('Current'),
  })
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(el => el.value === 'Current'))
  await button('Preview').click()
  await page.getByText(/2 · Current/).waitFor()
  const received = page.waitForResponse(response => response.url().includes('/import-preview'))
  await older.fulfill({ json: preview('Delayed') })
  await (await received).finished()
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  await apply.click()
  const request = await submitted.promise
  assert(await button('Cancel').isDisabled())
  assert(!(await text.isEditable()))
  await request.fulfill({ json: { path: 'town/1', config: { agents: [agent(2, 'Current')], env_modules: [] } } })
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.deepEqual(applied, ['Current'])
})

test('Batch import respects a local deletion and a failed save keeps the draft', { timeout: 30000 }, async t => {
  const writes = []
  const { page, button } = await openStudio(t, (route, path, request) => {
    if (path.endsWith('/import-preview')) {
      return route.fulfill({ json: { valid_count: 1, invalid_count: 0, rows: [
        { row_index: 1, valid: true, errors: [], agent: agent(2, 'Bob') },
      ] } })
    }
    const body = request.postDataJSON()
    writes.push([request.method(), body.agents.map(a => a.kwargs.name), body.env_modules])
    if (writes.length === 1) return route.fulfill({ status: 500, body: 'Save interrupted' })
    return route.fulfill({ json: { path: 'town/1', config: body } })
  }, [
    { module_type: 'SimpleSocialSpace', kwargs: { agent_id_name_pairs: [[1, 'Alice']] } },
    { module_type: 'PixelTownSocialEnv', kwargs: { map_id: 'town', initial_locations: { 1: 'park' } } },
    { module_type: 'Weather', kwargs: { forecast: 'rain' } },
  ])

  const alice = page.getByRole('cell', { name: 'Alice', exact: true })
  const bob = page.getByRole('cell', { name: 'Bob', exact: true })
  await button('Delete').click()
  await page.locator('.ant-popconfirm .ant-btn-primary').click()
  await alice.waitFor({ state: 'hidden' })
  assert(await button('Save').isDisabled())
  await button('Load').click()
  await page.getByRole('button', { name: 'Discard and load' }).waitFor()
  await page.locator('.ant-popconfirm:visible').getByRole('button', { name: 'Cancel' }).click()
  await button('Batch Import').click()
  await page.getByRole('dialog').locator('textarea').fill('Bob')
  await button('Preview').click()
  await button('Add to draft').click()
  await bob.waitFor()
  assert.equal(await alice.count(), 0)
  assert.deepEqual(writes, [])

  await button('Save').click()
  await page.getByText(/Save interrupted/).waitFor()
  await page.getByText(/Unsaved changes/).waitFor()
  assert(await bob.isVisible())
  await button('Save').click()
  await page.getByText(/init_config.json saved/).waitFor()
  const expected = [
    { module_type: 'SimpleSocialSpace', kwargs: { agent_id_name_pairs: [[2, 'Bob']] } },
    { module_type: 'PixelTownSocialEnv', kwargs: { map_id: 'town', agent_id_name_pairs: [[2, 'Bob']], initial_locations: {} } },
    { module_type: 'Weather', kwargs: { forecast: 'rain' } },
  ]
  assert.deepEqual(writes, [['PUT', ['Bob'], expected], ['PUT', ['Bob'], expected]])
  await page.getByText(/Unsaved changes/).waitFor({ state: 'hidden' })
  assert.equal(await alice.count(), 0)
})
