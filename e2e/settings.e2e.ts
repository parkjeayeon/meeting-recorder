import { test, expect } from './app.ts';

test('사전 · 추가와 지우기', async ({ page, go, called }) => {
  await go('#dictionary');
  await test.step('사전: 쉼표로 여러 개 추가(이미 있는 Whisper는 다시 안 넣음), 지우기', async () => {
    const input = page.getByPlaceholder(/^단어나 이름/).first();
    await input.fill('메모리캐시, Whisper');
    await input.press('Enter');
    await expect.poll(async () => (await called('dictSaveSettings')).at(-1)?.[0]).toMatchObject({ vocabulary: 'PJY, Whisper, 메모리캐시' });
    await expect(page.locator('body')).toContainText('메모리캐시', { useInnerText: true });
    await page.getByRole('button', { name: '메모리캐시 지우기', exact: true }).click();
    await expect.poll(async () => (await called('dictSaveSettings')).at(-1)?.[0]).toMatchObject({ vocabulary: 'PJY, Whisper' });
  });
});

test('설정 · 탭과 저장', async ({ page, called }) => {
  await page.getByRole('button', { name: /^설정/ }).first().click();
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  await test.step('설정 탭마다 그 칸이 보임', async () => {
    for (const name of ['받아쓰기', '다듬기', '회의', '폰 녹음', '엔진', '계정·토큰', '권한']) {
      await settings.getByRole('button', { name, exact: true }).click();
      await expect.poll(() => settings.locator('section').evaluateAll((sections) => sections.find((s) => !(s as HTMLElement).hidden)?.querySelector('h3')?.textContent?.trim() ?? null)).toMatch(new RegExp(`^${name === '권한' ? 'macOS 권한' : name}`));
    }
  });
  await test.step('다듬기 끄기·계정 고르기·회의 언어가 저장됨', async () => {
    await settings.getByRole('button', { name: '다듬기', exact: true }).click();
    // 이 두 설정 컨트롤에는 연결된 label/accessible name이 없다.
    await settings.locator('#dictCleanup').click();
    await settings.getByRole('radio', { name: /^Codex/ }).check();
    await settings.getByRole('button', { name: '회의', exact: true }).click();
    await settings.locator('#meetLanguage').selectOption('en');
    await expect.poll(async () => (await called('dictSaveSettings')).map(([patch]) => patch)).toEqual(expect.arrayContaining([
      expect.objectContaining({ cleanup: false }),
      expect.objectContaining({ provider: 'codex' }),
      expect.objectContaining({ meetingLanguage: 'en' }),
    ]));
  });
  await test.step('닫기', async () => {
    await settings.getByRole('button', { name: '닫기', exact: true }).click();
    await expect.poll(() => page.getByRole('dialog', { name: '설정', exact: true, includeHidden: true }).evaluate((d) => (d as HTMLDialogElement).open)).toBe(false);
  });
});

test('설정 · 폰 녹음 받을 폴더와 스위치', async ({ page, called }) => {
  await page.getByRole('button', { name: /^설정/ }).first().click();
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
  const saves = async () => (await called('dictSaveSettings')).map(([patch]) => patch);
  await test.step('처음: 폴더 없음(2단계는 만들기·직접 고르기), 두 스위치 잠김', async () => {
    await expect(settings.locator('#folderNote')).toHaveText('내 드라이브에 MeetingRecorder 폴더를 만들고 지켜보기를 켭니다. 이미 있으면 그 폴더를 씁니다.');
    await expect(settings.getByRole('button', { name: '직접 고르기…', exact: true })).toBeVisible();
    await expect(settings.locator('#inboxEnabled')).toBeDisabled();
    await expect(settings.locator('#inboxCopyMinutes')).toBeDisabled();
    await expect(settings.getByRole('button', { name: '열기', exact: true })).toBeHidden();
  });
  await test.step('직접 고르면 저장되고 2단계에 ~로 보이며(툴팁 전체) 지켜보기만 풀림', async () => {
    await settings.getByRole('button', { name: '직접 고르기…', exact: true }).click();
    await expect.poll(saves).toEqual([{ inboxDir: '/Users/me/Google Drive/폰 녹음' }]);
    await expect(settings.locator('#folderState')).toHaveText('준비됨');
    await expect(settings.locator('#folderNote')).toHaveText('~/Google Drive/폰 녹음');
    await expect(settings.locator('#folderNote')).toHaveAttribute('title', '/Users/me/Google Drive/폰 녹음');
    await expect(settings.getByRole('button', { name: '직접 고르기…', exact: true })).toBeHidden();
    await expect(settings.getByRole('button', { name: '변경…', exact: true })).toBeVisible();
    await expect(settings.locator('#inboxEnabled')).toBeEnabled();
    await expect(settings.locator('#inboxCopyMinutes')).toBeDisabled();
  });
  await test.step('지켜보기를 켜면 회의록 저장이 풀리고, 켜면 저장됨', async () => {
    await settings.locator('#inboxEnabled').click();
    await expect(settings.locator('#inboxCopyMinutes')).toBeEnabled();
    await settings.locator('#inboxCopyMinutes').click();
    await expect.poll(saves).toEqual(expect.arrayContaining([{ inboxEnabled: true }, { inboxCopyMinutes: true }]));
  });
  await test.step('켜면 지켜보기 상태 한 줄 (결정 85)', async () => {
    await expect(settings.locator('#inboxStatus')).toHaveText('지켜보는 중 · 마지막 확인 오후 3:12');
    await expect(settings.locator('#inboxStatus')).not.toHaveClass(/bad/);
  });
  await test.step('열기는 본체에, 선택 해제는 폴더와 두 스위치를 한 번에 끔', async () => {
    await settings.getByRole('button', { name: '열기', exact: true }).click();
    await expect.poll(() => called('openInbox')).toEqual([[]]);
    await settings.getByRole('button', { name: '선택 해제', exact: true }).click();
    await expect.poll(async () => (await saves()).at(-1)).toEqual({ inboxDir: null, inboxEnabled: false, inboxCopyMinutes: false });
    await expect(settings.locator('#folderNote')).toHaveText('내 드라이브에 MeetingRecorder 폴더를 만들고 지켜보기를 켭니다. 이미 있으면 그 폴더를 씁니다.');
    await expect(settings.getByRole('button', { name: '변경…', exact: true })).toBeHidden();
    await expect(settings.locator('#inboxEnabled')).toBeDisabled();
    await expect(settings.locator('#inboxEnabled')).not.toBeChecked();
    await expect(settings.locator('#inboxCopyMinutes')).not.toBeChecked();
    await expect(settings.locator('#inboxStatus')).toBeHidden();
  });
});

