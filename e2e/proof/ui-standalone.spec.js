import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, screenshot, seedInfo } from './helpers.js';

const CSV = `player name,division,rank,sibling_group,coach_kid_team,buddy_request,notes
Alex Kim,U10,91,Kim,,,
Jordan Lee,U10,88,,,,
Sam Patel,U10,80,,,,
Riley Chen,U10,70,,,,
`;

test.describe('standalone frontend drives real backend', () => {
  test('unauthenticated visitor can open /draft-v2/new and create a CSV room', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto('/draft-v2/new');
    await expect(page).toHaveURL(/\/draft-v2\/new$/);
    expect(new URL(page.url()).pathname).toBe('/draft-v2/new');
    await expect(page.getByRole('heading', { name: 'Create a draft room' })).toBeVisible();
    await expect(page.getByText('Upload a roster and set the pick order. Combine records are not required.')).toBeVisible();

    const csvPath = path.resolve('..', '.harness/standalone-unauth-roster.csv');
    fs.writeFileSync(csvPath, CSV);
    await page.getByTestId('roster-csv-input').setInputFiles(csvPath);
    await expect(page.getByTestId('csv-ok')).toContainText('4 players ready');
    await screenshot(page, 'standalone-csv-upload-1280x800.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshot(page, 'standalone-csv-upload-390x844.png');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBeFalsy();
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Number of teams').fill('4');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByTestId('create-draft-room').click();
    await page.waitForURL(/\/draft-v2\/rooms\//);
    await expect(page.getByTestId('start-draft')).toBeVisible();
    await expect(page.getByText(/Join code /)).toBeVisible();

    await context.close();
  });

  test('CSV upload, live room, coach join, complete, export, screenshots', async ({ browser }) => {
    const seed = seedInfo();
    const commissioner = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await login(commissioner, seed);
    await commissioner.goto('/draft-v2/new');
    await expect(commissioner.getByText('Create a draft room')).toBeVisible();

    const csvPath = path.resolve('..', '.harness/standalone-roster.csv');
    fs.writeFileSync(csvPath, CSV);
    await commissioner.getByTestId('roster-csv-input').setInputFiles(csvPath);
    await expect(commissioner.getByTestId('csv-ok')).toContainText('4 players ready');

    await commissioner.getByRole('button', { name: 'Continue' }).click();
    await commissioner.getByLabel('Number of teams').fill('4');
    await commissioner.getByRole('button', { name: 'Continue' }).click();
    await commissioner.getByTestId('create-draft-room').click();
    await commissioner.waitForURL(/\/draft-v2\/rooms\//);
    await expect(commissioner.getByTestId('start-draft')).toBeVisible();
    const joinCode = (await commissioner.getByText(/Join code /).textContent()).replace('Join code ', '').trim();

    const coach = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await coach.goto(`/draft-v2/join/${joinCode}`);
    await coach.getByLabel('Coach name').fill('Coach Riley');
    await coach.getByRole('button', { name: 'Join draft room' }).click();
    await expect(coach.getByText('Team 1')).toBeVisible();
    await coach.getByRole('button', { name: 'Team 1' }).click();
    await coach.getByRole('button', { name: 'Join draft room' }).click();
    await coach.waitForURL(/\/draft-v2\/rooms\//);

    await commissioner.getByTestId('start-draft').click();
    await expect(commissioner.getByText('LIVE', { exact: true })).toBeVisible();
    await expect(commissioner.getByText('Team 1').first()).toBeVisible();
    await screenshot(commissioner, 'live-draft-room-1280x800.png');
    await commissioner.setViewportSize({ width: 390, height: 844 });
    await screenshot(commissioner, 'live-draft-room-390x844.png');
    await commissioner.setViewportSize({ width: 1280, height: 800 });

    for (let i = 0; i < 4; i += 1) {
      if (await commissioner.getByText('Draft complete').count()) break;
      const pick = commissioner.getByRole('button', { name: 'Pick', exact: true }).first();
      await expect(pick).toBeVisible();
      await pick.click();
      await commissioner.waitForTimeout(250);
    }

    if (!(await commissioner.getByText('Draft complete').count())) {
      await commissioner.getByTestId('complete-draft').click();
      await commissioner.getByRole('button', { name: 'Complete Draft', exact: true }).click();
    }
    await expect(commissioner.getByText('Draft complete')).toBeVisible();
    await screenshot(commissioner, 'completed-roster-export-1280x800.png');
    await commissioner.setViewportSize({ width: 390, height: 844 });
    await screenshot(commissioner, 'completed-roster-export-390x844.png');
    await commissioner.setViewportSize({ width: 1280, height: 800 });

    const downloadPromise = commissioner.waitForEvent('download');
    await commissioner.getByTestId('export-roster-csv').click();
    const download = await downloadPromise;
    const exportPath = path.resolve('..', '.harness/ui-export.csv');
    await download.saveAs(exportPath);
    const exported = fs.readFileSync(exportPath, 'utf8');
    expect(exported.includes('\\n')).toBeFalsy();
    expect(exported.includes('\n')).toBeTruthy();
    expect(exported).toContain('Alex Kim');

    const overflow = await commissioner.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow).toBeFalsy();

    await commissioner.close();
    await coach.close();
  });
});
