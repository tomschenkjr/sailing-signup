import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';

const buttonClass: Record<ButtonVariant, string> = {
  primary: 'primary',
  secondary: 'secondary',
  ghost: 'link',
  destructive: 'danger',
};

export function Button({
  variant = 'primary', busy = false, disabled, className = '', type = 'button', ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  busy?: boolean;
}) {
  return <button {...props} type={type} className={`ui-button ${buttonClass[variant]} ${className}`}
    disabled={disabled || busy} aria-busy={busy || undefined} />;
}

export function ToggleChip({
  selected, type = 'button', className = '', ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }) {
  return <button {...props} type={type} className={`chip toggle ${selected ? 'on' : ''} ${className}`}
    aria-pressed={selected} />;
}

export function RemovableChip({ label, onRemove, disabled }: {
  label: string;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <span className="chip chip-removable">
      {label}
      <button type="button" aria-label={`Remove ${label}`} onClick={onRemove} disabled={disabled}>×</button>
    </span>
  );
}

export function ToggleSwitch({
  children, ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'role'> & { children: ReactNode }) {
  return (
    <label className="ui-switch">
      <input {...props} type="checkbox" role="switch" />
      <span className="ui-switch-track" aria-hidden="true" />
      <span>{children}</span>
    </label>
  );
}

export function FormField({ label, hint, children }: {
  label: string;
  hint?: string;
  children: (control: { id: string; 'aria-describedby'?: string }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': hintId })}
      {hint && <span id={hintId} className="small muted">{hint}</span>}
    </div>
  );
}
