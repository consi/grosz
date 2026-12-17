import type { ComponentPropsWithRef } from 'react';
import { tokenize } from '../utils/ocppConsole';
import { cx } from './tone';

export type JsonViewProps = Omit<ComponentPropsWithRef<'pre'>, 'children'> & {
  value: unknown;
  text?: string;
};

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function JsonView({ value, text, className, ...rest }: JsonViewProps) {
  const source = text ?? stringify(value);
  return <pre {...rest} className={cx('json', className)}>
    {tokenize(source).map((tok, i) => tok.type === 'space' || tok.type === 'punct'
      ? tok.text
      : <span key={i} className={`tok-${tok.type}`}>{tok.text}</span>)}
  </pre>;
}
