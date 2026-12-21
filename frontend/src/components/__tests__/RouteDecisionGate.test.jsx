import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import RouteDecisionGate from '../RouteDecisionGate';
import { useAuth } from '../../context/AuthContext';
import { useEvent } from '../../context/EventContext';
import { useLocation, useNavigate } from 'react-router-dom';

jest.mock('../../context/AuthContext', () => ({
  __esModule: true,
  useAuth: jest.fn(),
}));

jest.mock('../../context/EventContext', () => ({
  __esModule: true,
  useEvent: jest.fn(),
}));

jest.mock('react-router-dom', () => ({
  __esModule: true,
  useLocation: jest.fn(),
  useNavigate: jest.fn(),
}));

jest.mock('../LoadingScreen', () => ({
  __esModule: true,
  default: () => <div data-testid="loading-screen">loading</div>,
}));

const baseAuth = {
  user: { uid: 'u1', emailVerified: true },
  userRole: 'viewer',
  authChecked: true,
  roleChecked: true,
  initializing: false,
  selectedLeagueId: 'league-1',
  leagues: [],
  leaguesLoading: false,
};

const baseEvent = {
  selectedEvent: { id: 'event-1', name: 'QR Event' },
  eventsLoaded: true,
  loading: false,
  noLeague: true,
};

describe('RouteDecisionGate QR onboarding guard', () => {
  const navigateMock = jest.fn();

  beforeEach(() => {
    jest.useRealTimers();
    navigateMock.mockClear();
    localStorage.clear();
    useNavigate.mockReturnValue(navigateMock);
    useLocation.mockReturnValue({ pathname: '/live-standings' });
    useAuth.mockReturnValue(baseAuth);
    useEvent.mockReturnValue(baseEvent);
  });

  it('renders route content when selected event and league are already set', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'organizer',
    });
    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">live standings content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(screen.getByTestId('gate-child')).toBeInTheDocument();
    });
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('routes role-null users with pending invite to join flow instead of /select-role', async () => {
    localStorage.setItem('pendingEventJoin', 'league-1/event-1/viewer');
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: null,
    });
    useLocation.mockReturnValue({ pathname: '/dashboard' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/join-event/league-1/event-1/viewer', { replace: true });
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/select-role', { replace: true });
    expect(navigateMock).toHaveBeenCalledTimes(1);
  });

  it('routes role-null users without pending invite to /select-role', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: null,
    });
    useLocation.mockReturnValue({ pathname: '/dashboard' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/select-role', { replace: true });
    });
  });

  it('suppresses role-null redirect while invite join hydration is in progress', async () => {
    localStorage.setItem('inviteJoinInProgress', '1');
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: null,
    });
    useLocation.mockReturnValue({ pathname: '/live-standings' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading-screen')).toBeInTheDocument();
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/select-role', { replace: true });
  });

  it('uses invite hydration fallback role and does not redirect to /select-role', async () => {
    localStorage.setItem('inviteJoinInProgress', '1');
    localStorage.setItem('inviteJoinHydrationState', JSON.stringify({
      role: 'viewer',
      leagueId: 'league-1',
      eventId: 'event-1',
      timestamp: Date.now()
    }));
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: null,
    });
    useLocation.mockReturnValue({ pathname: '/live-standings' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">viewer live standings</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(screen.getByTestId('gate-child')).toBeInTheDocument();
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/select-role', { replace: true });
  });

  it('redirects coaches without league context to event-required flow', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'coach',
      selectedLeagueId: '',
      leagues: [],
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      selectedEvent: null,
      noLeague: true,
    });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/coach-event-required', { replace: true });
    });
  });

  it('recovers to pending join-event path for coach when context is missing', async () => {
    localStorage.setItem('pendingEventJoin', 'league-1/event-1/coach');
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'coach',
      selectedLeagueId: '',
      leagues: [],
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      selectedEvent: null,
      noLeague: true,
    });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/join-event/league-1/event-1/coach', { replace: true });
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/coach', { replace: true });
  });

  it('redirects coach with league but no event to event-required screen', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'coach',
      selectedLeagueId: 'league-1',
      leagues: [{ id: 'league-1', role: 'coach' }],
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      selectedEvent: null,
      noLeague: false,
    });
    useLocation.mockReturnValue({ pathname: '/coach' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">coach content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/coach-event-required', { replace: true });
    });
  });

  it('redirects viewer with missing event context to /results-lookup instead of /coach', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'viewer',
      selectedLeagueId: '',
      leagues: [],
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      selectedEvent: null,
      noLeague: true,
    });
    useLocation.mockReturnValue({ pathname: '/players' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">viewer protected content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/results-lookup', { replace: true });
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/coach', { replace: true });
  });

  it('redirects viewer away from /live-standings to /results-lookup', async () => {
    useAuth.mockReturnValue({
      ...baseAuth,
      userRole: 'viewer',
      selectedLeagueId: '',
      leagues: [],
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      selectedEvent: { id: 'event-1', name: 'QR Event' },
      noLeague: true,
    });
    useLocation.mockReturnValue({ pathname: '/live-standings' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">viewer standings content</div>
      </RouteDecisionGate>
    );

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/results-lookup', { replace: true });
    });
    expect(navigateMock).not.toHaveBeenCalledWith('/coach', { replace: true });
  });

  it('routes authenticated users to /dashboard when gate timeout fires', async () => {
    jest.useFakeTimers();
    useAuth.mockReturnValue({
      ...baseAuth,
      user: { uid: 'u1', emailVerified: true },
      authChecked: true,
      roleChecked: true,
      initializing: false,
      leaguesLoading: false,
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      eventsLoaded: false,
      selectedEvent: null,
      noLeague: false,
    });
    useLocation.mockReturnValue({ pathname: '/players' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    act(() => {
      jest.advanceTimersByTime(30050);
    });

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/dashboard', { replace: true });
    });
  });

  it('routes anonymous users to /welcome when gate timeout fires', async () => {
    jest.useFakeTimers();
    useAuth.mockReturnValue({
      ...baseAuth,
      user: null,
      userRole: null,
      authChecked: true,
      roleChecked: true,
      initializing: false,
      leaguesLoading: false,
    });
    useEvent.mockReturnValue({
      ...baseEvent,
      eventsLoaded: false,
      selectedEvent: null,
      noLeague: true,
    });
    useLocation.mockReturnValue({ pathname: '/players' });

    render(
      <RouteDecisionGate>
        <div data-testid="gate-child">protected content</div>
      </RouteDecisionGate>
    );

    act(() => {
      jest.advanceTimersByTime(30050);
    });

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith('/welcome', { replace: true });
    });
  });
});
