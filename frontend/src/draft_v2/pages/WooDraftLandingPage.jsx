import React from 'react';
import { Link } from 'react-router-dom';
import DraftShell from '../components/DraftShell';

export default function WooDraftLandingPage() {
  return (
    <DraftShell title="Woo-Draft" subtitle="Run a live youth league draft from a roster CSV or by typing players in.">
      <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <p className="text-2xl font-bold text-slate-900">Woo-Draft</p>
        <p className="mt-3 text-sm text-slate-700">
          Run a live youth league draft from a roster CSV or by typing players in.
        </p>
        <div className="mt-6 flex flex-col gap-3">
          <Link
            to="/woo-draft/new"
            className="inline-flex items-center justify-center rounded-lg bg-brand-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
          >
            Create a draft
          </Link>
          <Link
            to="/woo-draft/join"
            className="inline-flex items-center justify-center rounded-lg bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white shadow-sm"
          >
            Join a draft
          </Link>
        </div>
      </div>
    </DraftShell>
  );
}
