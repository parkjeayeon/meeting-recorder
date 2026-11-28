// 설정 › 폰 녹음: 받을 폴더 고르기·열기 (inbox:chooseDir·inbox:open, 결정 84), Drive 찾기·폴더 만들기 (inbox:drive·inbox:createDriveFolder, 결정 86) — 임시 폴더로
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeIpc, tmpDir, type FakeIpc } from '../test/ipc.mjs';
import type { DriveInfo } from '../platform/index.mjs';
import { DRIVE_FOLDER_NAME, overlaps, registerInbox, type InboxContext } from './inbox.mjs';

let root: string;
let ipc: FakeIpc;
let calls: unknown[];
let answers: { canceled: boolean; filePaths: string[] }[];
let inbox: string | null;
let rec: string;
let drive: DriveInfo;
let saved: unknown[];
const WIN = { name: '메인 창' };

beforeEach(() => {
  root = tmpDir('mr-inbox-');
  rec = path.join(root, 'Documents', 'MeetingRecorder');
  fs.mkdirSync(rec, { recursive: true });
  fs.mkdirSync(path.join(root, 'Drive', '녹음'), { recursive: true });
  calls = [];
  answers = [];
  inbox = null;
  saved = [];
  // 가짜 Google Drive: 임시 폴더 안의 '내 드라이브' 둘 (실제 ~/Library/CloudStorage는 건드리지 않는다)
  drive = { installed: true, drives: ['home', 'work'].map((a) => ({ account: `${a}@example.com`, root: path.join(root, `GoogleDrive-${a}@example.com`, '내 드라이브') })) };
  for (const d of drive.drives) fs.mkdirSync(d.root, { recursive: true });
  ipc = fakeIpc();
  const ctx: InboxContext = {
    recordingsDir: () => rec,
    inboxDir: () => inbox,
    home: () => root,
    win: () => WIN,
    dialog: {
      showOpenDialog: async (win, opts) => {
        calls.push(['showOpenDialog', win, opts.defaultPath, opts.properties]);
        return answers.shift()!;
      },
    },
    shell: { openPath: (p) => calls.push(['openPath', p]) },
    status: () => ({ state: 'watching', lastScanAt: null, waiting: 2, processed: 0, failed: [] }),
    retry: async () => {
      calls.push(['retry']);
      return 1;
    },
    drive: () => drive,
    saveSettings: (patch) => void saved.push(patch),
  };
  registerInbox(ipc, ctx);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const pick = (dir: string | null) => answers.push(dir ? { canceled: false, filePaths: [dir] } : { canceled: true, filePaths: [] });

describe('overlaps', () => {
  it('같거나 한쪽이 다른 쪽 안이면 겹침, 이름 앞부분만 같은 옆 폴더는 겹치지 않음', () => {
    expect(overlaps(rec, rec)).toBe(true);
    expect(overlaps(rec + path.sep, rec)).toBe(true);
    expect(overlaps(path.join(rec, '폰'), rec)).toBe(true);
    expect(overlaps(path.join(root, 'Documents'), rec)).toBe(true);
    expect(overlaps(root, rec)).toBe(true);
    expect(overlaps(rec + '-폰', rec)).toBe(false);
    expect(overlaps(path.join(root, 'Drive', '녹음'), rec)).toBe(false);
  });

  it('이어진 링크를 풀어 본다 — 링크로 가리킨 녹음 폴더도 겹침', () => {
    const link = path.join(root, '바로가기');
    fs.symlinkSync(rec, link);
    expect(overlaps(link, rec)).toBe(true);
    expect(overlaps(path.join(link, '안'), rec)).toBe(true);
  });
});

describe('inbox:chooseDir', () => {
  it('받는 채널은 고르기·열기·지켜보기 상태·다시 시도·Drive 찾기·폴더 만들기', async () => {
    expect(ipc.channels()).toEqual(['handle inbox:chooseDir', 'handle inbox:createDriveFolder', 'handle inbox:drive', 'handle inbox:retry', 'handle inbox:status', 'on inbox:open']);
    expect(await ipc.invoke('inbox:status')).toMatchObject({ state: 'watching', waiting: 2 });
    expect(await ipc.invoke('inbox:retry')).toBe(1); // 지켜보기의 retry에 맡기고 그 개수를 돌려준다
    expect(calls).toEqual([['retry']]);
  });

  it('폴더만 고르고 새 폴더를 만들 수 있게 연다 — 처음은 홈, 고른 적이 있으면 그 폴더에서', async () => {
    pick(null);
    expect(await ipc.invoke('inbox:chooseDir')).toBeNull();
    inbox = path.join(root, 'Drive', '녹음');
    pick(null);
    await ipc.invoke('inbox:chooseDir');
    expect(calls).toEqual([
      ['showOpenDialog', WIN, root, ['openDirectory', 'createDirectory']],
      ['showOpenDialog', WIN, inbox, ['openDirectory', 'createDirectory']],
    ]);
  });

  it('겹치지 않는 폴더는 그 경로를 돌려준다 (저장은 화면이 설정 저장으로)', async () => {
    const dir = path.join(root, 'Drive', '녹음');
    pick(dir);
    expect(await ipc.invoke('inbox:chooseDir')).toEqual({ ok: true, dir });
  });

  it('녹음 폴더와 같거나·그 안이거나·그것을 품은 폴더는 overlap', async () => {
    for (const dir of [rec, path.join(rec, '2026-01-01_09-00-00_meeting'), path.join(root, 'Documents')]) {
      pick(dir);
      expect(await ipc.invoke('inbox:chooseDir')).toEqual({ ok: false, reason: 'overlap' });
    }
  });
});

describe('inbox:open', () => {
  it('저장된 받을 폴더만 연다 — 없으면 아무것도 하지 않는다', () => {
    ipc.send('inbox:open');
    expect(calls).toEqual([]);
    inbox = path.join(root, 'Drive', '녹음');
    ipc.send('inbox:open');
    expect(calls).toEqual([['openPath', inbox]]);
  });
});

describe('inbox:drive (결정 86)', () => {
  it('부를 때마다 새로 본다', async () => {
    expect(await ipc.invoke('inbox:drive')).toEqual(drive);
    drive = { installed: false, drives: [] };
    expect(await ipc.invoke('inbox:drive')).toEqual({ installed: false, drives: [] });
  });
});

describe('inbox:createDriveFolder (결정 86)', () => {
  const target = (n: number) => path.join(drive.drives[n]!.root, DRIVE_FOLDER_NAME);

  it('이름은 띄어쓰기 없는 MeetingRecorder', () => {
    expect(DRIVE_FOLDER_NAME).toBe('MeetingRecorder');
  });

  it('없으면 만들고(created true) 받을 폴더로 저장하며 지켜보기를 켠다 — 고른 계정의 내 드라이브에', async () => {
    expect(await ipc.invoke('inbox:createDriveFolder', drive.drives[1]!.root)).toEqual({ ok: true, dir: target(1), created: true });
    expect(fs.statSync(target(1)).isDirectory()).toBe(true);
    expect(fs.existsSync(target(0))).toBe(false);
    expect(saved).toEqual([{ inboxDir: target(1), inboxEnabled: true }]);
  });

  it('이미 있으면 그대로 쓴다(created false, 안의 파일도 그대로)', async () => {
    fs.mkdirSync(target(0));
    fs.writeFileSync(path.join(target(0), '새 녹음.m4a'), 'x');
    expect(await ipc.invoke('inbox:createDriveFolder', drive.drives[0]!.root)).toEqual({ ok: true, dir: target(0), created: false });
    expect(fs.readdirSync(target(0))).toEqual(['새 녹음.m4a']);
    expect(saved).toEqual([{ inboxDir: target(0), inboxEnabled: true }]);
  });

  it('지금 찾은 내 드라이브가 아닌 경로는 받지 않는다 — 폴더도 만들지 않고 저장도 않는다', async () => {
    const other = path.join(root, 'Drive');
    for (const bad of [other, path.join(drive.drives[0]!.root, '하위'), `${drive.drives[0]!.root}/`, null, 42, undefined]) {
      await expect(ipc.invoke('inbox:createDriveFolder', bad)).rejects.toThrow('Google Drive 폴더를 찾지 못했습니다');
    }
    expect(fs.existsSync(path.join(other, DRIVE_FOLDER_NAME))).toBe(false);
    // 로그아웃해 목록에서 빠진 계정도
    const gone = drive.drives[1]!.root;
    drive = { installed: true, drives: [drive.drives[0]!] };
    await expect(ipc.invoke('inbox:createDriveFolder', gone)).rejects.toThrow('Google Drive 폴더를 찾지 못했습니다');
    expect(fs.existsSync(path.join(gone, DRIVE_FOLDER_NAME))).toBe(false);
    expect(saved).toEqual([]);
  });

  it('같은 이름의 파일이 있으면 오류, 저장하지 않는다', async () => {
    fs.writeFileSync(target(0), '');
    await expect(ipc.invoke('inbox:createDriveFolder', drive.drives[0]!.root)).rejects.toThrow('MeetingRecorder라는 파일이 있어');
    expect(saved).toEqual([]);
  });

  it('내 드라이브가 사라졌으면(앱을 끄는 중) 만들지 않고 오류 — recursive로 만들지 않는다', async () => {
    fs.rmSync(drive.drives[0]!.root, { recursive: true });
    await expect(ipc.invoke('inbox:createDriveFolder', drive.drives[0]!.root)).rejects.toThrow(/ENOENT/);
    expect(fs.existsSync(drive.drives[0]!.root)).toBe(false);
    expect(saved).toEqual([]);
  });

  it('녹음 폴더와 겹치면 만들지도 저장하지도 않고 overlap', async () => {
    rec = target(0);
    expect(await ipc.invoke('inbox:createDriveFolder', drive.drives[0]!.root)).toEqual({ ok: false, reason: 'overlap' });
    rec = drive.drives[0]!.root; // 녹음 폴더가 내 드라이브 자체
    expect(await ipc.invoke('inbox:createDriveFolder', drive.drives[0]!.root)).toEqual({ ok: false, reason: 'overlap' });
    expect(fs.existsSync(target(0))).toBe(false);
    expect(saved).toEqual([]);
  });
});
