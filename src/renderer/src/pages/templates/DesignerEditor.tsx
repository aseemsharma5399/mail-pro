import { useCallback, useEffect, useRef, useState } from 'react'
import grapesjs, { type Editor } from 'grapesjs'
import grapesJSMJML from 'grapesjs-mjml'
import 'grapesjs/dist/css/grapes.min.css'
import 'font-awesome/css/font-awesome.min.css'
import { ArrowLeft, Code2, Eye, Monitor, Redo2, Save, Smartphone, Tablet, Undo2 } from 'lucide-react'
import { CONTACT_FIELDS, SYSTEM_FIELDS, checkTemplate, type Template } from '@shared/templates'
import { EmailPreview } from '../../components/EmailPreview'
import { Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { setUnsavedGuard } from '../../lib/navGuard'

const PLACEHOLDER_IMG =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="100%" height="100%" fill="#e5e7eb"/><text x="50%" y="50%" fill="#9ca3af" font-family="Arial" font-size="22" text-anchor="middle" dominant-baseline="middle">Double-click to choose an image</text></svg>'
  )

/** Extra blocks so every element the spec lists is one drag away. */
function addBlocks(editor: Editor) {
  const bm = editor.Blocks
  const cat = { content: 'Content', layout: 'Layout', email: 'Email essentials' }
  const icon = (path: string) => `<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6">${path}</svg>`
  bm.add('msp-heading', {
    label: 'Heading',
    category: cat.content,
    media: icon('<path d="M6 4v16M18 4v16M6 12h12"/>'),
    content: '<mj-text font-size="28px" font-weight="700" line-height="1.25" color="#111827">Your headline</mj-text>'
  })
  bm.add('msp-paragraph', {
    label: 'Paragraph',
    category: cat.content,
    media: icon('<path d="M4 6h16M4 10h16M4 14h16M4 18h10"/>'),
    content: '<mj-text>Hi {{first_name|there}}, write a paragraph here.</mj-text>'
  })
  bm.add('msp-logo', {
    label: 'Logo',
    category: cat.content,
    media: icon('<circle cx="12" cy="12" r="8"/><path d="M8 12h8"/>'),
    content: `<mj-image src="${PLACEHOLDER_IMG}" width="140px" align="center" alt="Company logo" />`
  })
  bm.add('msp-colour-section', {
    label: 'Colour section',
    category: cat.layout,
    media: icon('<rect x="3" y="5" width="18" height="14" rx="2" fill="currentColor" opacity=".25"/><rect x="3" y="5" width="18" height="14" rx="2"/>'),
    content:
      '<mj-section background-color="#eef2ff" padding="32px 24px"><mj-column><mj-text font-size="22px" font-weight="700" color="#111827">Section title</mj-text><mj-text>Section text.</mj-text></mj-column></mj-section>'
  })
  bm.add('msp-footer', {
    label: 'Footer',
    category: cat.email,
    media: icon('<rect x="3" y="15" width="18" height="5" rx="1"/><path d="M3 4h18M3 8h12"/>'),
    content:
      '<mj-section padding="24px 0 32px"><mj-column><mj-text align="center" font-size="12px" color="#9ca3af" line-height="1.5">{{sender_name|Your Company}} · Your street address, City<br/><a href="{{unsubscribe_url}}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a> · © {{current_year}}</mj-text></mj-column></mj-section>'
  })
  bm.add('msp-unsubscribe', {
    label: 'Unsubscribe link',
    category: cat.email,
    media: icon('<path d="M4 6h16v12H4z"/><path d="m4 6 8 7 8-7"/><path d="M15 17l5 5M20 17l-5 5"/>'),
    content:
      '<mj-text align="center" font-size="12px" color="#6b7280">Don’t want these emails? <a href="{{unsubscribe_url}}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a></mj-text>'
  })
}

/** Personalisation dropdown in the text toolbar. */
function addMergeTagAction(editor: Editor, customKeys: { key: string; label: string }[]) {
  const options = [...CONTACT_FIELDS, ...customKeys.map((c) => ({ key: c.key, label: c.label })), ...SYSTEM_FIELDS.filter((f) => f.key !== 'unsubscribe_url')]
    .map((f) => `<option value="${f.key}">${f.label}</option>`)
    .join('')
  editor.RichTextEditor.add('msp-merge-tag', {
    icon: `<select class="gjs-field msp-merge-select" title="Insert personalisation"><option value="">Personalise…</option>${options}</select>`,
    event: 'change',
    result: (rte: { insertHTML: (s: string) => void }, action: { btn: HTMLElement }) => {
      const sel = action.btn.querySelector('select') as HTMLSelectElement
      if (sel.value) rte.insertHTML(sel.value === 'first_name' ? '{{first_name|there}}' : `{{${sel.value}}}`)
      sel.value = ''
    },
    update: (_rte: unknown, action: { btn: HTMLElement }) => {
      const sel = action.btn.querySelector('select') as HTMLSelectElement | null
      if (sel) sel.value = ''
    }
  } as never)
}

