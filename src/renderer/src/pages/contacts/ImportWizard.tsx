import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, ShieldCheck, Upload } from 'lucide-react'
import {
  STANDARD_TARGETS,
  customFieldKey,
  type ContactGroup,
  type CustomFieldDef,
  type DateFormat,
  type DuplicateMode,
  type ImportOptions,
  type ImportPreview,
  type ImportProgress,
  type ImportSummary,
  type ImportTarget
} from '@shared/contacts'
import { Modal } from '../../components/Overlay'
import { errorMessage, useToast } from '../../components/Toast'
import { formatBytes, formatDuration, formatInt, localIsoDate } from '../../lib/format'

type Step = 'choose' | 'map' | 'options' | 'running' | 'done'

const STEPS: { id: Step; label: string }[] = [
  { id: 'choose', label: 'File' },
  { id: 'map', label: 'Columns' },
  { id: 'options', label: 'Options' },
  { id: 'done', label: 'Result' }
]

/** Same rules as the main process; shown live while mapping. */
function mappingProblems(mapping: ImportTarget[]): string[] {
  const out: string[] = []
  const count = (t: ImportTarget) => mapping.filter((m) => m === t).length
  if (!count('email')) out.push('Choose the column that contains email addresses.')
  for (const t of STANDARD_TARGETS) if (count(t.value) > 1) out.push(`More than one column is mapped to “${t.label}”.`)
  const customs = mapping.filter((m) => m.startsWith('custom:'))
  if (new Set(customs).size !== customs.length) out.push('Two columns are mapped to the same custom field.')
  if (count('full_name') && (count('first_name') || count('last_name'))) out.push('Map either “Full name” or first/last name, not both.')
  return out
}

