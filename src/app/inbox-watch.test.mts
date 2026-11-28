// 폰 녹음 받을 폴더 지켜보기 (결정 85) — 임시 폴더·가짜 시계·가짜 가져오기/회의록으로
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nameSpeakers } from '../core/index.mjs';
import { tmpDir } from '../test/ipc.mjs';
import { createKeepAwake } from './keep-awake.mjs';
import { createInboxWatch, DONE_DIR, LEDGER_FILE, MINUTES_DIR, type InboxSettings, type InboxWatch, type InboxWatchContext, type Ledger } from './inbox-watch.mjs';

let root: string;
let inbox: string;
let rec: string;
let userData: string;
let t: number;
let settings: InboxSettings;
let imports: { files: string[]; startedAt: string; keepOrder: boolean }[];
let importFails: string | null;
let minutesRuns: string[];
let durations: Record<string, number | null>;
let intervals: { fn: () => void; ms: number }[];
let cleared: number;
let sent: [string, unknown][];
let w: InboxWatch;

const START = new Date(2026, 10, 28, 18, 0, 0).getTime();

function make(over: Partial<InboxWatchContext> = {}): InboxWatch {
  const ctx: InboxWatchContext = {
    settings: () => settings,
    recordingsDir: () => rec,
    userData: () => userData,
    importAudio: async (files, dir, opts) => {
      imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
      if (importFails) throw new Error(importFails);
      const d = path.join(dir, `meeting-${imports.length}`);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ mode: 'meeting', startedAt: opts.startedAt, speakerNames: { '화자 1': '민수' }, ...opts.meta }));
      return d;
    },
    duration: async (file) => (path.basename(file) in durations ? durations[path.basename(file)]! : 60),
    runMinutes: async (dir) => {
      minutesRuns.push(path.basename(dir));
      fs.writeFileSync(path.join(dir, 'minutes.md'), '# 회의\n화자 1이 일정을 정했다.\n');
      fs.writeFileSync(path.join(dir, 'minutes.json'), JSON.stringify({ status: 'done' }));
    },
    send: (channel, payload) => sent.push([channel, payload]),
    now: () => t,
    timers: {
      setInterval: (fn, ms) => {
        intervals.push({ fn, ms });
        return intervals.length;
      },
      clearInterval: () => {
        cleared++;
      },
    },
    ...over,
  };
  return createInboxWatch(ctx);
}

beforeEach(() => {
  root = tmpDir('mr-inbox-watch-');
  inbox = path.join(root, 'Drive', '폰 녹음');
  rec = path.join(root, 'Recordings');
  userData = path.join(root, 'userData');
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(rec, { recursive: true });
  t = START;
  settings = { inboxDir: inbox, inboxEnabled: true, inboxCopyMinutes: false, minutes: true };
  imports = [];
  importFails = null;
  minutesRuns = [];
  durations = {};
  intervals = [];
  cleared = 0;
  sent = [];
  w = make();
});
afterEach(async () => {
  w.stop();
  await w.settled();
  fs.rmSync(root, { recursive: true, force: true });
});

const put = (name: string, body = name, dir = inbox) => {
  fs.writeFileSync(path.join(dir, name), body);
  return path.join(dir, name);
};
const sha = (body: string) => crypto.createHash('sha256').update(body).digest('hex');
const ls = (dir = inbox) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
const ledger = (): Ledger => JSON.parse(fs.readFileSync(path.join(userData, LEDGER_FILE), 'utf8'));
// 처음 봄 → 60초 뒤 안정 → 3분 조용해진 뒤 처리
async function settle() {
  await w.refresh();
  await w.scan();
  t += 60_000;
  await w.scan();
  t += 120_000;
  await w.scan();
  await w.settled();
}