export interface DesignerDraft {
  name: string
  subject: string
  preheader: string
  mjml: string
  projectJson: string | null
}

export function DesignerEditor({
  template,
  draft,
  onBack,
  onSaved
}: {
  template: Template | null
  /** Used for new templates (from a starter or an imported MJML file). */
  draft: DesignerDraft
  onBack: () => void
  onSaved: (t: Template) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<Editor | null>(null)
  const [name, setName] = useState(template?.name ?? draft.name)
  const [subject, setSubject] = useState(template?.subject ?? draft.subject)
  const [preheader, setPreheader] = useState(template?.preheader ?? draft.preheader)
  const [dirty, setDirty] = useState(!template)
  const [saving, setSaving] = useState(false)
  const [device, setDevice] = useState<'Desktop' | 'Tablet' | 'Mobile portrait'>('Desktop')
  const [preview, setPreview] = useState<string | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [savedId, setSavedId] = useState<number | null>(template?.id ?? null)
  const toast = useToast()
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  useEffect(() => setUnsavedGuard(() => dirtyRef.current), [])

  useEffect(() => {
    let disposed = false
    let editor: Editor | null = null
    ;(async () => {
      const [assets, defs] = await Promise.all([window.api.assets.list(), window.api.fields.list()])
      if (disposed || !containerRef.current) return
      editor = grapesjs.init({
        container: containerRef.current,
        height: '100%',
        width: 'auto',
        fromElement: false,
        storageManager: false,
        telemetry: false, // GrapesJS otherwise reports usage to app.grapesjs.com
        // mj-head (fonts/defaults) is not visible content; don't draw it on the canvas.
        canvasCss: '[data-gjs-type="mj-head"]{display:none !important}',
        cssIcons: '', // never load icon fonts from a CDN; bundled locally instead
        plugins: [grapesJSMJML],
        pluginsOpts: {
          [grapesJSMJML as unknown as string]: { imagePlaceholderSrc: PLACEHOLDER_IMG, fonts: {} }
        },
        assetManager: {
          assets: assets.map((a) => ({ src: a.url, name: a.originalName })),
          upload: false,
          uploadText: 'Drop images here or click to choose (PNG, JPEG, GIF or WebP, up to 5 MB)',
          uploadFile: async (ev: DragEvent | Event) => {
            const dt = (ev as DragEvent).dataTransfer
            const files = dt ? dt.files : ((ev.target as HTMLInputElement).files ?? new FileList())
            for (const f of Array.from(files)) {
              try {
                const a = await window.api.assets.save(f.name, new Uint8Array(await f.arrayBuffer()))
                editor?.AssetManager.add({ src: a.url, name: a.originalName })
              } catch (err) {
                toast('danger', `Could not add ${f.name}`, errorMessage(err))
              }
            }
          }
        }
      } as Parameters<typeof grapesjs.init>[0])
      editorRef.current = editor
      // Handle for automated UI tests (renderer-only object, no privileges).
      ;(window as unknown as { __mspDesigner?: Editor }).__mspDesigner = editor
      // One set of controls: the app toolbar provides devices, undo/redo, code and preview.
      editor.Panels.removePanel('devices-c')
      for (const id of ['preview', 'export-template', 'mjml-import', 'undo', 'redo']) editor.Panels.removeButton('options', id)
      addBlocks(editor)
      addMergeTagAction(editor, defs)

      const project = template?.projectJson ?? draft.projectJson
      if (project) editor.loadProjectData(JSON.parse(project))
      else editor.setComponents(template?.mjml ?? draft.mjml)

      // Count only real edits as unsaved changes.
      editor.on('load', () => editor && editor.UndoManager.clear())
      editor.on('update', () => {
        if ((editor?.getDirtyCount() ?? 0) > 0) setDirty(true)
      })
      editor.Keymaps.add('msp:save', '⌘+s, ctrl+s', () => document.getElementById('msp-save-btn')?.click(), { prevent: true } as never)
    })().catch((err) => toast('danger', 'The designer failed to start', errorMessage(err)))
    return () => {
      disposed = true
      try {
        // Leave text-edit mode first; destroying mid-edit makes GrapesJS throw.
        editor?.getEditing()?.trigger('disable')
        editor?.select(null as never)
      } catch {
        // ignore
      }
      editor?.destroy()
      editorRef.current = null
    }
    // The editor is created once per mounted template.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const compile = useCallback((): { mjml: string; html: string; projectJson: string } => {
    const editor = editorRef.current
    if (!editor) throw new Error('The editor is not ready yet')
    const mjml = editor.getHtml()
    const res = editor.runCommand('mjml-code-to-html') as { html: string; errors?: { formattedMessage?: string; message?: string }[] }
    if (!res?.html) throw new Error('The design could not be converted to email HTML.')
    return { mjml, html: res.html, projectJson: JSON.stringify(editor.getProjectData()) }
  }, [])

  async function save() {
    if (!name.trim()) {
      toast('danger', 'Give the template a name before saving')
      return
    }
    setSaving(true)
    try {
      const { mjml, html, projectJson } = compile()
      const input = { name, editorType: 'designer' as const, subject, preheader, html, mjml, projectJson }
      const t = savedId ? await window.api.templates.update(savedId, input) : await window.api.templates.create(input)
      setSavedId(t.id)
      editorRef.current?.clearDirtyCount()
      setDirty(false)
      const errors = checkTemplate(t.html, subject).filter((i) => i.level === 'error')
      if (errors.length) toast('info', 'Saved, but needs attention', errors[0].message)
      else toast('success', 'Template saved', t.name)
      onSaved(t)
    } catch (err) {
      toast('danger', 'Could not save the template', errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  function openPreview() {
    try {
      setPreview(compile().html)
    } catch (err) {
      toast('danger', 'Preview failed', errorMessage(err))
    }
  }

  function switchDevice(d: typeof device) {
    editorRef.current?.setDevice(d)
    setDevice(d)
  }

  function applyCode() {
    if (code === null) return
    try {
      editorRef.current?.setComponents(code)
      setDirty(true)
      setCode(null)
    } catch (err) {
      toast('danger', 'That MJML could not be loaded', errorMessage(err))
    }
  }

  return (
    <div className="designer">
      <div className="designer-bar">
        <button className="icon-btn" onClick={onBack} title="Back to templates" aria-label="Back to templates">
          <ArrowLeft size={16} />
        </button>
        <input className="input name-input" value={name} onChange={(e) => { setName(e.target.value); setDirty(true) }} placeholder="Template name" aria-label="Template name" />
        <input className="input" value={subject} onChange={(e) => { setSubject(e.target.value); setDirty(true) }} placeholder="Default subject line" aria-label="Subject" />
        <input className="input" value={preheader} onChange={(e) => { setPreheader(e.target.value); setDirty(true) }} placeholder="Preview text (preheader)" aria-label="Preheader" />
        <div className="segmented small">
          <button className={device === 'Desktop' ? 'active' : ''} onClick={() => switchDevice('Desktop')} title="Desktop">
            <Monitor size={15} />
          </button>
          <button className={device === 'Tablet' ? 'active' : ''} onClick={() => switchDevice('Tablet')} title="Tablet">
            <Tablet size={15} />
          </button>
          <button className={device === 'Mobile portrait' ? 'active' : ''} onClick={() => switchDevice('Mobile portrait')} title="Mobile">
            <Smartphone size={15} />
          </button>
        </div>
        <button className="icon-btn" onClick={() => editorRef.current?.UndoManager.undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
          <Undo2 size={15} />
        </button>
        <button className="icon-btn" onClick={() => editorRef.current?.UndoManager.redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
          <Redo2 size={15} />
        </button>
        <button className="btn btn-sm" onClick={() => setCode(editorRef.current?.getHtml() ?? '')} title="View or edit the MJML source">
          <Code2 size={14} /> Code
        </button>
        <button className="btn btn-sm" onClick={openPreview}>
          <Eye size={14} /> Preview
        </button>
        <button id="msp-save-btn" className="btn btn-primary btn-sm" onClick={save} disabled={saving}>
          <Save size={14} /> {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
        </button>
      </div>
      <div className="designer-canvas" ref={containerRef} />

      {preview !== null && (
        <EmailPreview html={preview} subject={subject} preheader={preheader} title={`Preview — ${name || 'Untitled'}`} onClose={() => setPreview(null)} />
      )}
      {code !== null && (
        <Modal
          title="MJML source"
          subtitle="Edit the design as MJML. Applying replaces the current design (you can undo)."
          onClose={() => setCode(null)}
          width={900}
          footer={
            <>
              <button className="btn" onClick={() => setCode(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={applyCode}>
                Apply MJML
              </button>
            </>
          }
        >
          <textarea className="input code-area" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
        </Modal>
      )}
    </div>
  )
}
