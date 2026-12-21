import { useEffect, useState } from 'react';
import { BUNDLE_ACCESS_EVENT, hasBundleAccess } from './bundle';

export default function useBundleAccess() {
  const [enabled, setEnabled] = useState(() => hasBundleAccess());

  useEffect(() => {
    const sync = () => setEnabled(hasBundleAccess());
    window.addEventListener(BUNDLE_ACCESS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(BUNDLE_ACCESS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return enabled;
}
