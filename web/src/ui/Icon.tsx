import type { SVGProps } from 'react';
import { ICONS, type IconName } from './icons';
import { cx } from './tone';

export type IconProps = Omit<SVGProps<SVGSVGElement>, 'name' | 'children'> & {
  name: IconName;
  size?: 16 | 20 | 24;
  label?: string;
};

export function Icon({ name, size = 20, label, className, ...rest }: IconProps) {
  const a11y = label
    ? { role: 'img', 'aria-label': label }
    : { 'aria-hidden': true as const };
  return <svg className={cx('icon', className)} width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
    focusable="false" {...a11y} {...rest}>
    {ICONS[name].map((d, i) => <path key={i} d={d} />)}
  </svg>;
}
