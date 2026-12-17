import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Icon } from './Icon';
import type { IconName } from './icons';
import { cx } from './tone';

interface ButtonOwnProps {
  variant?: 'primary' | 'default' | 'quiet' | 'danger';
  size?: 'md' | 'sm';
  icon?: IconName;
  busy?: boolean;
  block?: boolean;
  children?: ReactNode;
}

type ButtonAsButton = ButtonOwnProps & Omit<ComponentPropsWithRef<'button'>, keyof ButtonOwnProps> & { href?: undefined };
type ButtonAsLink = ButtonOwnProps & Omit<ComponentPropsWithRef<'a'>, keyof ButtonOwnProps> & { href: string };
export type ButtonProps = ButtonAsButton | ButtonAsLink;

export function Button(props: ButtonProps) {
  const { variant = 'default', size = 'md', icon, busy = false, block = false, children, className, ...rest } = props;
  const classes = cx('btn', `btn--${variant}`, size === 'sm' && 'btn--sm', block && 'btn--block', busy && 'is-busy', className);
  const content = <>
    {busy ? <span className="btn__spinner" aria-hidden="true" /> : icon && <Icon name={icon} size={16} />}
    {children != null && children !== false && <span className="btn__label">{children}</span>}
  </>;
  if (rest.href !== undefined) {
    const anchor = rest as Omit<ButtonAsLink, keyof ButtonOwnProps | 'className'>;
    return <a {...anchor} className={classes} aria-busy={busy || undefined}
      aria-disabled={busy || anchor['aria-disabled'] || undefined}>{content}</a>;
  }
  const button = rest as Omit<ButtonAsButton, keyof ButtonOwnProps | 'className'>;
  return <button type="button" {...button} className={classes} aria-busy={busy || undefined}
    disabled={busy || button.disabled}>{content}</button>;
}
