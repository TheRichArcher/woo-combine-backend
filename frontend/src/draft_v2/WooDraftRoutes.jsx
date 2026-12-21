import React from 'react';
import { Route, Routes } from 'react-router-dom';
import DraftRoomPage from './pages/DraftRoomPage';
import JoinDraftPage from './pages/JoinDraftPage';
import NewDraftPage from './pages/NewDraftPage';
import WooDraftLandingPage from './pages/WooDraftLandingPage';

export default function WooDraftRoutes() {
  return (
    <Routes>
      <Route path="/woo-draft" element={<WooDraftLandingPage />} />
      <Route path="/woo-draft/new" element={<NewDraftPage />} />
      <Route path="/woo-draft/join" element={<JoinDraftPage />} />
      <Route path="/woo-draft/join/:code" element={<JoinDraftPage />} />
      <Route path="/woo-draft/rooms/:roomId" element={<DraftRoomPage />} />
      <Route path="/draft-v2" element={<WooDraftLandingPage />} />
      <Route path="/draft-v2/new" element={<NewDraftPage />} />
      <Route path="/draft-v2/join" element={<JoinDraftPage />} />
      <Route path="/draft-v2/join/:code" element={<JoinDraftPage />} />
      <Route path="/draft-v2/rooms/:roomId" element={<DraftRoomPage />} />
    </Routes>
  );
}
