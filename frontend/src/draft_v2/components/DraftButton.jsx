import React from 'react';

const VARIANT_CLASS = {
  primary: 'bg-brand-primary text-white hover:opacity-90',
  secondary: 'bg-brand-secondary text-white hover:opacity-90',
  danger: 'bg-red-700 text-white hover:bg-red-800',
  success: 'bg-emerald-700 text-white hover:bg-emerald-800',
  neutral: 'bg-slate-800 text-white hover:bg-slate-900',
};

export default function DraftButton({
  children,
  variant = 'primary',
  className = '',
  type = 'button',
  disabled = false,
  ...rest
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={`inline-flex items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${VARIANT_CLASS[variant] || VARIANT_CLASS.primary} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