describe('켜고 끄기', () => {
  it('꺼져 있으면 타이머도 살피기도 없다', async () => {
    settings = { ...settings, inboxEnabled: false };
    put('2026-11-28 10-00-00.m4a');
    await settle();
    t += 10 * 60_000;
    await w.scan();
    expect([intervals.length, imports.length, w.status().state]).toEqual([0, 0, 'off']);
    expect(ls()).toEqual(['2026-11-28 10-00-00.m4a']);
  });

  it('폴더가 없으면(고르지 않음) 꺼진 것으로', async () => {
    settings = { ...settings, inboxDir: null };
    await w.refresh();
    expect([intervals.length, w.status().state]).toEqual([0, 'off']);
  });

  it('켜면 30초마다, 끄면 타이머를 멈추고 꺼짐을 알린다', async () => {
    await w.refresh();
    expect(intervals.map((x) => x.ms)).toEqual([30_000]);
    expect(w.status().state).toBe('watching');
    await w.refresh(); // 바뀐 것이 없으면 타이머를 더 만들지 않는다
    expect(intervals).toHaveLength(1);
    settings = { ...settings, inboxEnabled: false };
    await w.refresh();
    expect([cleared, w.status().state]).toEqual([1, 'off']);
    expect(sent.at(-1)).toEqual(['inbox:statusChanged', expect.objectContaining({ state: 'off' })]);
  });
});

describe('가져오기', () => {
  it('다 내려오고(60초) 묶음이 3분 조용한 뒤 한 번 가져온다', async () => {
    put('2026-11-28 10-00-00.m4a');
    await w.refresh();
    t += 60_000;
    await w.scan();
    expect(imports).toHaveLength(0);
    expect(w.status()).toMatchObject({ state: 'watching', waiting: 1 });
    t += 119_000;
    await w.scan();
    expect(imports).toHaveLength(0);
    t += 1_000;
    await w.scan();
    await w.settled();
    expect(imports).toHaveLength(1);
    t += 10 * 60_000;
    await w.scan();
    expect(imports).toHaveLength(1);
    expect(w.status()).toMatchObject({ state: 'watching', waiting: 0, processed: 1, lastMeetingId: 'meeting-1' });
  });

  it('파일이 자라는 동안은 안정이 아니다 (바뀌면 시계를 다시 잰다)', async () => {
    const f = put('2026-11-28 10-00-00.m4a', 'a');
    await w.refresh();
    t += 170_000;
    await w.scan();
    fs.appendFileSync(f, 'b');
    t += 10_000;
    await w.scan(); // 처음 본 뒤 3분이지만 방금 바뀌었다
    expect(imports).toHaveLength(0);
    t += 180_000;
    await w.scan();
    await w.settled();
    expect(imports).toHaveLength(1);
  });

  it('빈 파일은 가져오지 않는다', async () => {
    put('2026-11-28 10-00-00.m4a', '');
    await settle();
    expect(imports).toHaveLength(0);
    expect(w.status().waiting).toBe(1);
  });

  it('묶음 파일 3개 → 회의 1개: 녹음 시각 순서·시작 시각·meta.inbox·처리됨·기록', async () => {
    // 이름 시각 둘(5분 간격, 각 1분) + 이름에 시각이 없는 것(수정 시각 − 길이 = 10:08)
    put('2026-11-28 10-05-00.m4a');
    put('2026-11-28 10-00-00.m4a');
    const plain = put('새 녹음.m4a');
    fs.utimesSync(plain, new Date(2026, 10, 28, 10, 9), new Date(2026, 10, 28, 10, 9));
    await settle();
    expect(imports).toEqual([{ files: ['2026-11-28 10-00-00.m4a', '2026-11-28 10-05-00.m4a', '새 녹음.m4a'], startedAt: new Date(2026, 10, 28, 10, 0).toISOString(), keepOrder: true }]);
    const meta = JSON.parse(fs.readFileSync(path.join(rec, 'meeting-1', 'meta.json'), 'utf8'));
    expect(meta.inbox).toEqual({
      files: ['2026-11-28 10-00-00.m4a', '2026-11-28 10-05-00.m4a', '새 녹음.m4a'], gapsSec: [240, 120], startSource: 'name',
      hashes: ['2026-11-28 10-00-00.m4a', '2026-11-28 10-05-00.m4a', '새 녹음.m4a'].map(sha), // 파일마다 내용 해시, files와 같은 차례 (결정 87)
    });
    expect(meta.mode).toBe('meeting'); // 원래 키는 그대로
    expect(ls()).toEqual([DONE_DIR]);
    expect(ls(path.join(inbox, DONE_DIR))).toEqual(['2026-11-28 10-00-00.m4a', '2026-11-28 10-05-00.m4a', '새 녹음.m4a']);
    expect(Object.values(ledger().processed).map((x) => [x.name, x.meetingId]).sort()).toEqual([
      ['2026-11-28 10-00-00.m4a', 'meeting-1'], ['2026-11-28 10-05-00.m4a', 'meeting-1'], ['새 녹음.m4a', 'meeting-1'],
    ]);
    expect(minutesRuns).toEqual(['meeting-1']);
  });

  it('멀리 떨어진 녹음은 다른 회의로, 녹음 시각 순서로 처리', async () => {
    put('2026-11-28 15-00-00.m4a');
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports.map((x) => x.files)).toEqual([['2026-11-28 10-00-00.m4a'], ['2026-11-28 15-00-00.m4a']]);
  });

  it('같은 내용을 다시 올리면 가져오지 않고 처리됨으로 옮긴다 (이름이 겹치면 (2))', async () => {
    put('2026-11-28 10-00-00.m4a', '소리');
    await settle();
    put('2026-11-28 10-00-00.m4a', '소리'); // 같은 이름, 같은 내용
    put('녹음 사본.m4a', '소리'); // 다른 이름, 같은 내용
    await settle();
    expect(imports).toHaveLength(1);
    expect(ls()).toEqual([DONE_DIR]);
    expect(ls(path.join(inbox, DONE_DIR))).toEqual(['2026-11-28 10-00-00 (2).m4a', '2026-11-28 10-00-00.m4a', '녹음 사본.m4a']);
    expect(minutesRuns).toEqual(['meeting-1']);
  });

  it('설정 minutes가 꺼져 있으면 가져오기만 한다', async () => {
    settings = { ...settings, minutes: false };
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect([imports.length, minutesRuns.length]).toEqual([1, 0]);
  });

  it('하위 폴더·숨김·임시 이름·다른 형식은 보지 않는다', async () => {
    fs.mkdirSync(path.join(inbox, '다른 폴더'));
    put('2026-11-28 10-00-00.m4a', 'x', path.join(inbox, '다른 폴더'));
    fs.mkdirSync(path.join(inbox, DONE_DIR));
    put('2026-11-28 11-00-00.m4a', 'y', path.join(inbox, DONE_DIR));
    put('.2026-11-28 12-00-00.m4a');
    put('2026-11-28 13-00-00.m4a.part');
    put('~$녹음.m4a');
    put('메모.txt');
    await settle();
    expect(imports).toHaveLength(0);
    expect(w.status().waiting).toBe(0);
  });
});

