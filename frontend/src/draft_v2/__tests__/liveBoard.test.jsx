import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import DraftRoomPage from '../pages/DraftRoomPage';
import { getDraftRoom } from '../api';
import { saveDraftSession } from '../session';

jest.mock('react-router-dom', () => ({
  __esModule: true,
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => jest.fn(),
  useParams: () => ({ roomId: 'room-1' }),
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
  buildDraftSocketUrl: () => 'ws://localhost/draft-v2/ws/room-1',
}));

const liveRoom = {
  id: 'room-1',
  name: 'U10 Draft',
  status: 'LIVE',
  join_code: 'HAWKS1',
  current_team_id: 'team-1',
  current_pick_number: 1,
  pick_timer_seconds: 60,
  timer_ends_at: new Date(Date.now() + 45000).toISOString(),
  teams: [
    { id: 'team-1', name: 'Hawks', players: [] },
    { id: 'team-2', name: 'Bears', players: [] },
  ],
  players: [
    {
      id: 'p1',
      name: 'Alex Kim',
      division: 'U10',
      rank: 1,
      score: 92,
      sibling_group: 'Kim',
      coach_kid_team: 'Hawks',
      buddy_request: 'Jordan Lee',
      safe_pick: true,
    },
  ],
  picks: [],
  queues: { 'team-1': [] },
};

class MockWebSocket {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    MockWebSocket.instances.push(this);
    setTimeout(() => {
      this.readyState = 1;
      if (this.onopen) this.onopen();
    }, 0);
  }

  send() {}

  close() {
    this.readyState = 3;
    if (this.onclose) this.onclose();
  }

  emit(data) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) });
  }
}

describe('live draft board', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
    MockWebSocket.instances = [];
    global.WebSocket = MockWebSocket;
    saveDraftSession('room-1', { token: 'coach-token', role: 'coach', team_id: 'team-1' });
    getDraftRoom.mockResolvedValue(liveRoom);
  });

  it('renders player badges, rank, and updates from a websocket state message', async () => {
    render(<DraftRoomPage />);

    await waitFor(() => {
      expect(screen.getByText('Alex Kim')).toBeInTheDocument();
    });
    expect(screen.getByText(/Rank 1/)).toBeInTheDocument();
    expect(screen.getByText(/Sibling lock Kim/)).toBeInTheDocument();
    expect(screen.getByText(/Buddy request: Jordan Lee/)).toBeInTheDocument();
    expect(screen.getByTestId('connection-status')).toHaveTextContent('Live');

    const nextState = {
      ...liveRoom,
      current_pick_number: 2,
      current_team_id: 'team-2',
      teams: [
        { id: 'team-1', name: 'Hawks', players: [{ id: 'p1', name: 'Alex Kim' }] },
        { id: 'team-2', name: 'Bears', players: [] },
      ],
      players: [{ ...liveRoom.players[0], drafted_by_team_id: 'team-1' }],
      picks: [{ player_id: 'p1', team_id: 'team-1' }],
    };

    act(() => {
      MockWebSocket.instances[0].emit({ type: 'state', state: nextState });
    });

    await waitFor(() => {
      expect(screen.getByText('Pick 2')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Pick' })).not.toBeInTheDocument();
  });

  it('reconnects and resyncs full state after the socket closes', async () => {
    render(<DraftRoomPage />);
    await waitFor(() => {
      expect(MockWebSocket.instances.length).toBe(1);
    });

    getDraftRoom.mockResolvedValue({
      ...liveRoom,
      current_pick_number: 3,
    });

    act(() => {
      MockWebSocket.instances[0].close();
    });

    await waitFor(() => {
      expect(screen.getByTestId('connection-status')).toHaveTextContent('Reconnecting');
    });

    await waitFor(() => {
      expect(MockWebSocket.instances.length).toBeGreaterThan(1);
    });
    expect(getDraftRoom).toHaveBeenCalled();
  });
});
