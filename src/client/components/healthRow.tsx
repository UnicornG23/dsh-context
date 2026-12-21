import type { ReactElement } from 'react'
import type { GaugeHealth } from '../../shared/gauge'
import type { ViewKit } from '../viewkit'

export interface HealthRowProps {
  health: GaugeHealth
}

export function makeHealthRow(kit: ViewKit): (props: HealthRowProps) => ReactElement | null {
  const { t } = kit
  return function HealthRow(props: HealthRowProps): ReactElement | null {
    const health = props.health
    const label = health.level === 'healthy'
      ? t('health.healthy')
      : health.level === 'watch'
        ? t('health.watch')
        : health.level === 'handoff' ? t('health.handoff') : null
    if (label === null) return null
    return (
      <div className={`lc-health lc-health-${health.level}`} data-lc-health={health.level} title={label}>
        <span className="lc-health-dot" aria-hidden="true" />
        <span className="lc-health-label">{label}</span>
        {health.level === 'healthy'
          ? null
          : <span className="lc-health-hint">{t('health.checkpoint')}</span>}
      </div>
    )
  }
}
