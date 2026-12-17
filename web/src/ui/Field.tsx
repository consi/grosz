import { useId, type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from './tone';

export interface FieldA11y {
  id: string;
  'aria-describedby'?: string;
}

export type FieldProps = Omit<ComponentPropsWithRef<'div'>, 'children'> & {
  label: string;
  help?: string;
  error?: string;
  layout?: 'auto' | 'stack' | 'inline';
  children: (a11y: FieldA11y) => ReactNode;
};

export function Field({ label, help, error, layout = 'auto', className, children, ...rest }: FieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = cx(help && helpId, error && errorId) || undefined;
  return <div {...rest} className={cx('field', `field--${layout}`, className)}>
    <label className="field__label" htmlFor={id}>{label}</label>
    {help && <p className="field__help" id={helpId}>{help}</p>}
    <div className="field__control">{children({ id, 'aria-describedby': describedBy })}</div>
    {error && <p className="field__error" id={errorId} role="alert">{error}</p>}
  </div>;
}
