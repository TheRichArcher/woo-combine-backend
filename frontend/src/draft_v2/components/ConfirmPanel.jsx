import React from 'react';
import DraftButton from './DraftButton';

export default function ConfirmPanel({ title, body, confirmLabel, onConfirm, onCancel, busy }) {
  return (
    <div className="rounded-xl border border-slate-300 bg-white p-4" role="dialog" aria-modal="true">
      <h2 className="text-base font-bold text-slate-900">{title}</h2>
      <p className="mt-2 text-sm text-slate-700">{body}</p>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <DraftButton variant="danger" onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </DraftButton>
        <DraftButton variant="neutral" onClick={onCancel} disabled={busy}>
          Cancel
        </DraftButton>
      </div>
    </div>
  );
}
