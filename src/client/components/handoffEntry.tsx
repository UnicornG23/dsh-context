import { createElement as h, useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { ViewKit } from '../viewkit'
import { HandoffApiError, fetchHandoffConfirm, fetchHandoffDismiss, fetchHandoffDraft, fetchHandoffSuggestion } from '../handoff'
import type { HandoffConfirmValue, HandoffDraftValue } from '../../shared/handoff'
import type { GaugeHealth } from '../../shared/gauge'
import type { HandoffSuggestionValue } from '../../shared/handoffSuggestion'
import { useEscapeClose } from './escapeClose'

export interface HandoffEntryProps {
  sessionId?: string
  health?: GaugeHealth
  seq?: number | null
}

interface HandoffFailure {
  message: string
  issues: string[]
}

export function failureOf(error: unknown): HandoffFailure {
  if (error instanceof HandoffApiError) return { message: error.message, issues: error.issues.map(issue => issue.message) }
  return { message: error instanceof Error ? error.message : String(error), issues: [] }
}

function stateLabelOf(t: ViewKit['t'], status: { stale: boolean; exists: boolean }): string {
  if (status.stale) return t('handoff.status.stale')
  return status.exists ? t('handoff.status.exists') : t('handoff.status.missing')
}

function suggestionTextOf(t: ViewKit['t'], suggestion: HandoffSuggestionValue): string {
  const pct = suggestion.pressurePct === null ? '?' : String(Math.round(suggestion.pressurePct))
  if (suggestion.reason === 'shrink') return t('handoff.suggestion.shrink', { pct })
  if (suggestion.level === 'watch') return t('handoff.suggestion.watch', { pct })
  return t('handoff.suggestion.pressure', { pct })
}

export function makeHandoffEntry(kit: ViewKit): (props: HandoffEntryProps) => ReactElement | null {
  const { t } = kit
  return function HandoffEntry(props: HandoffEntryProps): ReactElement | null {
    const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : undefined
    const hasHealth = props.health !== undefined
    const healthLevel = props.health?.level
    const seq = typeof props.seq === 'number' && Number.isFinite(props.seq) ? props.seq : null
    const [open, setOpen] = useState(false)
    const [loading, setLoading] = useState(false)
    const [writing, setWriting] = useState(false)
    const [draft, setDraft] = useState<HandoffDraftValue | null>(null)
    const [text, setText] = useState('')
    const [failure, setFailure] = useState<HandoffFailure | null>(null)
    const [result, setResult] = useState<HandoffConfirmValue | null>(null)
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
    const [suggestionState, setSuggestionState] = useState<{ sessionId: string; value: HandoffSuggestionValue } | null>(null)
    const requestRef = useRef(0)
    const suggestionRef = useRef(0)
    const dismissRef = useRef<{ sessionId: string; promise: Promise<void> } | null>(null)

    const close = useCallback((): void => {
      requestRef.current += 1
      setOpen(false)
      setLoading(false)
      setWriting(false)
      setDraft(null)
      setText('')
      setFailure(null)
      setResult(null)
      setCopyState('idle')
    }, [])

    useEffect(() => {
      close()
    }, [sessionId, close])

    useEffect(() => {
      const request = suggestionRef.current + 1
      suggestionRef.current = request
      if (sessionId === undefined || !hasHealth) {
        setSuggestionState(null)
        return
      }
      const activeSession = sessionId
      setSuggestionState(current => current !== null && current.sessionId !== activeSession ? null : current)
      const load = async (): Promise<void> => {
        const pending = dismissRef.current
        if (pending !== null && pending.sessionId === activeSession) await pending.promise
        if (suggestionRef.current !== request) return
        const next = await fetchHandoffSuggestion(activeSession)
        if (suggestionRef.current === request) setSuggestionState({ sessionId: activeSession, value: next })
      }
      void load().catch(() => {
        if (suggestionRef.current === request) setSuggestionState(null)
      })
    }, [sessionId, hasHealth, healthLevel, seq])

    useEscapeClose(open, close)

    if (sessionId === undefined) return null
    const id = sessionId
    const suggestion = suggestionState !== null && suggestionState.sessionId === id ? suggestionState.value : null

    const requestSuggestionDismiss = (target: string): void => {
      const request = suggestionRef.current + 1
      suggestionRef.current = request
      setSuggestionState(null)
      const pending = fetchHandoffDismiss(target).then(
        next => { if (suggestionRef.current === request) setSuggestionState({ sessionId: target, value: next }) },
        () => {},
      )
      const entry = { sessionId: target, promise: pending }
      dismissRef.current = entry
      void pending.then(() => {
        if (dismissRef.current === entry) dismissRef.current = null
      })
    }

    const generate = async (): Promise<void> => {
      const seq = requestRef.current + 1
      requestRef.current = seq
      setLoading(true)
      setFailure(null)
      try {
        const next = await fetchHandoffDraft(id)
        if (requestRef.current !== seq) return
        setDraft(next)
        setText(next.text)
        setResult(null)
        setCopyState('idle')
      } catch (err) {
        if (requestRef.current !== seq) return
        setFailure(failureOf(err))
      } finally {
        if (requestRef.current === seq) setLoading(false)
      }
    }

    const confirm = async (baseHash: string | null): Promise<void> => {
      const seq = requestRef.current + 1
      requestRef.current = seq
      setWriting(true)
      setFailure(null)
      try {
        const next = await fetchHandoffConfirm({
          sessionId: id,
          markdown: text,
          baseHash,
        })
        if (requestRef.current !== seq) return
        setResult(next)
        setCopyState('idle')
        suggestionRef.current += 1
        setSuggestionState(null)
      } catch (err) {
        if (requestRef.current !== seq) return
        setFailure(failureOf(err))
      } finally {
        if (requestRef.current === seq) setWriting(false)
      }
    }

    const start = (): void => {
      setOpen(true)
      void generate()
    }

    const copy = (message: string): void => {
      const clipboard = (navigator as { clipboard?: Clipboard }).clipboard
      if (clipboard === undefined) {
        setCopyState('failed')
        return
      }
      void clipboard.writeText(message).then(
        () => { setCopyState('copied') },
        () => { setCopyState('failed') },
      )
    }

    const failureView = failure === null ? null : (
      <div className="lc-handoff-error" role="alert">
        <div className="lc-handoff-error-title">{failure.message}</div>
        {failure.issues.length > 0
          ? <ul className="lc-handoff-issues">{failure.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
          : null}
      </div>
    )

    const modal = open ? createPortal(
      <div className="lc-modal-backdrop" onClick={close}>
        <div className="lc-modal-card lc-handoff-card" onClick={event => { event.stopPropagation() }}>
          <div className="lc-modal-head">
            <span className="lc-modal-title">{t('handoff.record')}</span>
            <button
              type="button"
              className="lc-modal-close hover:text-(--dsw-alias-label-primary) hover:bg-(--dsw-alias-interactive-bg-hover)"
              aria-label={t('cmd.close')}
              onClick={close}
            >×</button>
          </div>
          {result !== null ? (
            <>
              <div className="lc-handoff-meta">
                <code className="lc-handoff-path">{result.path}</code>
              </div>
              {result.archived !== null ? <div className="lc-handoff-note">{t('handoff.archived', { path: result.archived })}</div> : null}
              <div className="lc-handoff-note">{t('handoff.newSessionMessage')}</div>
              <pre className="lc-handoff-message" data-lc-handoff-message>{result.message}</pre>
              {copyState === 'failed' ? <div className="lc-handoff-error" role="alert">{t('handoff.copyFailed')}</div> : null}
              <div className="lc-handoff-actions">
                <button type="button" className="lc-handoff-btn lc-handoff-primary" data-lc-handoff-copy onClick={() => { copy(result.message) }}>
                  {copyState === 'copied' ? t('handoff.copied') : t('handoff.copy')}
                </button>
                <button type="button" className="lc-handoff-btn" data-lc-handoff-close onClick={close}>{t('cmd.close')}</button>
              </div>
            </>
          ) : (
            <>
              {loading ? <div className="lc-handoff-note">{t('handoff.loading')}</div> : null}
              {draft !== null ? (
                <>
                  <div className="lc-handoff-meta">
                    <code className="lc-handoff-path">{draft.path}</code>
                    <span className="lc-handoff-state">{stateLabelOf(t, draft.status)}</span>
                  </div>
                  <textarea
                    className="lc-handoff-editor"
                    aria-label={t('handoff.editor')}
                    value={text}
                    spellCheck={false}
                    onChange={event => { setText(event.target.value) }}
                  />
                </>
              ) : null}
              {failureView}
              <div className="lc-handoff-actions">
                {draft !== null || failure !== null ? (
                  <button type="button" className="lc-handoff-btn" data-lc-handoff-regenerate disabled={loading || writing} onClick={() => { void generate() }}>
                    {t('handoff.regenerate')}
                  </button>
                ) : null}
                {draft !== null ? (
                  <button type="button" className="lc-handoff-btn lc-handoff-primary" data-lc-handoff-confirm disabled={loading || writing} onClick={() => { void confirm(draft.baseHash) }}>
                    {writing ? t('handoff.writing') : t('handoff.write')}
                  </button>
                ) : null}
                <button type="button" className="lc-handoff-btn" data-lc-handoff-cancel onClick={close}>{t('handoff.cancel')}</button>
              </div>
            </>
          )}
        </div>
      </div>,
      document.body,
    ) : null

    const suggestionView = suggestion === null || !suggestion.active ? null : (
      <div className="lc-handoff-suggestion" data-lc-handoff-suggestion={suggestion.level}>
        <span className="lc-handoff-suggestion-text" role="status">{suggestionTextOf(t, suggestion)}</span>
        <button type="button" className="lc-handoff-dismiss" data-lc-handoff-dismiss onClick={() => { requestSuggestionDismiss(id) }}>
          {t('handoff.suggestion.dismiss')}
        </button>
      </div>
    )

    return (
      <>
        <button type="button" className="lc-handoff-btn" data-lc-handoff-record onClick={start}>{t('handoff.record')}</button>
        {suggestionView}
        {modal}
      </>
    )
  }
}
