/** Settings tab "PV-Anlage": datapoints and sign conventions of the PV system (production, battery, grid). */
import { ENERGY_FIELDS } from '../../lib/deviceTypes';
import { StatePicker } from '../../components/Pickers';
import { Toggle } from '../../components/ui';
import { DataSourceNote } from '../../components/DataSource';
import { Card, Field, Switch, dimUnless, sectionSetter, type TabProps } from './shared';
import { t } from '../../lib/i18n';

/** PV system switch, datapoint pickers, sign inversion switches and the adapter the datapoints come from. */
export function EnergyTab({ draft, setDraft }: TabProps) {
  const e = draft.energy;
  const set = sectionSetter(draft, setDraft, 'energy');
  return (
    <Card
      title={t('settings.energy.energySystemSolarBatteryGrid')}
      right={<Toggle checked={e.enabled} onChange={(v) => set({ enabled: v })} label={t('settings.energy.energyEnabled')} />}
    >
      <p className="text-xs text-muted mb-2">{t('settings.energy.pvSystemSource')}</p>
      <DataSourceNote ids={Object.values(e.states)} className="mb-4" />
      <div className={`grid sm:grid-cols-2 gap-4 ${dimUnless(e.enabled)}`}>
        {ENERGY_FIELDS.map((f) => (
          <Field key={f.key} label={f.label}>
            <StatePicker value={e.states[f.key] ?? ''} onChange={(id) => set({ states: { ...e.states, [f.key]: id } })} />
          </Field>
        ))}
      </div>
      <div className={`mt-3 grid sm:grid-cols-2 gap-x-8 ${dimUnless(e.enabled)}`}>
        <Switch label={t('settings.energy.reverseGridSignDefaultImport')} checked={e.gridInvert} onChange={(v) => set({ gridInvert: v })} />
        <Switch
          label={t('settings.energy.reverseBatterySignDefaultDischarging')}
          checked={e.batteryInvert}
          onChange={(v) => set({ batteryInvert: v })}
        />
      </div>
    </Card>
  );
}
