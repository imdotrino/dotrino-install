import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'

const pkgRoot = fileURLToPath(new URL('..', import.meta.url))

const html = `<!doctype html><html lang="es"><body>
<dotrino-install id="btn"></dotrino-install>
<script type="module">
  import * as api from '/src/index.js'
  window.cc = api
  // Simula un BeforeInstallPromptEvent diferido como el de Chromium.
  window.fakePrompt = () => {
    const e = new Event('beforeinstallprompt')
    e.prompt = () => { window._promptCalled = true }
    e.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' })
    window.dispatchEvent(e)
  }
  window.fakeInstalled = () => window.dispatchEvent(new Event('appinstalled'))
</script>
</body></html>`

const server = createServer(async (req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    res.setHeader('content-type', 'text/html')
    return res.end(html)
  }
  try {
    const body = await readFile(pkgRoot + req.url.replace(/^\//, ''))
    res.setHeader('content-type', req.url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream')
    res.end(body)
  } catch {
    res.statusCode = 404
    res.end('not found')
  }
})
await new Promise((r) => server.listen(0, r))
const baseUrl = `http://localhost:${server.address().port}/`

const browser = await chromium.launch()
const results = {}
const fail = (k, msg) => { results[k] = '✗ ' + msg; console.error('FAIL', k, msg) }
const ok = (k) => { results[k] = '✓' }

// ── Caso A: Chromium de escritorio (no iOS, sin prompt todavía → oculto) ──
{
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => customElements.get('dotrino-install') && window.cc, null, { timeout: 5000 })

  // 1. registrado
  results['element-registered'] = (await page.evaluate(() => !!customElements.get('dotrino-install'))) ? '✓' : '✗'

  // 2. sin prompt y no-iOS: canInstall=false y host oculto
  const hiddenInit = await page.evaluate(() => window.cc.canInstall() === false && document.querySelector('#btn').hidden === true)
  hiddenInit ? ok('hidden-when-no-prompt') : fail('hidden-when-no-prompt', 'should be hidden without a prompt on desktop')

  // 3. tras beforeinstallprompt: aparece el botón con texto "Instalar" (es)
  await page.evaluate(() => window.fakePrompt())
  await page.waitForTimeout(50)
  const shown = await page.evaluate(() => {
    const el = document.querySelector('#btn')
    const lbl = el.shadowRoot?.querySelector('.lbl')?.textContent
    return !el.hidden && window.cc.canInstall() === true && window.cc.hasNativePrompt() === true && lbl === 'Instalar App'
  })
  shown ? ok('shows-on-bip') : fail('shows-on-bip', 'should show the "Instalar" button after beforeinstallprompt')

  // 4. click dispara prompt() nativo
  await page.evaluate(() => document.querySelector('#btn').shadowRoot.querySelector('button.trigger').click())
  await page.waitForTimeout(50)
  const promptCalled = await page.evaluate(() => window._promptCalled === true)
  promptCalled ? ok('click-fires-native-prompt') : fail('click-fires-native-prompt', 'the click did not call prompt()')

  // 5. tras aceptar (userChoice) y consumir, ya no hay prompt nativo
  const consumed = await page.evaluate(() => window.cc.hasNativePrompt() === false)
  consumed ? ok('prompt-consumed') : fail('prompt-consumed', 'the prompt should be consumed after use')

  // 6. appinstalled → canInstall false, oculto
  await page.evaluate(() => window.fakeInstalled())
  await page.waitForTimeout(50)
  const afterInstall = await page.evaluate(() => window.cc.isAppInstalled() === true && document.querySelector('#btn').hidden === true)
  afterInstall ? ok('hides-after-appinstalled') : fail('hides-after-appinstalled', 'should hide after appinstalled')

  if (errors.length) fail('no-page-errors-desktop', errors.join(' | '))
  else ok('no-page-errors-desktop')
  await page.close()
}

// ── Caso B: iOS (userAgent iPhone) → botón visible sin prompt, click abre modal ──
{
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.goto(baseUrl, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => customElements.get('dotrino-install') && window.cc, null, { timeout: 5000 })

  // iOS: canInstall true aunque no haya prompt
  const iosShows = await page.evaluate(() => window.cc.isIOS() === true && window.cc.canInstall() === true && !document.querySelector('#btn').hidden)
  iosShows ? ok('ios-shows-without-prompt') : fail('ios-shows-without-prompt', 'iOS should offer install without beforeinstallprompt')

  // click en iOS → abre modal de instrucciones (sin alert)
  await page.evaluate(() => document.querySelector('#btn').shadowRoot.querySelector('button.trigger').click())
  await page.waitForTimeout(80)
  const modalOpen = await page.evaluate(() => !!document.querySelector('#btn').shadowRoot.querySelector('.backdrop .card h2'))
  modalOpen ? ok('ios-click-opens-modal') : fail('ios-click-opens-modal', 'the click on iOS should open the instructions modal')

  // cerrar modal
  await page.evaluate(() => document.querySelector('#btn').shadowRoot.querySelector('.ok').click())
  await page.waitForTimeout(50)
  const modalClosed = await page.evaluate(() => !document.querySelector('#btn').shadowRoot.querySelector('.backdrop'))
  modalClosed ? ok('ios-modal-closes') : fail('ios-modal-closes', 'the modal should close')

  // Escape: solo se marca (defaultPrevented) cuando cierra algo propio.
  await page.evaluate(() => {
    // En `window`, como @dotrino/nav: corre después del listener del componente (en `document`).
    window.seen = []
    window.addEventListener('keydown', (e) => window.seen.push(e.defaultPrevented))
    // Cuenta los listeners de keydown vivos en `document`.
    const live = new Set()
    const add = document.addEventListener.bind(document)
    const remove = document.removeEventListener.bind(document)
    document.addEventListener = (type, fn, o) => { if (type === 'keydown') live.add(fn); add(type, fn, o) }
    document.removeEventListener = (type, fn, o) => { if (type === 'keydown') live.delete(fn); remove(type, fn, o) }
    window.listeners = () => live.size
  })
  const state = () => page.evaluate(() => ({
    open: !!document.querySelector('#btn').shadowRoot.querySelector('.backdrop'),
    marked: window.seen.at(-1),
    listeners: window.listeners()
  }))
  const openModal = () => page.evaluate(() => document.querySelector('#btn').shadowRoot.querySelector('button.trigger').click())
  const send = (init, prevented) => page.evaluate(([init, prevented]) => {
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init })
    if (prevented) e.preventDefault()
    document.body.dispatchEvent(e)
  }, [init, prevented])
  const expect = async (name, want) => {
    const got = await state()
    JSON.stringify(got) === JSON.stringify(want) ? ok(name) : fail(name, JSON.stringify(got))
  }

  await page.keyboard.press('Escape')
  await expect('esc-closed-passes-through', { open: false, marked: false, listeners: 0 })

  await openModal()
  await send({ isComposing: true })
  await expect('esc-ignored-while-composing', { open: true, marked: false, listeners: 1 })
  await send({}, true)
  await expect('esc-ignored-if-default-prevented', { open: true, marked: true, listeners: 1 })
  await page.keyboard.press('Escape')
  await expect('esc-open-closes-and-marks', { open: false, marked: true, listeners: 0 })
  await page.keyboard.press('Escape')
  await expect('esc-after-close-passes-through', { open: false, marked: false, listeners: 0 })

  await openModal()
  await page.evaluate(() => { window.detached = document.querySelector('#btn'); window.detached.remove() })
  const afterRemove = await page.evaluate(() => window.listeners())
  afterRemove === 0 ? ok('esc-listener-removed-on-disconnect') : fail('esc-listener-removed-on-disconnect', String(afterRemove))
  await page.evaluate(() => document.body.append(window.detached))
  await page.keyboard.press('Escape')
  await expect('esc-works-after-reconnect', { open: false, marked: true, listeners: 0 })

  // Host oculto con el modal pendiente: no se ve nada, el Escape pasa.
  await openModal()
  await page.evaluate(() => window.fakeInstalled())
  await page.keyboard.press('Escape')
  await expect('esc-hidden-host-passes-through', { open: true, marked: false, listeners: 1 })

  if (errors.length) fail('no-page-errors-ios', errors.join(' | '))
  else ok('no-page-errors-ios')
  await ctx.close()
}

// --- Inside the Dotrino native app: the page already IS the app, nothing to install ----
{
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 DotrinoApp/0.4.13',
    viewport: { width: 390, height: 844 }
  })
  await ctx.addInitScript(() => { window.DotrinoNative = { platform: () => 'ios' } })
  const page = await ctx.newPage()
  await page.goto(baseUrl)
  await page.waitForFunction(() => window.cc)
  await page.waitForTimeout(300)
  const hidden = await page.evaluate(() => document.getElementById('btn').hidden && window.cc.isAppInstalled())
  hidden ? ok('hidden-inside-native-app') : fail('hidden-inside-native-app', 'the button must not show inside the Dotrino native app')
  await ctx.close()
}

await browser.close()
await new Promise((r) => server.close(r))

console.log('\nSmoke results @dotrino/install:')
for (const [k, v] of Object.entries(results)) console.log(`  ${v.startsWith('✓') ? '✓' : '✗'} ${k}${v.startsWith('✓') ? '' : ' — ' + v.slice(2)}`)
const failed = Object.values(results).filter((v) => !v.startsWith('✓'))
if (failed.length) { console.error(`\n${failed.length} failure(s)`); process.exit(1) }
console.log('\nAll OK')