test('설정 · 폰 녹음 — Drive에 MeetingRecorder 폴더 만들기 (결정 86)', async ({ page, called }) => {
  await page.getByRole('button', { name: /^설정/ }).first().click();
  const settings = page.getByRole('dialog', { name: '설정', exact: true });
  await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
  const root = '/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/내 드라이브';
  await test.step('탭을 열면 Drive 상태를 읽는다: 계정 하나 → 연결됨, 계정 고르기 없음', async () => {
    await expect.poll(async () => (await called('inboxDrive')).length).toBe(1);
    await expect(settings.locator('#driveState')).toHaveText('연결됨');
    await expect(settings.locator('#driveNote')).toHaveText('me@example.com');
    await expect(settings.getByRole('button', { name: '내려받기 페이지', exact: true })).toBeHidden();
    await expect(settings.locator('#driveAccount')).toBeHidden();
    await expect(settings.locator('#folderState')).toBeHidden();
  });
  await test.step('한 번 누르면 본체가 만들고 저장 — 받을 폴더·지켜보기·상태 줄이 바로 바뀐다', async () => {
    await settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true }).click();
    await expect.poll(() => called('createDriveFolder')).toEqual([[root]]);
    await expect(settings.locator('#folderState')).toHaveText('준비됨');
    await expect(settings.locator('#folderNote')).toHaveText('~/Library/CloudStorage/GoogleDrive-me@example.com/내 드라이브/MeetingRecorder');
    await expect(settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true })).toBeHidden();
    await expect(settings.getByRole('button', { name: '변경…', exact: true })).toBeVisible();
    await expect(settings.locator('#inboxEnabled')).toBeChecked();
    await expect(settings.locator('#inboxCopyMinutes')).toBeEnabled();
    await expect(settings.locator('#inboxStatus')).toHaveText('지켜보는 중 · 마지막 확인 오후 3:12');
    await expect(page.getByRole('status').filter({ hasText: 'Drive에 MeetingRecorder 폴더를 만들었습니다' })).toBeVisible();
    expect(await called('dictSaveSettings')).toEqual([]); // 저장은 본체가
  });
  await test.step('선택 해제하면 만들기 버튼이 돌아온다', async () => {
    await settings.getByRole('button', { name: '선택 해제', exact: true }).click();
    await expect(settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true })).toBeEnabled();
    await expect(settings.locator('#folderState')).toBeHidden();
  });
});

test.describe(() => {
  test.use({ stub: { STUB_DRIVE: 'two' } });
  test('설정 · 폰 녹음 — 계정이 둘이면 고른 계정의 내 드라이브에', async ({ page, called }) => {
    await page.getByRole('button', { name: /^설정/ }).first().click();
    const settings = page.getByRole('dialog', { name: '설정', exact: true });
    await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
    await expect(settings.locator('#driveNote')).toHaveText('me@example.com, work@example.com');
    const account = settings.getByRole('combobox', { name: '폴더를 만들 Google 계정' });
    await expect(account.locator('option')).toHaveText(['me@example.com', 'work@example.com']);
    await account.selectOption({ label: 'work@example.com' });
    await settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true }).click();
    await expect.poll(() => called('createDriveFolder')).toEqual([['/Users/me/Library/CloudStorage/GoogleDrive-work@example.com/내 드라이브']]);
    await expect(settings.locator('#folderState')).toHaveText('준비됨');
  });
});

