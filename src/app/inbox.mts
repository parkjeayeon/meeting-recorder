// ── 설정 › 폰 녹음: 받을 폴더 고르기·열기·지켜보기 상태·다시 시도, Drive에 받을 폴더 만들기 (결정 84·85·86·87) ─────────────────────────────
// 폰으로 녹음한 파일을 Google Drive에 올리면 Drive 데스크톱 앱이 Mac에 내려 두는 폴더를 고른다. 고른 값은 화면이 기존 설정 저장(dict:saveSettings)으로
// inboxDir에 저장한다 — 여기서는 고르기 창을 띄우고, 녹음 폴더와 겹치는지만 본다. 폴더를 지켜보는 일은 inbox-watch.mts, 그 상태를 inbox:status로.
// Drive 찾기(inbox:drive)와 '내 드라이브/MeetingRecorder' 만들기(inbox:createDriveFolder)는 결정 86 — 만들기는 본체가 바로 저장하고 지켜보기를 켠다.
import fs from 'node:fs';
import path from 'node:path';
import type { DriveInfo } from '../platform/index.mjs';
import type { FolderDialog } from './recordings.mjs';
import type { InboxStatus } from './inbox-watch.mjs';
import type { Ipc } from './ipc.mjs';

export type InboxChoice = { ok: true; dir: string } | { ok: false; reason: 'overlap' } | null;
export type DriveFolderResult = { ok: true; dir: string; created: boolean } | { ok: false; reason: 'overlap' };

/** 내 드라이브 안에 만드는 받을 폴더 이름 (띄어쓰기 없이 — 앱 이름·녹음 폴더 이름과 같게) */
export const DRIVE_FOLDER_NAME = 'MeetingRecorder';

export interface InboxContext {
  recordingsDir: () => string; // 지금 녹음 폴더 (부를 때 읽는다)
  inboxDir: () => string | null; // 저장된 받을 폴더
  home: () => string; // 처음 고를 때 여는 자리
  win: () => unknown;
  dialog: Pick<FolderDialog, 'showOpenDialog'>;
  shell: { openPath(p: string): unknown };
  status: () => InboxStatus; // 지켜보기 상태 (바뀌면 inbox-watch가 inbox:statusChanged로 보낸다)
  retry: () => Promise<number>; // 가져오지 못한 파일 다시 시도 (inbox-watch의 retry, 결정 87)
  drive: () => DriveInfo; // Google Drive 데스크톱 앱과 로그인된 계정 (platform.cloudDrive.find)
  // 설정 저장 (화면 저장과 같은 길 — 지켜보기 refresh, 창에 dict:settingsChanged)
  saveSettings: (patch: { inboxDir: string; inboxEnabled: true }) => unknown;
}

// 이어진 링크(/tmp → /private/tmp 같은)까지 풀어 본다. 아직 없는 폴더면 있는 데까지 풀고 나머지를 붙인다
// (한쪽만 풀면 /var/… 와 /private/var/… 처럼 같은 자리가 달라 보인다)
const real = (p: string): string => {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(real(parent), path.basename(abs));
  }
};

/** 두 폴더가 같거나 한쪽이 다른 쪽 안에 있으면 참 */
export function overlaps(a: string, b: string): boolean {
  const x = real(a);
  const y = real(b);
  const inside = (child: string, parent: string) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return x === y || inside(x, y) || inside(y, x);
}

export function registerInbox(ipc: Ipc, ctx: InboxContext): void {
  ipc.handle('inbox:chooseDir', async (): Promise<InboxChoice> => {
    const picked = await ctx.dialog.showOpenDialog(ctx.win(), {
      title: '폰 녹음을 받을 폴더 고르기',
      defaultPath: ctx.inboxDir() ?? ctx.home(),
      buttonLabel: '이 폴더 사용',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const dir = path.resolve(picked.filePaths[0]);
    // 녹음 폴더와 겹치면 처리한 녹음을 옮기거나 회의록을 복사할 때 서로의 파일을 건드리게 된다
    if (overlaps(dir, ctx.recordingsDir())) return { ok: false, reason: 'overlap' };
    return { ok: true, dir };
  });

  ipc.handle('inbox:status', () => ctx.status());

  // 가져오지 못한 파일 중 받을 폴더에 남아 있는 것을 다시 후보로 하고 곧바로 살핀다 → 다시 후보로 한 개수
  ipc.handle('inbox:retry', () => ctx.retry());

  // 부를 때마다 새로 본다 — 화면이 탭을 열 때·창이 다시 앞으로 올 때 부른다 (설치·로그인하고 돌아오면 바로 바뀌게)
  ipc.handle('inbox:drive', () => ctx.drive());

  // 내 드라이브/MeetingRecorder를 만들거나(있으면 그대로) 받을 폴더로 저장하고 지켜보기를 켠다.
  // root는 화면이 보낸 값이라 지금 찾은 계정의 내 드라이브 중 하나일 때만 받는다 — 아무 경로에나 폴더를 만들지 않게
  ipc.handle('inbox:createDriveFolder', (_e, root): DriveFolderResult => {
    const drive = ctx.drive().drives.find((d) => d.root === root);
    if (!drive) throw new Error('Google Drive 폴더를 찾지 못했습니다. Google Drive 앱이 켜져 있는지 확인하세요.');
    const dir = path.join(drive.root, DRIVE_FOLDER_NAME);
    if (overlaps(dir, ctx.recordingsDir())) return { ok: false, reason: 'overlap' };
    let created = false;
    try {
      fs.mkdirSync(dir); // recursive 아님 — 내 드라이브가 있어야 한다
      created = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    if (!fs.statSync(dir).isDirectory()) throw new Error(`내 드라이브에 ${DRIVE_FOLDER_NAME}라는 파일이 있어 폴더를 만들 수 없습니다. 그 파일의 이름을 바꾸거나 다른 폴더를 직접 고르세요.`);
    ctx.saveSettings({ inboxDir: dir, inboxEnabled: true });
    return { ok: true, dir, created };
  });

  // 열기는 녹음 폴더 열기(app:openRecordings)와 같게 — 경로는 화면에서 받지 않고 저장된 값을 연다
  ipc.on('inbox:open', () => {
    const dir = ctx.inboxDir();
    if (dir) ctx.shell.openPath(dir);
  });
}
