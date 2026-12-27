// Run after vite build. CI keeps playwright-core in a separate NODE_PATH.
const assert = require('node:assert/strict')
const { join } = require('node:path')
const test = require('node:test')
require('./test-agent-builder-browser.cjs')
const { chromium } = require('playwright-core')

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