for (const [kind, pill, note] of [
  ['none', '설치 안 됨', '설치하고 로그인하면 여기에 연결됩니다.'],
  ['installed', '로그인 필요', 'Google Drive 앱에서 로그인하면 여기에 연결됩니다.'],
] as const) {
  test.describe(() => {
    test.use({ stub: { STUB_DRIVE: kind } });
    test(`설정 · 폰 녹음 — Drive ${pill}이면 만들 수 없고, 창이 다시 앞으로 오면 다시 읽는다`, async ({ page, called }) => {
      await page.getByRole('button', { name: /^설정/ }).first().click();
      const settings = page.getByRole('dialog', { name: '설정', exact: true });
      await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
      await expect(settings.locator('#driveState')).toHaveText(pill);
      await expect(settings.locator('#driveNote')).toHaveText(note);
      await expect(settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true })).toBeDisabled();
      if (kind === 'none') {
        await settings.getByRole('button', { name: '내려받기 페이지', exact: true }).click();
        await expect.poll(() => called('openExternal')).toEqual([['https://www.google.com/drive/download/']]);
      } else await expect(settings.getByRole('button', { name: '내려받기 페이지', exact: true })).toBeHidden();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(async () => (await called('inboxDrive')).length).toBe(2);
    });
  });
}

test.describe(() => {
  test.use({ stub: { STUB_INBOX: 'overlap' } });
  test('설정 · 폰 녹음 — 녹음 폴더와 겹치는 폴더는 저장하지 않음 (직접 고르기·만들기, 이유는 2단계에)', async ({ page, called }) => {
    await page.getByRole('button', { name: /^설정/ }).first().click();
    const settings = page.getByRole('dialog', { name: '설정', exact: true });
    await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
    await settings.getByRole('button', { name: '직접 고르기…', exact: true }).click();
    await expect(settings.locator('#folderError')).toHaveText('녹음 폴더와 겹치는 폴더는 고를 수 없습니다.');
    await expect(settings.locator('#folderState')).toBeHidden();
    await settings.getByRole('button', { name: 'Drive에 MeetingRecorder 폴더 만들기', exact: true }).click();
    await expect(settings.locator('#folderError')).toHaveText('녹음 폴더와 겹치는 폴더는 고를 수 없습니다.');
    await expect(settings.locator('#folderState')).toBeHidden();
    expect(await called('dictSaveSettings')).toEqual([]);
  });
});

for (const [kind, text, bad] of [
  ['failed', '지켜보는 중 · 마지막 확인 오후 3:12 · 기다리는 파일 2개 · 가져오지 못한 파일 1개', false],
  ['error', '받을 폴더가 없습니다. 폴더가 옮겨졌거나 Google Drive가 꺼져 있는지 확인하세요.', true],
] as const) {
  test.describe(() => {
    test.use({ stub: { STUB_INBOX_STATUS: kind } });
    test(`설정 · 폰 녹음 — 지켜보기 상태 (${kind})`, async ({ page, called }) => {
      await page.getByRole('button', { name: /^설정/ }).first().click();
      const settings = page.getByRole('dialog', { name: '설정', exact: true });
      await settings.getByRole('button', { name: '폰 녹음', exact: true }).click();
      await expect(settings.locator('#inboxStatus')).toBeHidden(); // 지켜보기가 꺼져 있으면 숨김
      await settings.getByRole('button', { name: '직접 고르기…', exact: true }).click();
      await settings.locator('#inboxEnabled').click();
      await expect(settings.locator('#inboxStatus')).toHaveText(text);
      const retry = settings.getByRole('button', { name: '다시 시도', exact: true });
      if (bad) {
        await expect(settings.locator('#inboxStatus')).toHaveClass(/bad/);
        await expect(retry).toBeHidden();
      } else {
        await expect(settings.locator('#inboxStatus')).toHaveAttribute('title', '새 녹음 4.m4a: 변환하지 못했습니다');
        // 다시 시도 (결정 87): 본체에 맡기고, 본체가 알린 상태로 실패가 사라지면 버튼도 사라진다
        await retry.click();
        await expect.poll(() => called('inboxRetry')).toEqual([[]]);
        await expect(settings.locator('#inboxStatus')).toHaveText('지켜보는 중 · 마지막 확인 오후 3:12 · 기다리는 파일 2개');
        await expect(retry).toBeHidden();
      }
    });
  });
}
