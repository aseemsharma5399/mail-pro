import { useCallback, useEffect, useMemo, useState } from 'react'
import { Code2, Copy, Download, Eye, FileText, LayoutTemplate, Pencil, Plus, Search, Star, Trash2, Type, Upload } from 'lucide-react'
import type { TemplateSummary } from '@shared/templates'
import { EmailPreview } from '../../components/EmailPreview'
import { ConfirmDialog, Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatBytes, relativeTime } from '../../lib/format'
import { STARTERS } from '../../lib/starters'
import { htmlTarget, starterTarget } from './TemplateDesignerPage'
import type { EditorTarget } from './target'

type Dialog =
  | { kind: 'new' }
  | { kind: 'rename'; t: TemplateSummary }
  | { kind: 'delete'; t: TemplateSummary }
  | { kind: 'preview'; html: string; subject: string; preheader: string; name: string }
  | null

export function TemplatesLibrary({ onOpen }: { onOpen: (t: EditorTarget) => void }) {
  const [list, setList] = useState<TemplateSummary[] | null>(null)
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [defaultId, setDefaultId] = useState(0)
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  const load = useCallback(() => {
    window.api.templates.list().then(setList, (e) => toast('danger', 'Could not load templates', errorMessage(e)))
    window.api.settings.getAll().then((s) => setDefaultId(s.defaultTemplateId))
  }, [toast])

  useEffect(() => {
    load()
    return window.api.templates.onChanged(() => load())
  }, [load])

  const shown = useMemo(
    () => (list ?? []).filter((t) => !search.trim() || t.name.toLowerCase().includes(search.trim().toLowerCase())),
    [list, search]
  )

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true)
    try {
      await fn()
      if (ok) toast('success', ok)
      load()
    } catch (err) {
      toast('danger', 'Something went wrong', errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function preview(t: TemplateSummary) {
    try {
      const full = await window.api.templates.get(t.id)
      setDialog({ kind: 'preview', html: full.html, subject: full.subject ?? '', preheader: full.preheader ?? '', name: full.name })
    } catch (err) {
      toast('danger', 'Could not open the preview', errorMessage(err))
    }
  }

  async function importFile() {
    try {
      const f = await window.api.templates.pickImport()
      if (!f) return
      if (f.kind === 'mjml') {
        if (!/<mjml[\s>]/i.test(f.content)) throw new Error('This .mjml file does not contain an <mjml> document.')
        onOpen({ kind: 'new-designer', draft: { name: f.fileName, subject: '', preheader: '', mjml: f.content, projectJson: null } })
      } else {
        onOpen({ kind: 'new-html', draft: { name: f.fileName, subject: '', preheader: '', html: f.content } })
      }
    } catch (err) {
      toast('danger', 'Import failed', errorMessage(err))
    }
  }

  if (!list) return <div className="loading">Loading templates…</div>

  return (
    <div className="page">
      <div className="toolbar">
        <div className="search">
          <Search size={15} />
          <input className="input" placeholder="Search templates…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <span className="spacer" />
        <button className="btn" onClick={importFile}>
          <Upload size={15} /> Import HTML / MJML
        </button>
        <button className="btn btn-primary" onClick={() => setDialog({ kind: 'new' })}>
          <Plus size={15} /> New template
        </button>
      </div>

      {list.length === 0 ? (
        <div className="card empty-contacts">
          <LayoutTemplate size={34} />
          <h2>No templates yet</h2>
          <p className="muted">Design an email with drag and drop, start from a ready-made layout, or import HTML you already have.</p>
          <div className="btn-row">
            <button className="btn btn-primary" onClick={() => setDialog({ kind: 'new' })}>
              <Plus size={15} /> New template
            </button>
            <button className="btn" onClick={importFile}>
              <Upload size={15} /> Import
            </button>
          </div>
        </div>
      ) : (
        <div className="template-grid">
          {shown.map((t) => (
            <div key={t.id} className="card template-card">
              <button className="thumb" onClick={() => onOpen({ kind: 'existing', id: t.id })} title="Open in the editor">
                {t.thumbnail ? <img src={t.thumbnail} alt="" /> : <div className="thumb-empty"><FileText size={28} /></div>}
                {defaultId === t.id && (
                  <span className="default-flag">
                    <Star size={11} /> Default
                  </span>
                )}
              </button>
              <div className="template-meta">
                <div className="template-name" title={t.name}>
                  {t.name}
                </div>
                <div className="muted small">
                  {t.editorType === 'designer' ? <LayoutTemplate size={12} /> : <Code2 size={12} />} {t.editorType === 'designer' ? 'Designer' : 'HTML'} ·{' '}
                  {formatBytes(t.sizeBytes)} · {relativeTime(t.updatedAt)}
                </div>
              </div>
              <div className="template-actions">
                <button className="btn btn-sm" onClick={() => onOpen({ kind: 'existing', id: t.id })}>
                  <Pencil size={13} /> Edit
                </button>
                <button className="icon-btn" title="Preview" aria-label={`Preview ${t.name}`} onClick={() => preview(t)}>
                  <Eye size={14} />
                </button>
                <button className="icon-btn" title="Duplicate" aria-label={`Duplicate ${t.name}`} disabled={busy} onClick={() => act(() => window.api.templates.duplicate(t.id), 'Template duplicated')}>
                  <Copy size={14} />
                </button>
                <button className="icon-btn" title="Rename" aria-label={`Rename ${t.name}`} onClick={() => setDialog({ kind: 'rename', t })}>
                  <Type size={14} />
                </button>
                <button
                  className="icon-btn"
                  title="Export HTML"
                  aria-label={`Export ${t.name}`}
                  onClick={() =>
                    act(async () => {
                      const r = await window.api.templates.export(t.id)
                      if (r) toast('success', 'Exported', r.path)
                    })
                  }
                >
                  <Download size={14} />
                </button>
                <button
                  className={`icon-btn${defaultId === t.id ? ' on' : ''}`}
                  title={defaultId === t.id ? 'Default template (click to unset)' : 'Use as the default template for new campaigns'}
                  aria-label="Set default"
                  onClick={() => act(() => window.api.settings.set('defaultTemplateId', defaultId === t.id ? 0 : t.id))}
                >
                  <Star size={14} />
                </button>
                <button className="icon-btn danger" title="Delete" aria-label={`Delete ${t.name}`} onClick={() => setDialog({ kind: 'delete', t })}>
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
          {shown.length === 0 && <p className="muted">No templates match “{search}”.</p>}
        </div>
      )}

      {dialog?.kind === 'new' && (
        <Modal title="New template" subtitle="Choose a starting point" width={820} onClose={() => setDialog(null)}>
          <div className="starter-grid">
            {STARTERS.map((s) => (
              <button key={s.id} className="starter" onClick={() => onOpen(starterTarget(s.id))}>
                <LayoutTemplate size={22} />
                <strong>{s.name}</strong>
                <span className="muted small">{s.description}</span>
              </button>
            ))}
            <button className="starter" onClick={() => onOpen(htmlTarget())}>
              <Code2 size={22} />
              <strong>HTML code</strong>
              <span className="muted small">Write or paste your own email HTML.</span>
            </button>
          </div>
        </Modal>
      )}
      {dialog?.kind === 'rename' && (
        <RenameDialog
          t={dialog.t}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null)
            load()
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete “${dialog.t.name}”?`}
          danger
          busy={busy}
          confirmLabel="Delete template"
          message={
            <p>
              The template is permanently removed.
              {dialog.t.usedByCampaigns > 0 && ` ${dialog.t.usedByCampaigns} campaign(s) used it; they keep the content they already have.`}
            </p>
          }
          onCancel={() => setDialog(null)}
          onConfirm={() =>
            act(async () => {
              await window.api.templates.delete(dialog.t.id)
              if (defaultId === dialog.t.id) await window.api.settings.set('defaultTemplateId', 0)
              setDialog(null)
            }, 'Template deleted')
          }
        />
      )}
      {dialog?.kind === 'preview' && (
        <EmailPreview html={dialog.html} subject={dialog.subject} preheader={dialog.preheader} title={`Preview — ${dialog.name}`} onClose={() => setDialog(null)} />
      )}
    </div>
  )
}

function RenameDialog({ t, onClose, onDone }: { t: TemplateSummary; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(t.name)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    try {
      await window.api.templates.rename(t.id, name)
      onDone()
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  return (
    <Modal
      title="Rename template"
      width={460}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </>
      }
    >
      <label className={`field${error ? ' has-error' : ''}`}>
        <span>Name</span>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
        {error && <em className="field-error">{error}</em>}
      </label>
    </Modal>
  )
}
