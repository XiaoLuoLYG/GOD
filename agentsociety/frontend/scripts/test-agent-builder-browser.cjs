// Run against the production bundle with the same Chrome setup as the Setup tests.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
const { chromium } = require('playwright-core')

const agent = (id, name) => ({ agent_id: id, agent_type: 'PersonAgent', kwargs: { id, name } })

async function openStudio(t, respond, envModules = [], initialAgent = agent(1, 'Alice')) {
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
      return route.fulfill({ json: { path: 'town/1', config: { env_modules: envModules, agents: [initialAgent] } } })
    }
    return respond(route, path, request)
  })
  await page.goto(server.resolvedUrls.local[0] + 'agent-builder?lang=en&workspace_path=sample&hypothesis_id=town&experiment_id=1')
  const button = name => page.getByRole('button', { name: new RegExp(name + '$') })
  await button('Load').click()
  await page.getByRole('cell').getByText('Alice', { exact: true }).waitFor()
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

test('All role steps keep their controls in view on a 720p display', { timeout: 30000 }, async t => {
  const { page, button } = await openStudio(t, route => route.fulfill({ json: { packs: [] } }))
  await page.setViewportSize({ width: 1280, height: 720 })
  await button('Edit').click()
  const dialog = page.getByRole('dialog')
  const footer = dialog.locator('.ant-modal-footer')
  await footer.waitFor()
  await dialog.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished))
  })
  const next = footer.getByRole('button', { name: 'Next', exact: true })
  for (let step = 0; step < 6; step++) {
    const bounds = await footer.boundingBox()
    assert(bounds && bounds.y >= 0 && bounds.y + bounds.height <= 721, 'footer fits at step ' + (step + 1))
    if (step < 5) await next.click()
  }
  await dialog.locator('.agent-studio-review').waitFor()
})

test('Stored choices appear once and can still be customized and reviewed', { timeout: 30000 }, async t => {
  const initial = agent(1, 'Alice')
  initial.kwargs.profile = { role: 'Librarian', persona: 'Knows every shelf.' }
  const writes = []
  const { page, button } = await openStudio(t, (route, path, request) => {
    if (request.method() !== 'GET') writes.push(path)
    return route.fulfill({ json: { packs: [] } })
  }, [], initial)
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Edit').click()
  const dialog = page.getByRole('dialog')
  const next = dialog.getByRole('button', { name: 'Next', exact: true })
  await next.click()
  const group = dialog.locator('.agent-studio-choice-group').first()
  assert.equal(await group.getByText('Librarian', { exact: true }).count(), 1)
  await group.getByRole('button', { name: 'Custom · Role' }).click()
  const field = group.getByRole('textbox', { name: 'Custom · Role' })
  assert.equal(await field.inputValue(), 'Librarian')
  await field.fill('Teacher')
  await field.press('Enter')
  const choice = group.getByRole('button', { name: 'Teacher', exact: true })
  await choice.waitFor()
  assert.equal(await choice.getAttribute('aria-pressed'), 'true')
  await group.getByRole('button', { name: 'Librarian', exact: true }).click()
  assert.equal(await choice.getAttribute('aria-pressed'), 'false')
  for (let i = 0; i < 4; i++) await next.click()
  const review = dialog.locator('.agent-studio-review')
  await review.waitFor()
  assert.equal(await review.getByText('Alice', { exact: true }).count(), 1)
  assert.equal(await review.getByText('Knows every shelf.', { exact: true }).count(), 1)
  assert(await review.getByRole('button', { name: /Save to Agent Hub/ }).isVisible())
  assert(await review.getByRole('button', { name: /Export Zip/ }).isVisible())
  assert.deepEqual(writes, [])
})

async function selectPhoto(page, name) {
  const dialog = page.getByRole('dialog')
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1])
  await dialog.locator('input[type=file][accept="image/*"]').setInputFiles({
    name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  })
  await dialog.getByLabel('Image API key', { exact: true }).waitFor()
  assert(await dialog.getByLabel('Model name', { exact: true }).isVisible())
}

async function confirmPhoto(page, action) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /Generate Role Image$/ }).click()
  const prompt = page.locator('.ant-popconfirm:visible')
  await prompt.getByText(/Charges may apply/).waitFor()
  await prompt.getByRole('button', { name: action, exact: true }).click()
  await prompt.waitFor({ state: 'hidden' })
}

