import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './tone';

export type PanelProps = Omit<HTMLAttributes<HTMLElement>, 'title'> & {
  title?: ReactNode;
  aside?: ReactNode;
  as?: 'section' | 'div';
};

export function Panel({ title, aside, as: Tag = 'section', className, children, ...rest }: PanelProps) {
  return <Tag {...rest} className={cx('panel', className)}>
    {title != null && <header className="panel__head">
      <h2 className="panel__title">{title}</h2>
      {aside != null && <div className="panel__aside">{aside}</div>}
    </header>}
    {children}
  </Tag>;
}
