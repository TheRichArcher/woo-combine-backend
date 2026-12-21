import React from 'react';
import { Link } from 'react-router-dom';

export default function DraftShell({ title, subtitle, joinCode, connectionStatus, children }) {
  const statusLabel = {
    connecting: 'Connecting',
    live: 'Live',
    reconnecting: 'Reconnecting',
    offline: 'Offline',
  }[connectionStatus] || null;

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 overflow-x-hidden">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-primary">Woo Draft</p>
            <h1 className="truncate text-xl font-bold text-slate-900">{title}</h1>
            {subtitle ? <p className="text-sm text-slate-600">{subtitle}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
              to="/draft-v2/join"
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