describe('실패', () => {
  it('가져오기 실패: 옮기지 않고 기록, 같은 파일이면 다시 안 함, 파일이 바뀌면 다시', async () => {
    importFails = '변환하지 못했습니다';
    const f = put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(1);
    expect(ls()).toEqual(['2026-11-28 10-00-00.m4a']);
    expect(Object.values(ledger().failed)).toEqual([expect.objectContaining({ name: '2026-11-28 10-00-00.m4a', error: '변환하지 못했습니다' })]);
    expect(w.status()).toMatchObject({ state: 'watching', failed: [{ name: '2026-11-28 10-00-00.m4a', error: '변환하지 못했습니다' }] });
    t += 10 * 60_000;
    await w.scan();
    expect(imports).toHaveLength(1);
    // 다시 켠 앱(기록을 파일에서 읽음)에서도 다시 하지 않는다
    w.stop();
    w = make();
    await settle();
    expect(imports).toHaveLength(1);
    importFails = null;
    fs.appendFileSync(f, ' 고친 것');
    await settle();
    expect(imports).toHaveLength(2);
    expect(ls()).toEqual([DONE_DIR]);
    expect(w.status().failed).toEqual([]);
  });

  it('길이를 못 읽으면 실패로, 가져오지 않는다', async () => {
    durations['2026-11-28 10-00-00.m4a'] = null;
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(0);
    expect(w.status().failed).toEqual([{ name: '2026-11-28 10-00-00.m4a', error: '녹음 길이를 읽지 못했습니다' }]);
  });

  it('한 묶음이 실패해도 다음 묶음은 계속', async () => {
    let n = 0;
    w = make({
      importAudio: async (files, dir, opts) => {
        imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
        if (n++ === 0) throw new Error('첫 묶음 실패');
        const d = path.join(dir, 'meeting-ok');
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'meta.json'), '{}');
        return d;
      },
    });
    put('2026-11-28 10-00-00.m4a');
    put('2026-11-28 15-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(2);
    expect(ls()).toEqual(['2026-11-28 10-00-00.m4a', DONE_DIR]);
  });

  it('기록을 쓴 뒤에 옮긴다. 옮기기에 실패하면 기록에만 남기고 다시 가져오지 않는다', async () => {
    const seenAtMove: boolean[] = [];
    w = make({
      fs: {
        ...fs,
        renameSync: (from: fs.PathLike, to: fs.PathLike) => {
          const book = JSON.parse(fs.readFileSync(path.join(userData, LEDGER_FILE), 'utf8')) as Ledger;
          seenAtMove.push(Object.values(book.processed).some((x) => x.name === path.basename(String(from))));
          throw Object.assign(new Error('쓸 수 없음'), { code: 'EACCES', to });
        },
      },
    });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(seenAtMove).toEqual([true]);
    expect(Object.values(ledger().processed)[0]).toMatchObject({ meetingId: 'meeting-1', moveError: '쓸 수 없음' });
    t += 10 * 60_000;
    await w.scan();
    expect(imports).toHaveLength(1);
  });

  it('받을 폴더가 없으면 오류, 다시 생기면 이어서', async () => {
    fs.rmSync(inbox, { recursive: true });
    await w.refresh();
    expect(w.status()).toMatchObject({ state: 'error', error: expect.stringContaining('받을 폴더가 없습니다') });
    fs.mkdirSync(inbox, { recursive: true });
    t += 30_000;
    await w.scan();
    expect(w.status().state).toBe('watching');
    expect(w.status().error).toBeUndefined();
  });
});

