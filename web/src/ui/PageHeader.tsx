import type { ComponentPropsWithRef, ReactNode } from 'react';
import { cx } from './tone';

export type PageHeaderProps = Omit<ComponentPropsWithRef<'header'>, 'title'> & {
  title: string;
  children?: ReactNode;
};

export function PageHeader({ title, children, className, ...rest }: PageHeaderProps) {
  return <header {...rest} className={cx('page-head', className)}>
    <h1 className="page-title">{title}</h1>
    {children != null && <div className="page-actions">{children}</div>}
  </header>;
}
