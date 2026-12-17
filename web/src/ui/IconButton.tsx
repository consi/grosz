import type { ComponentPropsWithRef } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icons';
import { cx } from './tone';

export type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'children'> & {
  icon: IconName;
  label: string;
  variant?: 'default' | 'quiet' | 'danger';
  size?: 'md' | 'sm';
  pressed?: boolean;
};

export function IconButton({ icon, label, variant = 'quiet', size = 'md', pressed, className, ...rest }: IconButtonProps) {
  return <button type="button" {...rest}
    className={cx('icon-btn', `icon-btn--${variant}`, size === 'sm' && 'icon-btn--sm', className)}
    aria-label={label} title={label} aria-pressed={pressed}>
    <Icon name={icon} size={size === 'sm' ? 16 : 20} />
  </button>;
}
