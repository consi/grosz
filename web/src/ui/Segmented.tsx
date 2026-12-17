import type { ComponentPropsWithRef, CSSProperties } from 'react';
import type { Tone } from './tone';
import { cx } from './tone';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  tone?: Tone;
}

export type SegmentedProps<T extends string> = Omit<ComponentPropsWithRef<'div'>, 'onChange' | 'children'> & {
  value: T;
  onChange: (v: T) => void;
  options: SegmentedOption<T>[];
  label: string;
  block?: boolean;
  pending?: T | null;
  pendingMs?: number;
  disabled?: boolean;
};

export function Segmented<T extends string>({
  value, onChange, options, label, block = false, pending = null, pendingMs = 3000, disabled = false, className, ...rest
}: SegmentedProps<T>) {
  const pendingStyle: CSSProperties & { '--pending-ms': string } = { '--pending-ms': `${pendingMs}ms` };
  return <div {...rest} className={cx('seg', block && 'seg--block', className)} role="group" aria-label={label}
    aria-busy={pending != null}>
    {options.map((opt) => {
      const selected = opt.value === value;
      const isPending = pending != null && opt.value === pending;
      return <button key={opt.value} type="button" disabled={disabled}
        className={cx('seg__item', selected && 'is-selected', isPending && 'is-pending', opt.tone && `tone-${opt.tone}`)}
        aria-pressed={selected} style={isPending ? pendingStyle : undefined}
        onClick={() => onChange(opt.value)}>
        <span className="seg__label">{opt.label}</span>
        {isPending && <span className="seg__progress" aria-hidden="true" />}
      </button>;
    })}
  </div>;
}
