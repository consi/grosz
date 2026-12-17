import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from './tone';

export type StatProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  label: string;
  value: ReactNode;
  unit?: string;
  emphasis?: boolean;
};

export function Stat({ label, value, unit, emphasis = false, className, ...rest }: StatProps) {
  return <div {...rest} className={cx('stat', emphasis && 'stat--emphasis', className)}>
    <dt className="stat__label">{label}</dt>
    <dd className="stat__value num">{value}{unit && <>{' '}<span className="stat__unit">{unit}</span></>}</dd>
  </div>;
}

export type StatGroupProps = ComponentPropsWithRef<'dl'>;

export function StatGroup({ className, children, ...rest }: StatGroupProps) {
  return <dl {...rest} className={cx('stats', className)}>{children}</dl>;
}