export function ImportWizard({
  groups,
  defaultGroupId,
  onClose,
  onFinished
}: {
  groups: ContactGroup[]
  defaultGroupId: number | null
  onClose: () => void
  onFinished: () => void
}) {
  const [step, setStep] = useState<Step>('choose')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [mapping, setMapping] = useState<ImportTarget[]>([])
  const [defs, setDefs] = useState<CustomFieldDef[]>([])
  const [loadingFile, setLoadingFile] = useState(false)
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [summary, setSummary] = useState<ImportSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opts, setOpts] = useState({
    duplicateMode: 'skip' as DuplicateMode,
    defaultStatus: 'subscribed' as 'subscribed' | 'pending',
    consentSource: '',
    consentDate: localIsoDate(),
    dateFormat: 'dmy' as DateFormat,
    groupChoice: defaultGroupId ? String(defaultGroupId) : 'none',
    newGroupName: '',
    permissionConfirmed: false
  })
  const toast = useToast()

  useEffect(() => {
    window.api.fields.list().then(setDefs)
  }, [])

  useEffect(() => window.api.importer.onProgress((p) => setProgress(p)), [])

  async function chooseFile() {
    setLoadingFile(true)
    setError(null)
    try {
      const p = await window.api.importer.chooseFile()
      if (!p) return
      setPreview(p)
      setMapping(p.suggestedMapping)
      setOpts((o) => ({ ...o, consentSource: o.consentSource || `Imported from ${p.fileName}` }))
      setStep('map')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoadingFile(false)
    }
  }

  const problems = useMemo(() => mappingProblems(mapping), [mapping])
  const hasSourceCol = mapping.includes('consent_source')
  const hasDateCol = mapping.includes('consent_date')

  async function start() {
    if (!preview) return
    const options: ImportOptions = {
      mapping,
      duplicateMode: opts.duplicateMode,
      defaultStatus: opts.defaultStatus,
      consentSource: opts.consentSource,
      consentDate: opts.consentDate,
      dateFormat: opts.dateFormat,
      groupId: opts.groupChoice !== 'none' && opts.groupChoice !== 'new' ? Number(opts.groupChoice) : null,
      newGroupName: opts.groupChoice === 'new' ? opts.newGroupName : '',
      permissionConfirmed: opts.permissionConfirmed
    }
    setError(null)
    setProgress(null)
    setStep('running')
    try {
      const s = await window.api.importer.run(preview.token, options)
      setSummary(s)
      setStep('done')
      onFinished()
    } catch (err) {
      setError(errorMessage(err))
      setStep('options')
    }
  }

  async function saveIssues() {
    if (!preview) return
    try {
      const r = await window.api.importer.saveIssues(preview.token)
      if (r) toast('success', 'Problem rows saved', r.path)
    } catch (err) {
      toast('danger', 'Could not save', errorMessage(err))
    }
  }

  const optionsInvalid =
    !opts.permissionConfirmed ||
    (!hasSourceCol && !opts.consentSource.trim()) ||
    (opts.groupChoice === 'new' && !opts.newGroupName.trim())

  const pct = progress && progress.totalBytes ? Math.min(100, Math.round((progress.bytesRead / progress.totalBytes) * 100)) : 0
  const stepIndex = STEPS.findIndex((s) => s.id === (step === 'running' ? 'options' : step))

  const footer = (() => {
    switch (step) {
      case 'choose':
        return (
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
        )
      case 'map':
        return (
          <>
            <button className="btn" onClick={() => setStep('choose')}>
              Back
            </button>
            <span className="spacer" />
            <button className="btn btn-primary" disabled={problems.length > 0} onClick={() => setStep('options')}>
              Next: options
            </button>
          </>
        )
      case 'options':
        return (
          <>
            <button className="btn" onClick={() => setStep('map')}>
              Back
            </button>
            <span className="spacer" />
            <button className="btn btn-primary" disabled={optionsInvalid} onClick={start}>
              <Upload size={15} /> Import contacts
            </button>
          </>
        )
      case 'running':
        return (
          <button className="btn" onClick={() => preview && window.api.importer.cancel(preview.token)}>
            Stop import
          </button>
        )
      case 'done':
        return (
          <>
            {summary && summary.issues.length > 0 && (
              <button className="btn" onClick={saveIssues}>
                <Download size={15} /> Save problem rows (CSV)
              </button>
            )}
            <span className="spacer" />
            <button className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </>
        )
    }
  })()

  return (
    <Modal title="Import contacts" onClose={onClose} width={900} dismissible={step !== 'running'} footer={footer}>
      <ol className="stepper">
        {STEPS.map((s, i) => (
          <li key={s.id} className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''}>
            <span>{i + 1}</span> {s.label}
          </li>
        ))}
      </ol>

      {error && (
        <div className="notice tone-danger">
          <AlertTriangle size={14} /> {error}
        </div>
      )}

      {step === 'choose' && (
        <div className="import-choose">
          <FileSpreadsheet size={40} />
          <h3>Choose a CSV or Excel file</h3>
          <p className="muted">
            The first row must contain column headings. CSV files can be comma, semicolon or tab separated, in UTF-8, UTF-16 or
            Windows encoding. For Excel, the first worksheet is imported. Large files are read in a stream, so the app stays responsive.
          </p>
          <button className="btn btn-primary" onClick={chooseFile} disabled={loadingFile}>
            <Upload size={15} /> {loadingFile ? 'Reading file…' : 'Choose file…'}
          </button>
        </div>
      )}

      {step === 'map' && preview && (
        <>
          <p className="muted small">
            <strong>{preview.fileName}</strong> · {formatBytes(preview.fileSizeBytes)} · {preview.headers.length} columns. Match each
            column to a contact field, or ignore it.
          </p>
          {problems.length > 0 && (
            <div className="notice tone-warning">
              <AlertTriangle size={14} /> {problems[0]}
            </div>
          )}
          <table className="table mapping-table">
            <thead>
              <tr>
                <th>Column in file</th>
                <th>Sample values</th>
                <th>Import as</th>
              </tr>
            </thead>
            <tbody>
              {preview.headers.map((h, i) => {
                const samples = preview.sampleRows.map((r) => r[i]).filter(Boolean).slice(0, 3)
                const newKey = customFieldKey(h)
                const known = defs.some((d) => d.key === newKey)
                return (
                  <tr key={i} className={mapping[i] === 'ignore' ? 'ignored' : ''}>
                    <td>
                      <strong>{h}</strong>
                    </td>
                    <td className="muted small samples">{samples.length ? samples.join(' · ') : <em>empty</em>}</td>
                    <td>
                      <select
                        className="input"
                        value={mapping[i]}
                        onChange={(e) => setMapping((m) => m.map((x, j) => (j === i ? (e.target.value as ImportTarget) : x)))}
                      >
                        <option value="ignore">Don’t import</option>
                        <optgroup label="Contact fields">
                          {STANDARD_TARGETS.map((t) => (
                            <option key={t.value} value={t.value}>
                              {t.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="Custom fields">
                          {defs.map((d) => (
                            <option key={d.key} value={`custom:${d.key}`}>
                              {d.label}
                            </option>
                          ))}
                          {!known && <option value={`custom:${newKey}`}>New field: {h}</option>}
                        </optgroup>
                      </select>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      {step === 'options' && preview && (
        <div className="import-options">
          <section>
            <h3 className="section-title">Contacts already in Mail Studio Pro</h3>
            {(
              [
                ['skip', 'Skip them', 'Existing contacts are left unchanged.'],
                ['fill_empty', 'Fill in missing details', 'Only empty fields are filled from the file.'],
                ['update', 'Update with file values', 'Non-empty values in the file replace existing ones.']
              ] as [DuplicateMode, string, string][]
            ).map(([v, label, hint]) => (
              <label key={v} className="radio-row">
                <input type="radio" name="dup" checked={opts.duplicateMode === v} onChange={() => setOpts({ ...opts, duplicateMode: v })} />
                <span>
                  <strong>{label}</strong> <span className="muted small">{hint}</span>
                </span>
              </label>
            ))}
            <p className="muted small">Unsubscribed, bounced and suppressed addresses are never re-subscribed by an import.</p>
          </section>

          <section className="form-grid">
            <label className="field">
              <span>Add imported contacts to a group</span>
              <select className="input" value={opts.groupChoice} onChange={(e) => setOpts({ ...opts, groupChoice: e.target.value })}>
                <option value="none">No group</option>
                <option value="new">New group…</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </label>
            {opts.groupChoice === 'new' ? (
              <label className="field">
                <span>New group name</span>
                <input className="input" value={opts.newGroupName} onChange={(e) => setOpts({ ...opts, newGroupName: e.target.value })} />
              </label>
            ) : (
              <div />
            )}
            <label className="field">
              <span>Status for new contacts{mapping.includes('subscription_status') ? ' (when the status cell is empty)' : ''}</span>
              <select className="input" value={opts.defaultStatus} onChange={(e) => setOpts({ ...opts, defaultStatus: e.target.value as 'subscribed' | 'pending' })}>
                <option value="subscribed">Subscribed</option>
                <option value="pending">Pending confirmation</option>
              </select>
            </label>
            {hasDateCol ? (
              <label className="field">
                <span>Date format in the file</span>
                <select className="input" value={opts.dateFormat} onChange={(e) => setOpts({ ...opts, dateFormat: e.target.value as DateFormat })}>
                  <option value="dmy">Day/Month/Year (31/12/2025)</option>
                  <option value="mdy">Month/Day/Year (12/31/2025)</option>
                  <option value="ymd">Year-Month-Day (2025-12-31)</option>
                </select>
              </label>
            ) : (
              <div />
            )}
            <label className="field">
              <span>Consent source{hasSourceCol ? ' (when the cell is empty)' : ''}</span>
              <input
                className="input"
                value={opts.consentSource}
                placeholder="e.g. Newsletter signup form, 2025 trade show"
                onChange={(e) => setOpts({ ...opts, consentSource: e.target.value })}
              />
              <em className="field-hint">Where these people agreed to receive email from you</em>
            </label>
            <label className="field">
              <span>Consent date{hasDateCol ? ' (when the cell is empty)' : ''}</span>
              <input className="input" type="date" value={opts.consentDate} onChange={(e) => setOpts({ ...opts, consentDate: e.target.value })} />
            </label>
          </section>

          <label className="permission-box">
            <input
              type="checkbox"
              checked={opts.permissionConfirmed}
              onChange={(e) => setOpts({ ...opts, permissionConfirmed: e.target.checked })}
            />
            <span>
              <ShieldCheck size={15} /> I confirm these contacts gave permission to receive marketing email from me, or I have another valid
              legal basis. I will not import purchased or scraped lists.
            </span>
          </label>
        </div>
      )}

      {step === 'running' && (
        <div className="import-running">
          <h3>Importing {preview?.fileName}…</h3>
          <div className="progress">
            <span style={{ width: `${pct}%` }} />
          </div>
          <p className="muted small">
            {formatInt(progress?.processedRows ?? 0)} rows processed · {pct}%
          </p>
        </div>
      )}

      {step === 'done' && summary && (
        <div className="import-done">
          <div className="result-head">
            <CheckCircle2 size={22} />
            <div>
              <h3>{summary.cancelled ? 'Import stopped. Rows read so far were saved.' : 'Import finished'}</h3>
              <p className="muted small">
                {formatInt(summary.totalRows)} rows read in {formatDuration(summary.durationMs)}
                {summary.groupId ? ` · ${formatInt(summary.addedToGroup)} added to the group` : ''}
              </p>
            </div>
          </div>
          <div className="mini-stats six">
            <Tile label="New contacts" value={summary.created} tone="success" />
            <Tile label="Updated" value={summary.updated} tone="info" />
            <Tile label="Skipped (already exist)" value={summary.skippedExisting} tone="neutral" />
            <Tile label="Duplicates in file" value={summary.duplicatesInFile} tone="neutral" />
            <Tile label="Invalid rows" value={summary.invalid} tone="danger" />
            <Tile label="Kept unsubscribed" value={summary.suppressed} tone="warning" />
          </div>
          {summary.issues.length > 0 && (
            <>
              <h3 className="section-title">Rows not imported{summary.issues.length >= 200 ? ' (first 200)' : ''}</h3>
              <div className="issues-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Email</th>
                      <th>Problem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.issues.map((i) => (
                      <tr key={`${i.row}-${i.reason}`}>
                        <td>{i.row}</td>
                        <td className="selectable">{i.email || <em className="muted">—</em>}</td>
                        <td>{i.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}

function Tile({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`mini-stat tone-${tone}`}>
      <div className="mini-value">{formatInt(value)}</div>
      <div className="mini-label">{label}</div>
    </div>
  )
}
