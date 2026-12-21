import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { readLinkedRoom, wooDraftEntryPath } from '../bundle';
import { draftHomePath, draftJoinPath } from '../paths';
import useBundleAccess from '../useBundleAccess';
import AppSwitcher from './AppSwitcher';

export default function DraftShell({ title, subtitle, joinCode, connectionStatus, children }) {
  const bundleAccess = useBundleAccess();
  const statusLabel = {
    connecting: 'Connecting',
    live: 'Live',
    reconnecting: 'Reconnecting',
    offline: 'Offline',
  }[connectionStatus] || null;

  useEffect(() => {
    const previous = document.title;
    document.title = 'Woo-Draft';
    return () => {
      document.title = previous || 'Woo-Combine';
    };
  }, []);

  let eventId = '';
  try {
    eventId = JSON.parse(localStorage.getItem('selectedEvent') || 'null')?.id || localStorage.getItem('selectedEventId') || '';
  } catch {
    eventId = localStorage.getItem('selectedEventId') || '';
  }
  const draftTo = readLinkedRoom(eventId) ? wooDraftEntryPath(eventId) : '/woo-draft';

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 overflow-x-hidden">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <Link
              to={draftHomePath()}
              className="text-xs font-semibold uppercase tracking-wide text-brand-primary"
            >
              Woo-Draft
            </Link>
            <h1 className="truncate text-xl font-bold text-slate-900">{title}</h1>
            {subtitle ? <p className="text-sm text-slate-600">{subtitle}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {bundleAccess ? <AppSwitcher active="draft" combineTo="/coach" draftTo={draftTo} /> : null}
            {joinCode ? (
              <div className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white">
                Join code {joinCode}
              </div>
            ) : null}
            {statusLabel ? (
              <div
                className={`rounded-lg px-3 py-2 text-sm font-semibold text-white ${
                  connectionStatus === 'live' ? 'bg-emerald-700' : 'bg-amber-600'
                }`}
                data-testid="connection-status"
              >
                {statusLabel}
              </div>
            ) : null}
            <Link
              to={draftJoinPath()}
              className="inline-flex items-center justify-center rounded-lg bg-slate-800 px-4 py-2.5 text-sm font-semibold text-white"
            >
              Join a room
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl px-4 py-4">{children}</main>
    </div>
  );
}