test('A late role image keeps the review open when the appearance step disappears', { timeout: 30000 }, async t => {
  const pending = Promise.withResolvers()
  const { page, button } = await openStudio(t, (route, path) => {
    if (path.endsWith('/agent-studio/character')) return pending.resolve(route)
    return route.fulfill({ json: { packs: [] } })
  }, [{ module_type: 'PixelTownSocialEnv', kwargs: { map_id: 'town', initial_locations: { 1: 'park' } } }])
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setViewportSize({ width: 390, height: 844 })
  const dialog = page.getByRole('dialog')
  const save = dialog.getByRole('button', { name: 'Save Agent', exact: true })
  const next = dialog.getByRole('button', { name: 'Next', exact: true })
  await button('Edit').click()
  await selectPhoto(page, 'late.png')
  await confirmPhoto(page, 'OK')
  const route = await pending.promise
  for (let i = 0; i < 5; i++) await next.click()
  assert(await save.isDisabled())
  assert(await dialog.getByRole('group', { name: '6 / 6 · Review' }).evaluate(el => document.activeElement === el))
  await route.fulfill({ json: {
    sprite_name: 'late', filename: 'late.png', image_url: '/late.png', frame_width: 32, frame_height: 32,
  } })
  await dialog.getByRole('group', { name: '5 / 5 · Review' }).waitFor()
  assert(await save.isEnabled())
  assert.deepEqual(errors, [])
})

test('Removing a photo keeps the last working sprite and other edits', { timeout: 40000 }, async t => {
  const initial = agent(1, 'Alice')
  initial.kwargs.profile = {
    appearance: { character_sprite: 'original', photo_reference: 'saved.png' },
    role: 'Librarian',
  }
  const images = [], saves = []
  const { page, button } = await openStudio(t, (route, path, request) => {
    if (path.endsWith('/agent-studio/character')) {
      images.push(request.method())
      if (images.length === 1) return route.fulfill({ status: 503, body: 'Image service unavailable' })
      return route.fulfill({ json: {
        sprite_name: 'generated', filename: 'generated.png', image_url: '/generated.png',
        frame_width: 32, frame_height: 32,
      } })
    }
    if (request.method() === 'PUT') {
      const config = request.postDataJSON()
      saves.push(config.agents[0].kwargs)
      return route.fulfill({ json: { path: 'town/1', config } })
    }
    return route.fulfill({ json: { packs: [] } })
  }, [{ module_type: 'PixelTownSocialEnv', kwargs: { map_id: 'town', initial_locations: { 1: 'park' } } }], initial)
  await page.setViewportSize({ width: 320, height: 568 })
  const dialog = page.getByRole('dialog')
  const remove = dialog.getByRole('button', { name: 'Remove photo', exact: true })
  const next = dialog.getByRole('button', { name: 'Next', exact: true })
  const save = dialog.getByRole('button', { name: 'Save Agent', exact: true })
  await button('Edit').click()
  await selectPhoto(page, 'discard.png')
  await remove.press('Enter')
  const choose = dialog.locator('.agent-studio-photo-button')
  assert(await choose.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(images, [])

  for (const outcome of ['failure', 'success']) {
    await button('Edit').click()
    if (outcome === 'failure') await dialog.locator('input[id$="-name"]').fill('Alicia')
    await selectPhoto(page, 'new.png')
    if (outcome === 'failure') {
      await confirmPhoto(page, 'Cancel')
      assert.deepEqual(images, [])
      await confirmPhoto(page, 'OK')
      await page.getByText(/Image service unavailable/).waitFor()
    } else {
      await confirmPhoto(page, 'OK')
      await dialog.getByText('generated', { exact: true }).waitFor()
      await selectPhoto(page, 'replacement.png')
    }
    await remove.waitFor()
    for (let i = 0; i < 4; i++) await next.click()
    assert(await save.isDisabled())
    assert(await dialog.locator('.ant-modal-footer').getByRole('button', { name: 'Remove photo' }).isVisible())
    assert(await dialog.getByRole('group', { name: '5 / 5 · Review' }).evaluate(el => document.activeElement === el))
    await remove.press('Enter')
    assert(await save.isEnabled())
    assert(await save.evaluate(el => el === document.activeElement))
    await save.click()
    await dialog.waitFor({ state: 'hidden' })
    const saved = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/1/init'))
    await button('Save').click()
    await saved
    await page.getByText(/init_config.json saved/).first().waitFor()
    const row = saves.at(-1)
    assert.equal(row.name, 'Alicia')
    assert.equal(row.profile.role, 'Librarian')
    assert.equal(row.profile.appearance.character_sprite, outcome === 'failure' ? 'original' : 'generated')
    assert.equal(row.profile.appearance.photo_reference, outcome === 'failure' ? 'saved.png' : 'new.png')
    assert(!JSON.stringify(row).includes('replacement.png'))
    assert(!JSON.stringify(row).includes('blob:'))
  }
  assert.deepEqual(images, ['POST', 'POST'])
  assert.equal(saves.length, 2)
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
  const expand = page.locator('.ant-table-row-expand-icon').first()
  const details = page.locator('.agent-studio-record')
  assert(await details.isHidden())
  await expand.press('Enter')
  await details.waitFor()
  const regions = details.getByRole('region')
  assert.equal(await regions.count(), 2)
  await regions.first().focus()
  await page.keyboard.press('Tab')
  assert(await regions.last().evaluate(node => document.activeElement === node))
  assert.match(await details.innerText(), /"name":\s*"Alice"/)
  await expand.press('Enter')
  await details.waitFor({ state: 'hidden' })
  await button('Delete').click()
  await page.getByText('Delete Alice #1?', { exact: true }).waitFor()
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
