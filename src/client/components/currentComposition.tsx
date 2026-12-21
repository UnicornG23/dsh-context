import { type ReactElement } from 'react'
import type { Headline } from '../headline'
import type { ViewKit } from '../viewkit'
import type { GaugeHealth } from '../../shared/gauge'
import { IconGauge } from '../primitives'
import type { StackedBarProps, LegendProps } from './stackedBar'
import { makeHealthRow } from './healthRow'
import { makeHandoffEntry } from './handoffEntry'

type LegendFn = (props: LegendProps) => ReactElement

export interface CurrentCompositionProps {
  head: Headline
  subtitle?: string
  health?: GaugeHealth
  hoverKey?: string | null
  onHoverKey?: (key: string | null) => void
  sessionId?: string
  seq?: number | null
}

export function makeCurrentComposition(
  kit: ViewKit,
  StackedBar: (props: StackedBarProps) => ReactElement,
  Legend: LegendFn,
): (props: CurrentCompositionProps) => ReactElement {
  const { t, fmt } = kit
  const HealthRow = makeHealthRow(kit)
  const HandoffEntry = makeHandoffEntry(kit)
  return function CurrentComposition(props: CurrentCompositionProps): ReactElement {
    const head = props.head
    const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : undefined
    return (
      <div className="lc-card" data-lc-current>
        <div className="lc-card-title">
          <span className="lc-card-title-text">
            <IconGauge size={14} />
            {t('overview.title')}
          </span>
          {props.subtitle !== undefined && props.subtitle !== ''
            ? <span className="lc-card-sub">{props.subtitle}</span>
            : null}
        </div>
        <div className="lc-overview-num">
          <b>{fmt(head.tokens)}</b>
          <span>
            {head.window
              ? ` / ${fmt(head.window)} tokens`
              : ` ${t('overview.estimate')}`}
          </span>
          {head.pct !== null ? (
            <span className="lc-overview-pct">
              <b>{`${head.pct.toFixed(1)}%`}</b>
              {t('overview.used')}
            </span>
          ) : null}
        </div>
        <StackedBar
          parts={head.parts}
          height={16}
          max={head.window}
          hoverKey={props.hoverKey}
          onHoverKey={props.onHoverKey}
          reserve={head.reserve}
        />
        <Legend parts={head.parts} hoverKey={props.hoverKey} onHoverKey={props.onHoverKey} />
        {props.health === undefined && sessionId === undefined ? null : (
          <div className="lc-handoff-bar" data-lc-handoff-bar>
            {props.health === undefined ? null : <HealthRow health={props.health} />}
            <HandoffEntry sessionId={sessionId} health={props.health} seq={props.seq} />
          </div>
        )}
      </div>
    )
  }
}
