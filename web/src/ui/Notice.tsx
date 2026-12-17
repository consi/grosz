import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Icon } from './Icon';
import { cx, TONE_ICON, type Tone } from './tone';

export type NoticeProps = Omit<ComponentPropsWithRef<'div'>, 'role'> & {
  tone: Tone;
  children?: ReactNode;
  action?: ReactNode;
  role?: 'status' | 'alert';
};

export function Notice({ tone, children, action, role = 'status', className, ...rest }: NoticeProps) {
  return <div {...rest} className={cx('notice', `tone-${tone}`, className)} role={role}>
    <Icon name={TONE_ICON[tone]} />
    <div className="notice__text">{children}</div>
    {action != null && <div className="notice__action">{action}</div>}
  </div>;
}