describe('회의록 복사', () => {
  it('켜져 있으면 끝난 회의록을 화자 이름으로 바꿔 회의록 폴더에', async () => {
    settings = { ...settings, inboxCopyMinutes: true };
    put('2026-11-28 10-00-00.m4a');
    await settle();
    const text = fs.readFileSync(path.join(inbox, MINUTES_DIR, 'meeting-1.md'), 'utf8');
    expect(text).toBe(nameSpeakers('# 회의\n화자 1이 일정을 정했다.\n', { '화자 1': '민수' }, { prose: true }));
    expect(text).toContain('민수');
    expect(text).not.toContain('화자 1');
  });

  it('꺼져 있으면 복사하지 않는다', async () => {
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(fs.existsSync(path.join(inbox, MINUTES_DIR))).toBe(false);
  });

  it('회의록이 done이 아니면 복사하지 않는다', async () => {
    settings = { ...settings, inboxCopyMinutes: true };
    w = make({
      runMinutes: async (dir) => {
        fs.writeFileSync(path.join(dir, 'minutes.json'), JSON.stringify({ status: 'short' }));
      },
    });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(fs.existsSync(path.join(inbox, MINUTES_DIR))).toBe(false);
  });
});

describe('녹음 폴더 바꾸기와', () => {
  it('붙잡은 동안은 새로 가져오지 않고, 놓으면 다음 살피기에', async () => {
    const release = w.hold();
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(0);
    release();
    release(); // 두 번 놓아도 한 번
    await w.scan();
    expect(imports).toHaveLength(1);
  });

  it('가져오는 동안 busy', async () => {
    let during: boolean | null = null;
    w = make({
      importAudio: async (_files, dir) => {
        during = w.busy();
        const d = path.join(dir, 'm');
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'meta.json'), '{}');
        return d;
      },
    });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect([during, w.busy()]).toEqual([true, false]);
    expect(sent.some(([c, s]) => c === 'inbox:statusChanged' && (s as { state: string }).state === 'importing')).toBe(true);
  });
});

describe('가져오는 사이 끄기', () => {
  it('묶음을 가져오는 동안 끄면 다음 묶음은 하지 않고 꺼짐으로 끝난다', async () => {
    w = make({
      importAudio: async (files, dir, opts) => {
        imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
        settings = { ...settings, inboxEnabled: false };
        const d = path.join(dir, `m${imports.length}`);
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'meta.json'), '{}');
        return d;
      },
    });
    put('2026-11-28 10-00-00.m4a');
    put('2026-11-28 15-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(1);
    expect(w.status().state).toBe('off');
  });
});

