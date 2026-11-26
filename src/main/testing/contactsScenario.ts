import { dialog, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { createLogger } from '../logger'

// Test-only scenario (MSP_E2E_CONTACTS=1 with MSP_SCREENSHOT_DIR). Drives the
// real import wizard UI. Native file dialogs are replaced with fixed paths
// for the duration of the run because they cannot be clicked from a test.

const log = createLogger('e2e-contacts')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const CSV = [
  'Email Address;First Name;Surname;Organisation;Country;Opt-in;Signup Date;Plan',
  'ana.silva@example.com;Ana;Silva;Acme Ltd;Portugal;yes;03/02/2025;Gold',
  'bo.lind@example.com;Bo;Lind;Beta AB;Sweden;yes;15/03/2025;Silver',
  'chen.wei@example.com;Chen;Wei;Gamma Co;Singapore;yes;01/04/2025;Gold',
  'not-an-email;Dee;Ray;Delta;UK;yes;02/04/2025;',
  'ANA.SILVA@example.com;Ana;Duplicate;Acme Ltd;Portugal;yes;03/02/2025;Gold',
  'blocked@example.com;Blocked;Person;Echo;USA;yes;05/04/2025;',
  'eva.novak@example.com;Eva;Novak;Foxtrot s.r.o.;Czechia;no;06/04/2025;',
  ';No;Email;Golf;India;yes;07/04/2025;',
  'farah.khan@example.com;Farah;Khan;Hotel Group;India;yes;08/04/2025;Bronze',
  'gus.meyer@example.com;Gus;Meyer;India Inc;Germany;pending;09/04/2025;',
  'hana.sato@example.com;Hana;Satō;Juliet KK;Japan;yes;10/04/2025;Gold',
  'ivan.petrov@example.com;Ivan;Petrov;Kilo LLC;Bulgaria;yes;11/04/2025;'
].join('\r\n')

async function js<T = unknown>(win: BrowserWindow, code: string): Promise<T> {
  return win.webContents.executeJavaScript(code)
}
async function click(win: BrowserWindow, selector: string, text?: string) {
  await js(
    win,
    `(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const el = ${text ? `els.find(e => e.textContent.includes(${JSON.stringify(text)}))` : 'els[0]'};
      if (!el) throw new Error('not found: ${selector} ${text ?? ''}'); el.click(); })()`
  )
  await wait(700)
}
/** Sets a React-controlled input/select value. */
async function setValue(win: BrowserWindow, selector: string, value: string, index = 0) {
  await js(
    win,
    `(() => { const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`
  )
  await wait(300)
}

export async function contactsScenario(
  win: BrowserWindow,
  dir: string,
  capture: (name: string) => Promise<void>,
  nav: (label: string) => Promise<void>
): Promise<void> {
  const report: Record<string, unknown> = {}
  const csvPath = join(dir, 'e2e-contacts.csv')
  writeFileSync(csvPath, '﻿' + CSV, 'utf8')

  // Large XLSX: 30,000 rows
  const xlsxPath = join(dir, 'e2e-large.xlsx')
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: xlsxPath, useSharedStrings: false })
  const ws = wb.addWorksheet('Contacts')
  ws.addRow(['Email', 'First name', 'Last name', 'Company', 'Consent date']).commit()
  for (let i = 0; i < 30000; i++) ws.addRow([`bulk${i}@example.org`, `First${i}`, `Last${i}`, `Company ${i % 300}`, new Date(Date.UTC(2025, i % 12, 1 + (i % 28)))]).commit()
  ws.commit()
  await wb.commit()

  const realOpen = dialog.showOpenDialog
  const realSave = dialog.showSaveDialog
  let nextOpen = csvPath
  const exportPath = join(dir, 'e2e-export.csv')
  ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [nextOpen] })
  ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: exportPath })

  try {
    await js(win, `window.api.suppression.add(['blocked@example.com'], 'unsubscribed', 'E2E pre-existing opt-out')`)
    await nav('Contacts')
    await capture('contacts-empty')

    // ---- Import wizard through the UI ----
    await click(win, '.empty-contacts .btn-primary', 'Import contacts')
    await capture('import-1-choose')
    await click(win, '.modal .btn-primary', 'Choose file')
    await wait(800)
    await capture('import-2-mapping')
    report.mappingShown = await js(win, `[...document.querySelectorAll('.mapping-table select')].map(s => s.value)`)
    // Map "Plan" (last column) to a new custom field
    const planIndex = (report.mappingShown as string[]).length - 1
    await setValue(win, '.mapping-table select', 'custom:plan', planIndex)
    await click(win, '.modal-footer .btn-primary', 'Next')
    await setValue(win, '.import-options select', 'new', 0)
    await setValue(win, '.import-options input:not([type])', 'Spring 2025 signups', 0)
    await click(win, '.permission-box input')
    await capture('import-3-options')
    await click(win, '.modal-footer .btn-primary', 'Import contacts')
    await wait(1500)
    await capture('import-4-summary')
    report.summaryTiles = await js(win, `[...document.querySelectorAll('.import-done .mini-stat')].map(t => t.innerText.replace(/\\n/g, ' '))`)
    report.issueRows = await js(win, `[...document.querySelectorAll('.issues-scroll tbody tr')].map(r => r.innerText.replace(/\\t/g, ' | '))`)
    await click(win, '.modal-footer .btn-primary', 'Done')
    await wait(800)
    await capture('contacts-list')

    report.stats = await js(win, `window.api.contacts.stats()`)
    report.blocked = await js(win, `window.api.contacts.list({ search: 'blocked' }).then(p => p.rows.map(r => ({ email: r.email, status: r.subscriptionStatus, suppressed: r.suppressed })))`)
    report.ana = await js(win, `window.api.contacts.list({ search: 'ana silva' }).then(p => p.rows.map(r => ({ email: r.email, last: r.lastName, consent: r.consentSource, date: r.consentDate, custom: r.customFields })))`)
    report.groups = await js(win, `window.api.groups.list()`)

    // Search through the UI
    await setValue(win, '.search .input', 'india')
    await wait(700)
    report.searchIndia = await js(win, `[...document.querySelectorAll('.contacts-table tbody tr')].map(r => r.children[2]?.textContent)`)
    await capture('contacts-search')
    await setValue(win, '.search .input', '')
    await wait(600)

    // Edit form
    await click(win, '.contacts-table tbody tr')
    await capture('contact-edit')
    await js(win, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    await wait(400)

    // Selection bar
    await click(win, '.contacts-table thead input[type=checkbox]')
    await capture('contacts-selected')
    await click(win, '.selection-bar .icon-btn')

    // Suppression tab
    await click(win, '.tabs button', 'Suppression list')
    await capture('suppression-list')

    // ---- Large XLSX import + responsiveness probe ----
    nextOpen = xlsxPath
    const preview = await js<{ token: string; suggestedMapping: string[] }>(win, `window.api.importer.chooseFile()`)
    report.largeMapping = preview.suggestedMapping
    const t0 = Date.now()
    const result = await js<{ summary: unknown; maxLatency: number; probes: number }>(
      win,
      `(async () => {
        let done = false, maxLatency = 0, probes = 0
        const run = window.api.importer.run(${JSON.stringify(preview.token)}, {
          mapping: ${JSON.stringify(preview.suggestedMapping)}, duplicateMode: 'skip', defaultStatus: 'subscribed',
          consentSource: 'E2E large import', consentDate: '', dateFormat: 'dmy', groupId: null, newGroupName: 'Bulk list',
          permissionConfirmed: true }).then(s => { done = true; return s })
        while (!done) {
          const t = performance.now(); await window.api.contacts.stats(); maxLatency = Math.max(maxLatency, performance.now() - t); probes++
          await new Promise(r => setTimeout(r, 50))
        }
        return { summary: await run, maxLatency: Math.round(maxLatency), probes }
      })()`
    )
    report.largeImport = { ...result, wallMs: Date.now() - t0 }

    // Export everything
    report.export = await js(win, `window.api.contacts.export({})`)
    const exported = readFileSync(exportPath, 'utf8').split(/\r\n/).filter(Boolean)
    report.exportLines = exported.length
    report.exportHeader = exported[0]

    await nav('Contact Groups')
    await capture('groups')
    await nav('Contacts')
    await capture('contacts-large')
  } catch (err) {
    log.error('Contacts scenario failed', err)
    report.error = String(err)
  } finally {
    ;(dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = realOpen
    ;(dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = realSave
    writeFileSync(join(dir, 'contacts-e2e-report.json'), JSON.stringify(report, null, 2))
  }
}
