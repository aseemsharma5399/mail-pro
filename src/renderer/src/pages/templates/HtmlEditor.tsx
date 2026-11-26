import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Eye, Monitor, Save, Smartphone } from 'lucide-react'
import { renderEmail, sampleMergeValues, type Template } from '@shared/templates'
import { EmailFrame, EmailPreview } from '../../components/EmailPreview'
import { errorMessage, useToast } from '../../components/Toast'
import { useDebounced } from '../../hooks/useDebounced'
import { setUnsavedGuard } from '../../lib/navGuard'

export interface HtmlDraft {
  name: string
  subject: string
  preheader: string
  html: string
}

/** Code editor for raw-HTML templates, with a live sandboxed preview. */
export function HtmlEditor({
  template,
  draft,
  onBack,
  onSaved
}: {
  template: Template | null
  draft: HtmlDraft
  onBack: () => void
  onSaved: (t: Template) => void
}) {
  const [name, setName] = useState(template?.name ?? draft.name)
  const [subject, setSubject] = useState(template?.subject ?? draft.subject)
  const [preheader, setPreheader] = useState(template?.preheader ?? draft.preheader)
  const [html, setHtml] = useState(template?.html ?? draft.html)
  const [dirty, setDirty] = useState(!template)
  const [saving, setSaving] = useState(false)
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [preview, setPreview] = useState(false)
  const [savedId, setSavedId] = useState<number | null>(template?.id ?? null)
  const toast = useToast()
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  useEffect(() => setUnsavedGuard(() => dirtyRef.current), [])

  const live = useDebounced(html, 300)
  const rendered = useMemo(() => renderEmail(live, preheader, { ...sampleMergeValues(), unsubscribe_url: '#unsubscribe-preview' }), [live, preheader])

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v)
    setDirty(true)
  }

  async function save() {
    if (!name.trim()) {
      toast('danger', 'Give the template a name before saving')
      return
    }
    setSaving(true)
    try {
      const input = { name, editorType: 'html' as const, subject, preheader, html, mjml: null, projectJson: null }
      const t = savedId ? await window.api.templates.update(savedId, input) : await window.api.templates.create(input)
      setSavedId(t.id)
      if (t.html !== html) {
        setHtml(t.html)
        toast('info', 'Saved. Unsafe code was removed', 'Scripts, event handlers and embedded frames are not allowed in email.')
      } else toast('success', 'Template saved', t.name)
      setDirty(false)
      onSaved(t)
    } catch (err) {
      toast('danger', 'Could not save the template', errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Tab') {
      e.preventDefault()
      const el = e.currentTarget
      const { selectionStart: s, selectionEnd: en } = el
      const next = html.slice(0, s) + '  ' + html.slice(en)
      change(setHtml)(next)
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2))
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      save()
    }
  }

  return (
    <div className="designer">
      <div className="designer-bar">
        <button className="icon-btn" onClick={onBack} title="Back to templates" aria-label="Back to templates">
          <ArrowLeft size={16} />
        </button>
        <input className="input name-input" value={name} onChange={(e) => change(setName)(e.target.value)} placeholder="Template name" aria-label="Template name" />
        <input className="input" value={subject} onChange={(e) => change(setSubject)(e.target.value)} placeholder="Default subject line" aria-label="Subject" />
        <input className="input" value={preheader} onChange={(e) => change(setPreheader)(e.target.value)} placeholder="Preview text (preheader)" aria-label="Preheader" />
        <div className="segmented small">
          <button className={device === 'desktop' ? 'active' : ''} onClick={() => setDevice('desktop')} title="Desktop">
            <Monitor size={15} />
          </button>
          <button className={device === 'mobile' ? 'active' : ''} onClick={() => setDevice('mobile')} title="Mobile">
            <Smartphone size={15} />
          </button>
        </div>
        <button className="btn btn-sm" onClick={() => setPreview(true)}>
          <Eye size={14} /> Preview
        </button>
        <button className="btn btn-primary btn-sm" onClick={save} disabled={saving}>
          <Save size={14} /> {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
        </button>
      </div>
      <div className="html-editor">
        <textarea
          className="input code-area"
          spellCheck={false}
          value={html}
          onChange={(e) => change(setHtml)(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="HTML source"
        />
        <div className={`preview-stage ${device}`}>
          <EmailFrame html={rendered} width={device === 'mobile' ? 375 : '100%'} />
        </div>
      </div>
      {preview && <EmailPreview html={html} subject={subject} preheader={preheader} title={`Preview — ${name || 'Untitled'}`} onClose={() => setPreview(false)} />}
    </div>
  )
}
