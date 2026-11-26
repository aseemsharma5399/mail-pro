import { lazy, Suspense, useEffect, useState } from 'react'
import { Code2, FileText, LayoutTemplate } from 'lucide-react'
import type { Template, TemplateSummary } from '@shared/templates'
import { errorMessage, useToast } from '../../components/Toast'
import { relativeTime } from '../../lib/format'
import { STARTERS, STARTER_HTML } from '../../lib/starters'
import { HtmlEditor } from './HtmlEditor'
import type { EditorTarget } from './target'

// GrapesJS is large; load it only when the designer is opened.
const DesignerEditor = lazy(() => import('./DesignerEditor').then((m) => ({ default: m.DesignerEditor })))

export function starterTarget(starterId: string): EditorTarget {
  const s = STARTERS.find((x) => x.id === starterId) ?? STARTERS[0]
  return {
    kind: 'new-designer',
    draft: { name: s.id === 'blank' ? 'Untitled template' : s.name, subject: s.subject, preheader: s.preheader, mjml: s.mjml, projectJson: null }
  }
}

export const htmlTarget = (): EditorTarget => ({
  kind: 'new-html',
  draft: { name: 'Untitled HTML template', subject: '', preheader: '', html: STARTER_HTML }
})

export function TemplateDesignerPage({
  target,
  onOpen,
  onRetarget,
  onBack
}: {
  target: EditorTarget | null
  onOpen: (t: EditorTarget) => void
  /** Records that a new template now exists, without reloading the editor. */
  onRetarget: (t: EditorTarget) => void
  onBack: () => void
}) {
  // Decide what to render from the target this page was opened with. Saving a
  // new template updates the app's target but must not swap out the editor.
  const [opened] = useState(target)
  const [template, setTemplate] = useState<Template | null>(null)
  const [loading, setLoading] = useState(opened?.kind === 'existing')
  const toast = useToast()

  useEffect(() => {
    if (opened?.kind !== 'existing') return
    setLoading(true)
    window.api.templates
      .get(opened.id)
      .then(setTemplate, (e) => toast('danger', 'Could not open the template', errorMessage(e)))
      .finally(() => setLoading(false))
    // Only the id matters; saving a new template turns the target into 'existing'.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!opened) return <StartScreen onOpen={onOpen} />
  if (loading) return <div className="loading">Opening template…</div>
  if (opened.kind === 'existing' && !template) return <StartScreen onOpen={onOpen} />

  const onSaved = (t: Template) => {
    if (target?.kind !== 'existing') onRetarget({ kind: 'existing', id: t.id })
  }
  const isHtml = opened.kind === 'new-html' || template?.editorType === 'html'

  if (isHtml) {
    return (
      <HtmlEditor
        template={template}
        draft={opened.kind === 'new-html' ? opened.draft : { name: '', subject: '', preheader: '', html: '' }}
        onBack={onBack}
        onSaved={onSaved}
      />
    )
  }
  return (
    <Suspense fallback={<div className="loading">Loading the designer…</div>}>
      <DesignerEditor
        template={template}
        draft={opened.kind === 'new-designer' ? opened.draft : { name: '', subject: '', preheader: '', mjml: '', projectJson: null }}
        onBack={onBack}
        onSaved={onSaved}
      />
    </Suspense>
  )
}

function StartScreen({ onOpen }: { onOpen: (t: EditorTarget) => void }) {
  const [recent, setRecent] = useState<TemplateSummary[]>([])
  useEffect(() => {
    window.api.templates.list().then((l) => setRecent(l.slice(0, 6)))
  }, [])
  return (
    <div className="page">
      <div className="card start-card">
        <h2>Start a new email</h2>
        <p className="muted">Pick a starting point. Every starter is mobile-friendly and already includes an unsubscribe link.</p>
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
            <span className="muted small">Write or paste your own email HTML, with a live preview.</span>
          </button>
        </div>
      </div>
      {recent.length > 0 && (
        <div className="card">
          <h3>Continue editing</h3>
          <ul className="recent-list">
            {recent.map((t) => (
              <li key={t.id}>
                <button onClick={() => onOpen({ kind: 'existing', id: t.id })}>
                  <FileText size={15} /> <strong>{t.name}</strong>
                  <span className="muted small">
                    {t.editorType === 'designer' ? 'Designer' : 'HTML'} · edited {relativeTime(t.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
