import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { draftErrorMessage, getDraftStatus, isDraftDisabledError } from '../api';
import { prepareCombineHandoff } from '../bundle';
import useBundleAccess from '../useBundleAccess';
import DraftButton from './DraftButton';

export default function SendToWooDraftButton({
  eventId,
  leagueId,
  eventName,
  players,
  className = '',
}) {
  const navigate = useNavigate();
  const bundleAccess = useBundleAccess();
  const [moduleReady, setModuleReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getDraftStatus()
      .then(() => {
        if (!cancelled) setModuleReady(true);
      })
      .catch((err) => {
        if (!cancelled) setModuleReady(!isDraftDisabledError(err) && err?.response?.status !== 404);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleClick = async () => {
    setBusy(true);
    setError('');
    try {
      const snapshot = await prepareCombineHandoff({
        eventId,
        leagueId,
        eventName,
        players,
      });
      if (snapshot.length === 0) {
        setError('No ranked players are available to send.');
        return;
      }
      navigate('/woo-draft/new?source=combine');
    } catch (err) {
      if (isDraftDisabledError(err)) {
        setModuleReady(false);
        return;
      }
      setError(draftErrorMessage(err, 'Could not send this combine to Woo-Draft.'));
    } finally {
      setBusy(false);
    }
  };

  if (!bundleAccess || !moduleReady) return null;

  return (
    <div className={className}>
      <DraftButton onClick={handleClick} disabled={busy} className="w-full sm:w-auto">
        {busy ? 'Sending to Woo-Draft' : 'Send to Woo-Draft'}
      </DraftButton>
      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