describe('상태 알림 뒤 onStatus — 가져오는 동안 잠자기 막기 (결정 86)', () => {
  it('알릴 때마다 같은 상태로 부르고, 가져오기 알림 때는 busy, 마친 알림 때는 아님 → keep-awake가 한 번 들고 한 번 놓는다', async () => {
    const seen: [string, boolean][] = [];
    const calls: string[] = [];
    const keep = createKeepAwake({ blocker: { start: () => (calls.push('start'), 1), stop: () => void calls.push('stop') }, working: () => w.busy() });
    w.stop();
    w = make({
      onStatus: (st) => {
        seen.push([st.state, w.busy()]);
        keep.update();
      },
    });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(1);
    expect(seen.length).toBe(sent.filter(([c]) => c === 'inbox:statusChanged').length);
    expect(seen.filter(([state]) => state === 'importing').every(([, busy]) => busy)).toBe(true);
    expect(seen.at(-1)).toEqual(['watching', false]);
    expect(calls).toEqual(['start', 'stop']);
  });
});

describe('가져오기 도중 꺼질 때 같은 회의 두 번 막기 (결정 87)', () => {
  // 회의 폴더(meta.json에 inbox까지)를 만든 뒤, 또는 만들기 전에 앱이 꺼진 것처럼 — 가져오기가 끝나지 않는다
  const dying = (writeMeeting: boolean): InboxWatchContext['importAudio'] => async (files, dir, opts) => {
    imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
    if (writeMeeting) {
      const d = path.join(dir, 'meeting-dead');
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ mode: 'meeting', ...opts.meta }));
    }
    return new Promise<string>(() => {});
  };
  // 끊긴 실행은 그대로 버리고(살피기가 끝나지 않는다) 새로 켠 앱처럼
  async function crashThenRestart(writeMeeting: boolean) {
    put('2026-11-28 10-00-00.m4a');
    put('2026-11-28 10-03-00.m4a');
    const dead = make({ importAudio: dying(writeMeeting) });
    await dead.refresh();
    await dead.scan();
    t += 60_000;
    await dead.scan();
    t += 120_000;
    void dead.scan();
    await expect.poll(() => imports.length).toBe(1);
    dead.stop();
    expect(ledger().pending).toEqual({
      [sha('2026-11-28 10-00-00.m4a')]: expect.objectContaining({ name: '2026-11-28 10-00-00.m4a' }),
      [sha('2026-11-28 10-03-00.m4a')]: expect.objectContaining({ name: '2026-11-28 10-03-00.m4a' }),
    });
    expect(ledger().processed).toEqual({});
    w = make();
    await settle();
  }

  it('가져오기 전에 pending을 쓰고, 마치면 processed로 옮기고 pending을 지운다', async () => {
    const atImport: Ledger[] = [];
    w = make({
      importAudio: async (files, dir, opts) => {
        atImport.push(ledger());
        imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
        const d = path.join(dir, 'meeting-1');
        fs.mkdirSync(d);
        fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ mode: 'meeting', ...opts.meta }));
        return d;
      },
    });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(Object.keys(atImport[0]!.pending)).toEqual([sha('2026-11-28 10-00-00.m4a')]);
    expect(atImport[0]!.processed).toEqual({});
    expect(ledger().pending).toEqual({});
    expect(ledger().processed[sha('2026-11-28 10-00-00.m4a')]).toMatchObject({ meetingId: 'meeting-1' });
  });

  it('가져오기가 실패하면 pending을 지우고 실패로 적는다', async () => {
    importFails = '변환하지 못했습니다';
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(ledger().pending).toEqual({});
    expect(Object.values(ledger().failed)).toHaveLength(1);
  });

  it('회의 폴더를 만든 뒤 꺼졌으면: 다음 살피기가 meta.json의 해시로 그 회의를 찾아 다시 가져오지 않고 처리됨으로, 회의록을 만든다', async () => {
    await crashThenRestart(true);
    expect(imports).toHaveLength(1);
    expect(ls(rec)).toEqual(['meeting-dead']);
    expect(ledger().pending).toEqual({});
    expect(Object.values(ledger().processed).map((x) => [x.name, x.meetingId]).sort()).toEqual([
      ['2026-11-28 10-00-00.m4a', 'meeting-dead'], ['2026-11-28 10-03-00.m4a', 'meeting-dead'],
    ]);
    expect(ls()).toEqual([DONE_DIR]);
    expect(ls(path.join(inbox, DONE_DIR))).toEqual(['2026-11-28 10-00-00.m4a', '2026-11-28 10-03-00.m4a']);
    expect(minutesRuns).toEqual(['meeting-dead']);
  });

  it('찾은 회의에 회의록 상태가 이미 있으면 회의록을 다시 만들지 않는다', async () => {
    put('2026-11-28 10-00-00.m4a');
    const dead = make({ importAudio: async (files, dir, opts) => {
      imports.push({ files: files.map((f) => path.basename(f)), startedAt: opts.startedAt, keepOrder: opts.keepOrder });
      const d = path.join(dir, 'meeting-dead');
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify({ mode: 'meeting', ...opts.meta }));
      fs.writeFileSync(path.join(d, 'minutes.json'), JSON.stringify({ status: 'queued' }));
      return new Promise<string>(() => {});
    } });
    await dead.refresh();
    await dead.scan();
    t += 60_000;
    await dead.scan();
    t += 120_000;
    void dead.scan();
    await expect.poll(() => imports.length).toBe(1);
    dead.stop();
    w = make();
    await settle();
    expect([imports.length, minutesRuns.length]).toEqual([1, 0]);
    expect(ls()).toEqual([DONE_DIR]);
  });

  it('회의 폴더를 만들기 전에 꺼졌으면: pending을 지우고 보통처럼 다시 가져온다', async () => {
    await crashThenRestart(false);
    expect(imports.map((x) => x.files)).toEqual([
      ['2026-11-28 10-00-00.m4a', '2026-11-28 10-03-00.m4a'], ['2026-11-28 10-00-00.m4a', '2026-11-28 10-03-00.m4a'],
    ]);
    expect(ls(rec)).toEqual(['meeting-2']);
    expect(ledger().pending).toEqual({});
    expect(minutesRuns).toEqual(['meeting-2']);
  });

  it('pending이 없으면 녹음 폴더를 읽지 않는다', async () => {
    const reads: string[] = [];
    w = make({ fs: { ...fs, readdirSync: ((p: fs.PathLike, o?: unknown) => {
      reads.push(String(p));
      return (fs.readdirSync as (p: fs.PathLike, o?: unknown) => unknown)(p, o);
    }) as typeof fs.readdirSync } });
    put('2026-11-28 10-00-00.m4a');
    await settle();
    t += 10 * 60_000;
    await w.scan();
    expect(imports).toHaveLength(1);
    expect(reads.filter((p) => p === rec)).toEqual([]);
  });
});

