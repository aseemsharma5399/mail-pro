import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from '../logger'

// Test-only scenario (MSP_E2E_TEMPLATES=1 with MSP_SCREENSHOT_DIR): drives the
// real Template Designer and Library, records console errors, verifies output.

const log = createLogger('e2e-templates')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const js = <T = unknown>(win: BrowserWindow, code: string): Promise<T> => win.webContents.executeJavaScript(code)

async function click(win: BrowserWindow, selector: string, text?: string) {
  await js(
    win,
    `(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = ${text ? `els.find(e => e.textContent.includes(${JSON.stringify(text)}))` : 'els[0]'};
      if (!el) throw new Error('not found: ${selector} ${text ?? ''}'); el.click(); })()`
  )
  await wait(700)
}

function makeLogoPng(): Uint8Array {
  const w = 240
  const h = 64
  const buf = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const inside = x > 8 && x < w - 8 && y > 8 && y < h - 8
      // BGRA
      buf[i] = inside ? 240 : 255
      buf[i + 1] = inside ? 78 : 255
      buf[i + 2] = inside ? 91 : 255
      buf[i + 3] = 255
    }
  return nativeImage.createFromBitmap(buf, { width: w, height: h }).toPNG()
}

export async function templatesScenario(
  win: BrowserWindow,
  dir: string,
  capture: (name: string) => Promise<void>,
  nav: (label: string) => Promise<void>
): Promise<void> {
  const report: Record<string, unknown> = {}
  const consoleErrors: string[] = []
  const onConsole = (_e: unknown, level: number, message: string) => {
    if (level >= 3) consoleErrors.push(message)
  }
  win.webContents.on('console-message', onConsole as never)
  const exportPath = join(dir, 'e2e-template-export.html')
  const realSave = dialog.showSaveDialog
  ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: exportPath })

  try {
    await nav('Templates Library')
    await capture('tpl-library-empty')
    await click(win, '.page .btn-primary', 'New template')
    await capture('tpl-new-starters')
    await click(win, '.modal .starter', 'Newsletter')
    await wait(3500) // lazy-load GrapesJS + MJML
    report.editorReady = await js(win, `!!window.__mspDesigner`)
    report.blocks = await js(win, `window.__mspDesigner.Blocks.getAll().map(b => b.getId())`)
    report.panels = await js(win, `window.__mspDesigner.Panels.getPanels().map(p => p.id + ':' + p.get('buttons').map(b => b.id).join(','))`)
    report.mergeTagAction = await js(win, `!!window.__mspDesigner.RichTextEditor.get('msp-merge-tag')`)
    report.headHiddenInCanvas = await js(win, `(() => { const d = window.__mspDesigner.Canvas.getDocument(); const h = d.querySelector('[data-gjs-type="mj-head"]'); return h ? d.defaultView.getComputedStyle(h).display : 'not rendered' })()`)
    await capture('tpl-designer-newsletter')

    // Upload a logo through the same API the asset manager uses, then put it in the design.
    const logo = makeLogoPng()
    const asset = await js<{ url: string }>(win, `window.api.assets.save('logo.png', new Uint8Array(${JSON.stringify(Array.from(logo))}))`)
    report.assetUrl = asset.url
    await js(
      win,
      `(() => { const ed = window.__mspDesigner;
        const first = ed.getWrapper().findType('mj-section')[0];
        first.components().reset();
        first.append('<mj-column><mj-image src="${asset.url}" width="160px" alt="Acme logo" /></mj-column>');
        ed.AssetManager.add({ src: '${asset.url}', name: 'logo.png' }); })()`
    )
    await wait(800)
    await js(win, `(() => { const ed = window.__mspDesigner; const t = ed.getWrapper().findType('mj-text')[1]; ed.select(t); t.trigger('active') })()`)
    await wait(800)
    report.rteToolbarHasMergeSelect = await js(win, `!!document.querySelector('.gjs-rte-toolbar .msp-merge-select')`)
    await capture('tpl-designer-rte')
    await js(win, `(() => { const ed = window.__mspDesigner; ed.getEditing()?.trigger('disable'); ed.select(null) })(); undefined`)
    await js(win, `window.__mspDesigner.runCommand('open-blocks'); undefined`)
    await wait(600)
    await capture('tpl-designer-blocks')

    // Name it and save through the toolbar
    await js(
      win,
      `(() => { const el = document.querySelector('.designer-bar .name-input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, 'Spring newsletter');
        el.dispatchEvent(new Event('input', { bubbles: true })); })()`
    )
    await click(win, '#msp-save-btn')
    await wait(1200)
    report.saveLabel = await js(win, `document.querySelector('#msp-save-btn').textContent`)

    // Mobile device in the editor
    await click(win, '.designer-bar .segmented button[title="Mobile"]')
    await wait(800)
    await capture('tpl-designer-mobile')
    await click(win, '.designer-bar .segmented button[title="Desktop"]')

    // Preview with personalisation
    await click(win, '.designer-bar .btn', 'Preview')
    await wait(1200)
    await capture('tpl-preview-desktop')
    await click(win, '.modal .segmented button', 'Mobile')
    await wait(800)
    await capture('tpl-preview-mobile')
    report.previewChecks = await js(win, `[...document.querySelectorAll('.preview-checks li, .preview-checks .ok')].map(e => e.textContent)`)
    report.inboxLine = await js(win, `document.querySelector('.inbox-line')?.textContent`)
    await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await wait(400)

    // Code view (MJML)
    await click(win, '.designer-bar .btn', 'Code')
    await capture('tpl-code-mjml')
    await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await wait(400)

    // What was stored?
    const list = await js<{ id: number; name: string; thumbnail: string | null }[]>(win, `window.api.templates.list()`)
    const saved = await js<{ html: string; mjml: string; projectJson: string; subject: string }>(win, `window.api.templates.get(${list[0].id})`)
    report.stored = {
      name: list[0].name,
      subject: saved.subject,
      htmlBytes: saved.html.length,
      hasAsset: saved.html.includes(asset.url),
      firstNameTagIntact: saved.html.includes('{{first_name|there}}'),
      unsubscribeHref: /href="\{\{unsubscribe_url\}\}"/.test(saved.html),
      responsiveCss: /@media only screen and \(min-width:480px\)/.test(saved.html),
      outlookConditional: saved.html.includes('<!--[if mso'),
      mjmlStored: saved.mjml.startsWith('<mjml'),
      projectJson: saved.projectJson.length > 100
    }

    // Leave the editor (saved, so no prompt) and check the library thumbnail
    await click(win, '.designer-bar .icon-btn[title="Back to templates"]')
    await wait(2500)
    report.thumbnail = await js(win, `window.api.templates.list().then(l => (l[0].thumbnail || '').slice(0, 30))`)
    await capture('tpl-library')

    // HTML template: unsafe code is removed on save
    const htmlT = await js<{ id: number; html: string }>(
      win,
      `window.api.templates.create({ name: 'Imported HTML', editorType: 'html', subject: 'Hi', preheader: '', mjml: null, projectJson: null,
        html: '<html><body><!--[if mso]><table><tr><td><![endif]--><p onclick="x()">Hello {{first_name}}</p><script>alert(1)</script><a href="javascript:alert(2)">x</a><a href="{{unsubscribe_url}}">Unsubscribe</a><!--[if mso]></td></tr></table><![endif]--></body></html>' })`
    )
    report.htmlSanitised = {
      scriptRemoved: !htmlT.html.includes('<script'),
      handlerRemoved: !htmlT.html.includes('onclick'),
      jsUrlRemoved: !htmlT.html.includes('javascript:'),
      msoCommentKept: htmlT.html.includes('<!--[if mso]>')
    }
    await nav('Templates Library')
    await wait(1500)
    await click(win, '.template-card .btn', 'Edit')
    await wait(1500)
    await capture('tpl-html-editor')
    await click(win, '.designer-bar .icon-btn[title="Back to templates"]')

    // Duplicate, rename, export with embedded images, default, delete
    const dup = await js<{ id: number; name: string }>(win, `window.api.templates.duplicate(${list[0].id})`)
    report.duplicateName = dup.name
    report.renamed = (await js<{ name: string }>(win, `window.api.templates.rename(${dup.id}, 'Renamed copy')`)).name
    await js(win, `window.api.templates.export(${list[0].id})`)
    const exported = readFileSync(exportPath, 'utf8')
    report.export = { embeddedImage: exported.includes('data:image/png;base64,'), noLocalUrls: !exported.includes('msp-asset://') }
    await js(win, `window.api.settings.set('defaultTemplateId', ${list[0].id})`)
    await js(win, `window.api.templates.delete(${dup.id})`)
    report.finalCount = (await js<unknown[]>(win, `window.api.templates.list()`)).length
    await nav('Settings')
    await nav('Templates Library')
    await wait(1200)
    await capture('tpl-library-final')
  } catch (err) {
    log.error('Templates scenario failed', err)
    report.error = String(err)
  } finally {
    ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = realSave
    win.webContents.off('console-message', onConsole as never)
    report.consoleErrors = consoleErrors
    writeFileSync(join(dir, 'templates-e2e-report.json'), JSON.stringify(report, null, 2))
  }
}
