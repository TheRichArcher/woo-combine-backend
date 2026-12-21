import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { api, login, screenshot, seedInfo } from './helpers.js';

const CSV = `player name,division,rank,sibling_group,coach_kid_team,buddy_request,notes
Alex Kim,U10,91,Kim,,,
Jordan Lee,U10,88,,,,
Sam Patel,U10,80,,,,
Riley Chen,U10,70,,,,
`;

const COMBINE_PATHS = ['/welcome', '/login', '/coach', '/select-role', '/select-league', '/onboarding/event'];

async function assertNoCombineChrome(page) {
  await expect(page.getByText('WooCombine', { exact: true })).toHaveCount(0);
  await expect(page.locator('img[alt*="WooCombine" i], img[alt*="Woo-Combine" i]')).toHaveCount(0);
  await expect(page.locator('a[href="/coach"], a[href="/welcome"], a[href="/login"], a[href="/drafts"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Event Dashboard' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Manage Players' })).toHaveCount(0);
  await expect(page.getByText('Add Woo-Draft to this combine')).toHaveCount(0);
  const pathname = new URL(page.url()).pathname;
  expect(COMBINE_PATHS).not.toContain(pathname);
}

async function assertNoHorizontalOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBeFalsy();
}

async function uploadCsv(page, csvText, filename) {
  const csvPath = path.resolve('..', `.harness/${filename}`);
  fs.writeFileSync(csvPath, csvText);
  await page.getByTestId('roster-csv-input').setInputFiles(csvPath);
}

async function fillManualPlayers(page, players) {
  await page.getByRole('button', { name: 'Add players manually' }).click();
  for (let i = 0; i < players.length; i += 1) {
    if (i > 0) {
      await page.getByRole('button', { name: 'Add player', exact: true }).click();
    }
    await page.getByTestId(`roster-name-${i}`).fill(players[i].name);
    await page.getByTestId(`roster-division-${i}`).fill(players[i].division);
    if (players[i].sibling) {
      await page.getByTestId(`roster-sibling_group-${i}`).fill(players[i].sibling);
    }
  }
}

async function finishWizard(page, teamCount = 4) {
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Number of teams').fill(String(teamCount));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByTestId('create-draft-room').click();
}

async function completeDraft(page, pickCount) {
  await page.getByTestId('start-draft').click();
  await expect(page.getByText('LIVE', { exact: true })).toBeVisible();
  for (let i = 0; i < pickCount; i += 1) {
    if (await page.getByText('Draft complete').count()) break;
    const pick = page.getByRole('button', { name: 'Pick', exact: true }).first();
    await expect(pick).toBeVisible();
    await pick.click();
    await page.waitForTimeout(250);
  }
  if (!(await page.getByText('Draft complete').count())) {
    await page.getByTestId('complete-draft').click();
    await page.getByRole('button', { name: 'Complete Draft', exact: true }).click();
  }
  await expect(page.getByText('Draft complete')).toBeVisible();
}

async function exportCsv(page) {
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('export-roster-csv').click();
  const download = await downloadPromise;
  const exportPath = path.resolve('..', `.harness/dual-app-export-${Date.now()}.csv`);
  await download.saveAs(exportPath);
  return fs.readFileSync(exportPath, 'utf8');
}

async function openLockControl(page) {
  await page.goto('/admin');
  await page.getByRole('button', { name: /Event Setup/i }).click();
  await expect(page.getByText('Combine Lock Control')).toBeVisible();
}

test.describe('dual app packaging acceptance', () => {
  test('1 standalone Woo-Draft entry without Combine login', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft');
    await expect(page.getByText('Woo-Draft').first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create a draft' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Join a draft' })).toBeVisible();
    expect(await page.evaluate(() => document.title)).toBe('Woo-Draft');
    await expect(page.getByText('WooCombine')).toHaveCount(0);
    await screenshot(page, 'woo-draft-landing-1280x800.png');
    await context.close();
  });

  test('2 zero Combine chrome leak on Woo-Draft routes', async ({ browser }) => {
    const seed = seedInfo();
    const roomResp = await api('/api/draft-v2/rooms', {
      method: 'POST',
      body: {
        name: 'Chrome isolation',
        mode: 'standalone_csv',
        order_type: 'snake',
        pick_timer_seconds: 0,
        teams: ['Team 1', 'Team 2'],
      },
    });
    expect(roomResp.status).toBe(200);
    const room = roomResp.data;

    const unauth = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await unauth.newPage();
    for (const route of ['/woo-draft', '/woo-draft/new', '/woo-draft/join', `/woo-draft/rooms/${room.id}`]) {
      await page.goto(route);
      await expect(page.getByText('Woo-Draft').first()).toBeVisible();
      await assertNoCombineChrome(page);
    }
    await unauth.close();

    const authed = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const loggedIn = await authed.newPage();
    await login(loggedIn, seed);
    await loggedIn.evaluate((payload) => {
      sessionStorage.setItem(
        `woo-draft-v2:${payload.id}`,
        JSON.stringify({ token: payload.commissioner_token, role: 'commissioner', join_code: payload.join_code }),
      );
    }, room);
    for (const route of ['/woo-draft', '/woo-draft/new', '/woo-draft/join', `/woo-draft/rooms/${room.id}`]) {
      await loggedIn.goto(route);
      await expect(loggedIn.getByText('Woo-Draft').first()).toBeVisible();
      await assertNoCombineChrome(loggedIn);
    }
    await authed.close();
  });

  test('3 boot isolation when Combine auth and Firestore are delayed', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.route('**/*', async (route) => {
      const url = route.request().url();
      if (
        url.includes('firestore.googleapis.com') ||
        url.includes('identitytoolkit.googleapis.com') ||
        url.includes('securetoken.googleapis.com') ||
        url.includes(':8080') ||
        url.includes(':9099')
      ) {
        await new Promise((resolve) => setTimeout(resolve, 8000));
      }
      await route.continue();
    });
    await page.goto('/woo-draft/new', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Create a draft room' })).toBeVisible({ timeout: 5000 });
    await context.close();
  });

  test('4 draft-v2 aliases still render the Woo-Draft shell', async ({ browser }) => {
    const roomResp = await api('/api/draft-v2/rooms', {
      method: 'POST',
      body: {
        name: 'Alias room',
        mode: 'standalone_csv',
        order_type: 'snake',
        pick_timer_seconds: 0,
        teams: ['Team 1', 'Team 2'],
      },
    });
    const room = roomResp.data;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/draft-v2/new');
    await expect(page.getByRole('heading', { name: 'Create a draft room' })).toBeVisible();
    await expect(page.getByText('Woo-Draft').first()).toBeVisible();
    await page.goto('/draft-v2/join');
    await expect(page.getByRole('heading', { name: 'Join a draft' })).toBeVisible();
    await page.goto(`/draft-v2/join/${room.join_code}`);
    await expect(page.getByTestId('join-code-input')).toHaveValue(room.join_code);
    await page.evaluate((payload) => {
      sessionStorage.setItem(
        `woo-draft-v2:${payload.id}`,
        JSON.stringify({ token: payload.commissioner_token, role: 'commissioner', join_code: payload.join_code }),
      );
    }, room);
    await page.goto(`/draft-v2/rooms/${room.id}`);
    await expect(page.getByText('Woo-Draft').first()).toBeVisible();
    await expect(page.getByTestId('start-draft')).toBeVisible();
    await context.close();
  });

  test('5 standalone Woo-Draft by CSV', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new');
    await uploadCsv(page, CSV, 'dual-csv-roster.csv');
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await screenshot(page, 'woo-draft-csv-roster-1280x800.png');
    await finishWizard(page, 4);
    await page.waitForURL(/\/woo-draft\/rooms\//);
    const joinCode = (await page.getByText(/Join code /).textContent()).replace('Join code ', '').trim();

    const coach = await context.newPage();
    await coach.goto(`/woo-draft/join/${joinCode}`);
    await coach.getByLabel('Coach name').fill('Coach Riley');
    await coach.getByRole('button', { name: 'Join draft room' }).click();
    await coach.getByRole('button', { name: 'Team 1' }).click();
    await coach.getByRole('button', { name: 'Join draft room' }).click();
    await coach.waitForURL(/\/woo-draft\/rooms\//);

    await completeDraft(page, 4);
    const exported = await exportCsv(page);
    expect(exported).toContain('Alex Kim');
    await context.close();
  });

  test('6 standalone Woo-Draft by manual entry', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new');
    await fillManualPlayers(page, [
      { name: 'Alex Kim', division: 'U10', sibling: 'Kim' },
      { name: 'Jordan Lee', division: 'U10' },
      { name: 'Sam Patel', division: 'U10' },
      { name: 'Riley Chen', division: 'U10' },
    ]);
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await screenshot(page, 'woo-draft-manual-roster-1280x800.png');
    await finishWizard(page, 4);
    await page.waitForURL(/\/woo-draft\/rooms\//);
    await completeDraft(page, 4);
    const exported = await exportCsv(page);
    expect(exported).toContain('Alex Kim');
    expect(exported).toContain('Jordan Lee');
    expect(exported).toContain('Sam Patel');
    expect(exported).toContain('Riley Chen');
    await context.close();
  });

  test('7 CSV plus manual edits', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new');
    await uploadCsv(page, CSV, 'dual-csv-plus-manual.csv');
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await page.getByRole('button', { name: 'Add player', exact: true }).click();
    await page.getByTestId('roster-name-4').fill('Walk Up');
    await page.getByTestId('roster-division-4').fill('U10');
    await page.getByTestId('roster-name-0').fill('Alex Kim Edited');
    await page.getByTestId('roster-row-1').getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await finishWizard(page, 4);
    await page.waitForURL(/\/woo-draft\/rooms\//);
    const roomId = page.url().split('/').pop();
    const token = await page.evaluate((id) => JSON.parse(sessionStorage.getItem(`woo-draft-v2:${id}`)).token, roomId);
    const state = await api(`/api/draft-v2/rooms/${roomId}`, { token });
    const names = (state.data.athletes || state.data.state?.athletes || []).map((athlete) => athlete.name).sort();
    expect(names).toEqual(['Alex Kim Edited', 'Riley Chen', 'Sam Patel', 'Walk Up'].sort());
    await context.close();
  });

  test('8 paste tab-separated players', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new');
    await page.getByRole('button', { name: 'Add players manually' }).click();
    await page.getByTestId('roster-builder').evaluate((node) => {
      const clipboard = new DataTransfer();
      clipboard.setData('text/plain', 'Alex Kim\tU10\nJordan Lee\tU10\nSam Patel\tU12');
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true }));
    });
    await expect(page.getByTestId('roster-name-0')).toHaveValue('Alex Kim');
    await expect(page.getByTestId('roster-division-0')).toHaveValue('U10');
    await expect(page.getByTestId('roster-name-1')).toHaveValue('Jordan Lee');
    await expect(page.getByTestId('roster-name-2')).toHaveValue('Sam Patel');
    await expect(page.getByTestId('roster-division-2')).toHaveValue('U12');
    await expect(page.getByTestId('csv-ok')).toContainText('3 players ready');
    await context.close();
  });

  test('9 manual validation blocks Continue', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new');
    await page.getByRole('button', { name: 'Add players manually' }).click();
    await page.getByTestId('roster-division-0').fill('U10');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await expect(page.getByTestId('roster-row-error-0')).toContainText('Player Name is required.');

    await page.getByTestId('roster-name-0').fill('Alex Kim');
    await page.getByTestId('roster-division-0').fill('');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await expect(page.getByTestId('roster-row-error-0')).toContainText('Division is required');

    await page.getByLabel('Single division for this upload').fill('U10');
    await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
    await context.close();
  });

  test('10 standalone Combine hides draft actions until opt-in', async ({ browser }) => {
    const seed = seedInfo();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await login(page, seed);
    await page.evaluate((event) => {
      localStorage.removeItem('woo-bundle-access');
      localStorage.setItem('selectedEventId', event.event_id);
      localStorage.setItem('selectedLeagueId', event.league_id);
    }, seed);

    await page.goto('/coach');
    await expect(page.getByText('Open Woo Draft')).toHaveCount(0);
    await expect(page.getByText('Send to Woo-Draft')).toHaveCount(0);
    await expect(page.locator('a[href="/drafts"]')).toHaveCount(0);
    await expect(page.getByText('Draft', { exact: true })).toHaveCount(0);

    await page.goto('/players');
    await expect(page.getByText('Open Woo Draft')).toHaveCount(0);
    await expect(page.getByText('Send to Woo-Draft')).toHaveCount(0);
    await expect(page.locator('a[href="/drafts"]')).toHaveCount(0);

    await page.goto('/live-standings');
    await expect(page.getByText('Open Woo Draft')).toHaveCount(0);
    await expect(page.getByText('Send to Woo-Draft')).toHaveCount(0);

    await openLockControl(page);
    await expect(page.getByText('Open Woo Draft')).toHaveCount(0);
    await expect(page.getByText('Send to Woo-Draft')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add Woo-Draft to this combine' })).toBeVisible();
    await context.close();
  });

  test('11 bundle opt-in and Combine handoff', async ({ browser }) => {
    const seed = seedInfo();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await login(page, seed);
    await page.evaluate((event) => {
      localStorage.removeItem('woo-bundle-access');
      localStorage.setItem('selectedEventId', event.event_id);
      localStorage.setItem(
        'selectedEvent',
        JSON.stringify({
          id: event.event_id,
          name: 'Proof Combine',
          league_id: event.league_id,
          drillTemplate: 'football',
        }),
      );
      localStorage.setItem('selectedLeagueId', event.league_id);
    }, seed);

    await openLockControl(page);
    await page.getByRole('button', { name: 'Add Woo-Draft to this combine' }).click();
    await expect(page.getByRole('button', { name: 'Send to Woo-Draft' })).toBeVisible();
    await page.getByRole('button', { name: 'Send to Woo-Draft' }).click();
    await page.waitForURL(/\/woo-draft\/new\?source=combine/);
    await expect(page.getByTestId('combine-roster-note')).toContainText('Roster from Combine: Proof Combine');
    await expect(page.getByTestId('csv-ok')).toContainText('players ready');
    await screenshot(page, 'woo-draft-bundle-handoff-1280x800.png');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Number of teams').fill('8');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Snake' }).click();
    await page.getByTestId('create-draft-room').click();
    await page.waitForURL(/\/woo-draft\/rooms\//);
    await expect(page.getByTestId('start-draft')).toBeVisible();
    await expect(page.getByLabel('Team').locator('option', { hasText: 'Team 8' })).toHaveCount(1);
    const roomId = page.url().split('/').pop();
    const token = await page.evaluate((id) => JSON.parse(sessionStorage.getItem(`woo-draft-v2:${id}`)).token, roomId);
    const state = await api(`/api/draft-v2/rooms/${roomId}`, { token });
    const roomState = state.data.room || state.data.state?.room || state.data;
    expect(roomState.mode || state.data.mode || state.data.state?.room?.mode).toBe('combine_linked');
    expect((state.data.teams || state.data.state?.teams || roomState.teams || []).length).toBe(8);
    const names = (state.data.athletes || state.data.state?.athletes || []).map((athlete) => athlete.name);
    for (const player of seed.players) {
      expect(names).toContain(player.name);
    }
    await screenshot(page, 'woo-draft-switcher-1280x800.png');
    await context.close();
  });

  test('12 mode switcher after bundle handoff', async ({ browser }) => {
    const seed = seedInfo();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await login(page, seed);
    await page.evaluate((event) => {
      localStorage.setItem('woo-bundle-access', '1');
      localStorage.setItem('selectedEventId', event.event_id);
      localStorage.setItem(
        'selectedEvent',
        JSON.stringify({
          id: event.event_id,
          name: 'Proof Combine',
          league_id: event.league_id,
          drillTemplate: 'football',
        }),
      );
      localStorage.setItem('selectedLeagueId', event.league_id);
    }, seed);

    await page.goto('/players');
    await expect(page.getByRole('button', { name: 'Send to Woo-Draft' })).toBeVisible();
    await page.getByRole('button', { name: 'Send to Woo-Draft' }).click();
    await page.waitForURL(/\/woo-draft\/new\?source=combine/);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Number of teams').fill('8');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByTestId('create-draft-room').click();
    await page.waitForURL(/\/woo-draft\/rooms\//);
    const roomPath = new URL(page.url()).pathname;

    await page.goto('/coach');
    await expect(page.getByTestId('app-switcher')).toBeVisible();
    await expect(page.getByTestId('app-switcher').getByText('Woo-Combine')).toBeVisible();
    await expect(page.getByTestId('app-switcher').getByText('Woo-Draft')).toBeVisible();
    await screenshot(page, 'combine-switcher-1280x800.png');
    await page.getByTestId('app-switcher').getByRole('button', { name: 'Woo-Draft' }).click();
    await page.waitForURL(new RegExp(`${roomPath}$`));
    await page.getByTestId('app-switcher').getByRole('link', { name: 'Woo-Combine' }).click();
    await page.waitForURL(/\/coach/);
    await expect(page.getByText('Proof Combine').first()).toBeVisible();

    const standalone = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const draftPage = await standalone.newPage();
    await draftPage.goto('/woo-draft');
    await expect(draftPage.getByTestId('app-switcher')).toHaveCount(0);
    await standalone.close();
    await context.close();
  });

  test('13 missing Combine snapshot shows standalone builder', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/woo-draft/new?source=combine');
    await expect(page.getByTestId('missing-combine-snapshot')).toContainText('No Combine roster was found');
    await expect(page.getByRole('button', { name: 'Upload CSV' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add players manually' })).toBeVisible();
    await context.close();
  });

  test('14 mobile landing, manual entry, and handoff have no overflow', async ({ browser }) => {
    const seed = seedInfo();
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.goto('/woo-draft');
    await expect(page.getByRole('link', { name: 'Create a draft' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await screenshot(page, 'woo-draft-landing-390x844.png');

    await page.goto('/woo-draft/new');
    await uploadCsv(page, CSV, 'dual-mobile-csv-roster.csv');
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await assertNoHorizontalOverflow(page);
    await screenshot(page, 'woo-draft-csv-roster-390x844.png');

    await page.goto('/woo-draft/new');
    await fillManualPlayers(page, [
      { name: 'Alex Kim', division: 'U10', sibling: 'Kim' },
      { name: 'Jordan Lee', division: 'U10' },
      { name: 'Sam Patel', division: 'U10' },
      { name: 'Riley Chen', division: 'U10' },
    ]);
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await assertNoHorizontalOverflow(page);
    await screenshot(page, 'woo-draft-manual-roster-390x844.png');

    await login(page, seed);
    await page.evaluate((event) => {
      localStorage.setItem('woo-bundle-access', '1');
      localStorage.setItem('selectedEventId', event.event_id);
      localStorage.setItem(
        'selectedEvent',
        JSON.stringify({
          id: event.event_id,
          name: 'Proof Combine',
          league_id: event.league_id,
          drillTemplate: 'football',
        }),
      );
      localStorage.setItem('selectedLeagueId', event.league_id);
    }, seed);
    await page.goto('/players');
    await page.getByRole('button', { name: 'Send to Woo-Draft' }).click();
    await page.waitForURL(/\/woo-draft\/new\?source=combine/);
    await expect(page.getByTestId('combine-roster-note')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await screenshot(page, 'woo-draft-bundle-handoff-390x844.png');
    await page.goto('/coach');
    await expect(page.getByTestId('app-switcher')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    await screenshot(page, 'combine-switcher-390x844.png');
    await context.close();
  });
});