describe('가져오지 못한 파일 다시 시도 (inbox:retry, 결정 87)', () => {
  it('받을 폴더에 그대로 남은 실패만 지우고 바로 살펴 가져온다 (다시 3분을 기다리지 않는다)', async () => {
    importFails = '변환하지 못했습니다';
    put('2026-11-28 10-00-00.m4a');
    const gone = put('2026-11-28 15-00-00.m4a');
    await settle();
    expect(w.status().failed).toHaveLength(2);
    fs.rmSync(gone); // 사용자가 지운 파일은 기록에만 남아 있다
    importFails = null;
    expect(await w.retry()).toBe(1);
    await w.settled();
    expect(imports.map((x) => x.files)).toEqual([['2026-11-28 10-00-00.m4a'], ['2026-11-28 15-00-00.m4a'], ['2026-11-28 10-00-00.m4a']]);
    expect(ls()).toEqual([DONE_DIR]);
    expect(w.status().failed).toEqual([]);
    expect(Object.values(ledger().failed).map((x) => x.name)).toEqual(['2026-11-28 15-00-00.m4a']);
  });

  it('바뀐 파일의 옛 실패는 지우지 않는다(이미 다시 후보), 실패가 없으면 0이고 살피지 않는다', async () => {
    importFails = '변환하지 못했습니다';
    const f = put('2026-11-28 10-00-00.m4a');
    await settle();
    fs.appendFileSync(f, ' 고친 것');
    expect(await w.retry()).toBe(0);
    expect(Object.values(ledger().failed)).toHaveLength(1);
  });

  it('길이를 못 읽은 파일은 길이를 다시 읽는다', async () => {
    durations['2026-11-28 10-00-00.m4a'] = null;
    put('2026-11-28 10-00-00.m4a');
    await settle();
    expect(imports).toHaveLength(0);
    durations['2026-11-28 10-00-00.m4a'] = 60;
    expect(await w.retry()).toBe(1);
    await w.settled();
    expect(imports).toHaveLength(1);
    expect(w.status().failed).toEqual([]);
  });

  it('지켜보기가 꺼져 있으면 0', async () => {
    settings = { ...settings, inboxEnabled: false };
    expect(await w.retry()).toBe(0);
  });
});
