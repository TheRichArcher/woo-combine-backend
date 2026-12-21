import React from 'react';
import { Link } from 'react-router-dom';

export default function OpenWooDraftButton({ className = '' }) {
  return (
    <Link
      to="/draft-v2/new"
      className={`inline-flex items-center justify-center rounded-lg bg-brand-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm ${className}`}
    >
      Open Woo Draft
    </Link>
  );
}
