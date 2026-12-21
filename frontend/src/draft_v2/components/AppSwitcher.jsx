import React from 'react';
import { Link } from 'react-router-dom';

export default function AppSwitcher({
  active = 'draft',
  combineTo = '/coach',
  draftTo = '/woo-draft',
  onDraftClick,
}) {
  const tabClass = (isActive) =>
    `inline-flex items-center justify-center rounded-lg px-3 py-2 text-sm font-semibold ${
      isActive ? 'bg-brand-primary text-white' : 'bg-slate-800 text-white'
    }`;

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="app-switcher">
      {active === 'combine' ? (
        <span className={tabClass(true)}>Woo-Combine</span>
      ) : (
        <Link to={combineTo} className={tabClass(false)}>
          Woo-Combine
        </Link>
      )}
      {active === 'draft' ? (
        <span className={tabClass(true)}>Woo-Draft</span>
      ) : onDraftClick ? (
        <button type="button" onClick={onDraftClick} className={tabClass(false)}>
          Woo-Draft
        </button>
      ) : (
        <Link to={draftTo} className={tabClass(false)}>
          Woo-Draft
        </Link>
      )}
    </div>
  );
}
