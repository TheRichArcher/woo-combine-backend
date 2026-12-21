import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DraftRoomPage from '../pages/DraftRoomPage';
import {
  completeDraftRoom,
  downloadDraftExport,
  getDraftRoom,
  pauseDraftRoom,
  undoDraftPick,
} from '../api';
import { saveDraftSession } from '../session';
import { exportRoomRosterCsv } from '../csv';

jest.mock('react-router-dom', () => ({
  __esModule: true,
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => jest.fn(),
  useParams: () => ({ roomId: 'room-2' }),
  useSearchParams: () => [new URLSearchParams(), jest.fn()],
}));

jest.mock('../api', () => ({
  __esModule: true,
  getDraftRoom: jest.fn(),
  pickDraftPlayer: jest.fn(),
  pauseDraftRoom: jest.fn(),
  resumeDraftRoom: jest.fn(),
  undoDraftPick: jest.fn(),
  overrideDraftPick: jest.fn(),
  completeDraftRoom: jest.fn(),
  startDraftRoom: jest.fn(),
  saveDraftQueue: jest.fn(),
  downloadDraftExport: jest.fn(),
  draftErrorMessage: (err, fallback) => err?.message || fallback,
  buildDraftSocketUrl: () => 'ws://localhost/draft-v2/ws/room-2',
}));

class SilentSocket {
  constructor() {
    setTimeout(() => {
      if (this.onopen) this.onopen();
    }, 0);
  }

  send() {}

  close() {}
}

const liveRoom = {
  id: 'room-2',
  name: 'U12 Draft',
  status: 'LIVE',
  join_code: 'COMMISH',
  current_team_id: 'team-1',
  current_pick_number: 2,
  teams: [
    { id: 'team-1', name: 'Hawks', players: [{ id: 'p1', name: 'Alex Kim' }] },
    { id: 'team-2', name: 'Bears', players: [] },
  ],
  players: [
    { id: 'p1', name: 'Alex Kim', division: 'U12', drafted_by_team_id: 'team-1' },
    { id: 'p2', name: 'Jordan Lee', division: 'U12' },
  ],
  picks: [{ player_id: 'p1', team_id: 'team-1' }],
  queues: {},
};

describe('commissioner controls and completed state', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    global.WebSocket = SilentSocket;
    saveDraftSession('room-2', { token: 'commish-token', role: 'commissioner' });
    getDraftRoom.mockResolvedValue(liveRoom);
    pauseDraftRoom.mockResolvedValue({ ...liveRoom, status: 'PAUSED', paused: true });
    undoDraftPick.mockResolvedValue({ ...liveRoom, current_pick_number: 1, picks: [] });
    completeDraftRoom.mockResolvedValue({
      ...liveRoom,
      status: 'COMPLETED',
      teams: [
        { id: 'team-1', name: 'Hawks', players: [{ id: 'p1', name: 'Kim, Alex' }] },
        { id: 'team-2', name: 'Bears', players: [{ id: 'p2', name: 'Jordan Lee' }] },
      ],
    });
  });

  it('lets the commissioner pause and confirm an undo that mentions sibling reversal', async () => {
    render(<DraftRoomPage />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      expect(pauseDraftRoom).toHaveBeenCalledWith('room-2', 'commish-token');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('This undo also reverses linked sibling picks.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo last pick' }));
    await waitFor(() => {
      expect(undoDraftPick).toHaveBeenCalledWith('room-2', 'commish-token');
    });
  });

  it('shows final rosters and exports CSV with a client fallback', async () => {
    getDraftRoom.mockResolvedValue({
      ...liveRoom,
      status: 'COMPLETED',
      teams: [
        { id: 'team-1', name: 'Hawks', players: [{ id: 'p1', name: 'Kim, Alex' }] },
        { id: 'team-2', name: 'Bears', players: [{ id: 'p2', name: 'Jordan Lee' }] },
      ],
    });
    downloadDraftExport.mockRejectedValue(new Error('offline'));

    const clicks = [];
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => 'blob:csv');
    URL.revokeObjectURL = jest.fn();
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click() {
      clicks.push(this.download);
    };

    render(<DraftRoomPage />);
    await waitFor(() => {
      expect(screen.getByText('Draft complete')).toBeInTheDocument();
    });
    expect(screen.getByText(/Kim, Alex/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('export-roster-csv'));
    await waitFor(() => {
      expect(clicks.length).toBe(1);
    });

    const fallback = exportRoomRosterCsv({
      teams: [
        { name: 'Hawks', players: [{ name: 'Kim, Alex' }] },
        { name: 'Bears', players: [{ name: 'Jordan Lee' }] },
      ],
    });
    expect(fallback).toContain('"Kim, Alex"');
    expect(fallback.includes('\\n')).toBe(false);

    HTMLAnchorElement.prototype.click = originalClick;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
});
