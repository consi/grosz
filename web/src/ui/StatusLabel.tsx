import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icons';
import { cx, TONE_ICON, type Tone } from './tone';

export type StatusLabelProps = ComponentPropsWithRef<'span'> & {
  tone: Tone;
  icon?: IconName | false;
  size?: 'sm' | 'md';
  children?: ReactNode;
};

export function StatusLabel({ tone, icon, size = 'md', className, children, ...rest }: StatusLabelProps) {
  const name = icon === undefined ? TONE_ICON[tone] : icon;
  return <span {...rest} className={cx('status', `tone-${tone}`, size === 'sm' && 'status--sm', className)}>
    {name && <Icon name={name} size={size === 'sm' ? 16 : 20} />}
    <span className="status__label">{children}</span>
  </span>;
}
