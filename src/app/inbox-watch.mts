// ── 폰 녹음 받을 폴더 지켜보기: 다 내려온 녹음을 묶어 회의로 가져오고, 원본은 '처리됨'으로 (결정 85) ─────────────
// 설정 inboxEnabled && inboxDir이면 받을 폴더 바로 아래를 30초마다 살핀다(fs.watch가 아니라 살피기 — Drive 앱이 쓰는 방식과
// 상관없이, 잠자고 깨어난 뒤에도 같게). 묶기 규칙은 src/meeting/inbox.mts. 한 번에 묶음 하나씩, 녹음 시각 순으로:
// sha256 → 이미 가져온 것은 옮기기만 → importAudio(녹음 시각 순서 그대로) → meta.json에 inbox → 기록(userData) → '처리됨'으로 옮기기
// → 설정 minutes가 켜져 있으면 회의록 → inboxCopyMinutes면 끝난 회의록을 받을 폴더 '회의록'에.
// 기록을 옮기기보다 먼저 쓴다 — 옮기다 끊겨도 다시 가져오지 않게. 가져오기에 실패한 파일은 옮기지 않고, 같은 크기·수정 시각이면
// 다시 시도하지 않는다(파일이 바뀌면 다시 후보).
// 폴더·시계·타이머·가져오기·회의록·설정은 받는다 — 시험은 임시 폴더와 가짜 시계로.
import nodeFs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import * as core from '../core/index.mjs';
import type { SpeakerNames } from '../core/index.mjs';
import { INBOX_TIMING, describeGroup, isCandidateName, planGroups, type InboxFile, type InboxGroup, type InboxTiming } from '../meeting/inbox.mjs';

export const DONE_DIR = '처리됨';
export const MINUTES_DIR = '회의록';
export const LEDGER_FILE = 'inbox-ledger.json';

export interface InboxSettings {
  inboxDir?: string | null;
  inboxEnabled?: boolean;
  inboxCopyMinutes?: boolean;
  minutes?: boolean; // 끝나면 회의록 만들기
}

export interface InboxStatus {
  state: 'off' | 'watching' | 'importing' | 'error';
  lastScanAt: string | null;
  waiting: number; // 아직 다 내려오지 않았거나 묶음이 조용해지기를 기다리는 파일
  processed: number; // 이번 실행에서 처리한(가져왔거나 이미 가져와 옮기기만 한) 파일
  lastMeetingId?: string;
  error?: string;
  failed: { name: string; error: string }[]; // 받을 폴더에 남아 있는, 가져오지 못한 파일
}

export interface Ledger {
  version: 1;
  processed: Record<string, { name: string; meetingId: string | null; at: string; moveError?: string }>; // sha256 → 가져온 회의
  failed: Record<string, { name: string; error: string; at: string }>; // '이름|크기|수정 시각' → 이유
}

type Fs = Pick<typeof nodeFs, 'readdirSync' | 'statSync' | 'renameSync' | 'mkdirSync' | 'existsSync' | 'readFileSync' | 'createReadStream'>;

export interface InboxWatchContext {
  settings: () => InboxSettings;
  recordingsDir: () => string;
  userData: () => string; // 기록(inbox-ledger.json)을 두는 곳
  importAudio: (files: string[], recordingsDir: string, opts: { startedAt: string; keepOrder: true }) => Promise<string>;
  duration: (file: string) => Promise<number | null>; // 녹음 길이 (초)
  runMinutes: (dir: string, speakers: number | null) => Promise<void>;
  send: (channel: string, payload?: unknown) => void; // 메인 창으로
  onStatus?: (s: InboxStatus) => void; // 상태가 바뀐 뒤 (처리하는 동안 잠자기 막기, 결정 86)
  log?: (...args: unknown[]) => void;
  now?: () => number;
  timers?: { setInterval: (fn: () => void, ms: number) => unknown; clearInterval: (t: unknown) => void };
  fs?: Fs;
  timing?: Partial<InboxTiming>;
}

export interface InboxWatch {
  refresh(): Promise<void>; // 설정이 바뀐 뒤: 켜기·끄기·폴더 바꾸기
  stop(): void; // 앱을 끝낼 때
  scan(): Promise<void>; // 한 번 살피기 (도는 중이면 그 약속)
  status(): InboxStatus;
  busy(): boolean; // 가져오는 중
  hold(): () => void; // 녹음 폴더를 바꾸는 동안 새로 가져오지 않게 (돌려받은 함수로 푼다)
  settled(): Promise<void>; // 시험용: 회의록을 기다렸다 복사하는 일까지
}

const failKey = (name: string, size: number, mtimeMs: number) => `${name}|${size}|${mtimeMs}`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createInboxWatch(ctx: InboxWatchContext): InboxWatch {
  const fs: Fs = ctx.fs ?? nodeFs;
  const now = ctx.now ?? Date.now;
  const timers = ctx.timers ?? { setInterval: (fn: () => void, ms: number) => setInterval(fn, ms), clearInterval: (t: unknown) => clearInterval(t as ReturnType<typeof setInterval>) };
  const timing: InboxTiming = { ...INBOX_TIMING, ...ctx.timing };
  const log = ctx.log ?? (() => {});

  let timer: unknown = null;
  let watchingDir: string | null = null;
  let scanning: Promise<void> | null = null;
  let importing = false;
  let holds = 0;
  let stopped = false;
  let ledger: Ledger | null = null;
  const seen = new Map<string, { size: number; mtimeMs: number; since: number }>(); // 경로 → 처음 본 (크기, 수정 시각)과 그때
  const durations = new Map<string, { key: string; sec: number | null }>(); // 경로 → (이름|크기|수정 시각)일 때 읽은 길이
  const follow = new Set<Promise<void>>();
  let status: InboxStatus = { state: 'off', lastScanAt: null, waiting: 0, processed: 0, failed: [] };

  function setStatus(patch: Partial<InboxStatus>): void {
    const next = { ...status, ...patch };
    if (next.state !== 'error') delete next.error;
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    ctx.send('inbox:statusChanged', status);
    ctx.onStatus?.(status);
  }

  const activeDir = (): string | null => {
    const s = ctx.settings();
    return s.inboxEnabled && s.inboxDir ? s.inboxDir : null;
  };

  // ── 기록 (앱 데이터 폴더 — 받을 폴더는 Drive라 남이 볼 수 있다) ──
  const ledgerPath = () => path.join(ctx.userData(), LEDGER_FILE);
  function loadLedger(): Ledger {
    if (ledger) return ledger;
    let read: Partial<Ledger> | null = null;
    try {
      read = JSON.parse(String(fs.readFileSync(ledgerPath(), 'utf8')));
    } catch {}
    const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    ledger = { version: 1, processed: obj(read?.processed) as Ledger['processed'], failed: obj(read?.failed) as Ledger['failed'] };
    return ledger;
  }
  function saveLedger(): void {
    fs.mkdirSync(ctx.userData(), { recursive: true });
    core.writeJsonAtomic(ledgerPath(), loadLedger());
  }

  function sha256(file: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file)
        .on('data', (b) => h.update(b))
        .on('error', reject)
        .on('end', () => resolve(h.digest('hex')));
    });
  }

  // '처리됨'으로 옮기기. 이름이 겹치면 ' (2)'를 붙인다
  function moveDone(dir: string, file: string): void {
    const done = path.join(dir, DONE_DIR);
    fs.mkdirSync(done, { recursive: true });
    const ext = path.extname(file);
    const base = path.basename(file, ext);
    let to = path.join(done, base + ext);
    for (let n = 2; fs.existsSync(to); n++) to = path.join(done, `${base} (${n})${ext}`);
    fs.renameSync(file, to);
  }

  function addInboxMeta(meetingDir: string, info: { files: string[]; gapsSec: number[]; startSource: string }): void {
    const file = path.join(meetingDir, 'meta.json');
    const meta = JSON.parse(String(fs.readFileSync(file, 'utf8')));
    core.writeJsonAtomic(file, { ...meta, inbox: info });
  }

  // 끝난 회의록을 받을 폴더 '회의록'에 (화자 이름을 바꾼 글, 회의 페이지와 같게). 그사이 끄거나 폴더를 바꿨으면 하지 않는다
  function copyMinutes(meetingDir: string, fromDir: string): void {
    const s = ctx.settings();
    if (!(s.inboxEnabled && s.inboxCopyMinutes && s.inboxDir === fromDir)) return;
    const readJson = (f: string) => {
      try {
        return JSON.parse(String(fs.readFileSync(path.join(meetingDir, f), 'utf8')));
      } catch {
        return null;
      }
    };
    if (readJson('minutes.json')?.status !== 'done') return;
    let md: string;
    try {
      md = String(fs.readFileSync(path.join(meetingDir, 'minutes.md'), 'utf8'));
    } catch {
      return;
    }
    const names = readJson('meta.json')?.speakerNames as SpeakerNames | undefined;
    const out = path.join(fromDir, MINUTES_DIR);
    fs.mkdirSync(out, { recursive: true });
    core.writeFileAtomic(path.join(out, `${path.basename(meetingDir)}.md`), core.nameSpeakers(md, names, { prose: true }));
  }

  async function processGroup(dir: string, group: InboxGroup): Promise<{ name: string; error: string }[]> {
    const book = loadLedger();
    const at = new Date(now()).toISOString();
    importing = true;
    setStatus({ state: 'importing' });
    try {
      // 1. 이미 가져온 파일(같은 내용을 다시 올림)은 가져오지 않고 옮기기만. 묶음 안에서 같은 내용이 둘이면 앞의 것만
      const fresh: typeof group.files = [];
      const hashes = new Map<string, string>();
      const again: string[] = [];
      for (const f of group.files) {
        const h = await sha256(f.path);
        hashes.set(f.path, h);
        if (book.processed[h] || fresh.some((x) => hashes.get(x.path) === h)) again.push(f.path);
        else fresh.push(f);
      }
      let meetingId: string | null = null;
      let meetingDir: string | null = null;
      if (fresh.length) {
        const info = describeGroup(fresh);
        // 2. 녹음 시각 순서 그대로 이어 붙인다
        meetingDir = await ctx.importAudio(fresh.map((f) => f.path), ctx.recordingsDir(), { startedAt: info.startedAt.toISOString(), keepOrder: true });
        meetingId = path.basename(meetingDir);
        // 3. 어디서 왔는지 (없어도 회의는 쓸 수 있다)
        try {
          addInboxMeta(meetingDir, { files: fresh.map((f) => f.name), gapsSec: info.gapsSec, startSource: info.startSource });
        } catch (err) {
          log('inbox: meta.json에 inbox를 적지 못함', message(err));
        }
        // 4. 기록을 먼저
        for (const f of fresh) book.processed[hashes.get(f.path)!] = { name: f.name, meetingId, at };
        saveLedger();
      }
      // 5. 옮기기. 실패하면 기록에만 (기록이 있어 다시 가져오지 않는다)
      let moveFailed = false;
      for (const f of group.files) {
        try {
          moveDone(dir, f.path);
        } catch (err) {
          moveFailed = true;
          const entry = book.processed[hashes.get(f.path)!];
          if (entry) entry.moveError = message(err);
        }
      }
      if (moveFailed) saveLedger();
      setStatus({ processed: status.processed + group.files.length, ...(meetingId ? { lastMeetingId: meetingId } : {}) });
      // 6·7. 회의록 (줄은 회의록 실행이 세운다 — 기다리지 않고 다음 묶음으로)
      if (meetingDir && ctx.settings().minutes !== false) {
        const d = meetingDir;
        const p = ctx
          .runMinutes(d, null)
          .then(() => copyMinutes(d, dir))
          .catch((err) => log('inbox: 회의록·복사 실패', message(err)))
          .finally(() => follow.delete(p));
        follow.add(p);
      }
      return [];
    } catch (err) {
      // 가져오기 실패: 옮기지 않고, 같은 크기·수정 시각이면 다시 시도하지 않는다
      const error = message(err);
      log('inbox: 가져오기 실패', error);
      for (const f of group.files) book.failed[failKey(f.name, f.size, f.mtimeMs)] = { name: f.name, error, at };
      try {
        saveLedger();
      } catch {}
      return group.files.map((f) => ({ name: f.name, error }));
    } finally {
      importing = false;
    }
  }

  async function scanOnce(): Promise<void> {
    const dir = activeDir();
    if (!dir || stopped) return;
    const t = now();
    const lastScanAt = new Date(t).toISOString();
    let entries: nodeFs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      setStatus({ state: 'error', lastScanAt, waiting: 0, error: code === 'ENOENT' ? '받을 폴더가 없습니다. 폴더가 옮겨졌거나 Google Drive가 꺼져 있는지 확인하세요.' : `받을 폴더를 읽지 못했습니다 (${code ?? message(err)})` });
      return;
    }
    const book = loadLedger();
    const files: InboxFile[] = [];
    const failed: InboxStatus['failed'] = [];
    const present = new Set<string>();
    for (const e of entries) {
      if (!e.isFile() || !isCandidateName(e.name)) continue; // 하위 폴더('처리됨'·'회의록' 포함)·숨김·임시 파일은 보지 않는다
      const p = path.join(dir, e.name);
      let st: nodeFs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        continue;
      }
      present.add(p);
      const key = failKey(e.name, st.size, st.mtimeMs);
      const bad = book.failed[key];
      if (bad) {
        failed.push({ name: e.name, error: bad.error });
        continue;
      }
      let s = seen.get(p);
      if (!s || s.size !== st.size || s.mtimeMs !== st.mtimeMs) seen.set(p, (s = { size: st.size, mtimeMs: st.mtimeMs, since: t }));
      const stable = st.size > 0 && t - s.since >= timing.stableMs;
      let durationSec: number | null = null;
      if (stable) {
        let d = durations.get(p);
        if (d?.key !== key) durations.set(p, (d = { key, sec: await ctx.duration(p).catch(() => null) }));
        durationSec = d.sec;
        if (!durationSec || durationSec <= 0) {
          const error = '녹음 길이를 읽지 못했습니다';
          book.failed[key] = { name: e.name, error, at: lastScanAt };
          try {
            saveLedger();
          } catch {}
          failed.push({ name: e.name, error });
          continue;
        }
      }
      files.push({ path: p, name: e.name, size: st.size, mtimeMs: st.mtimeMs, stable, changedAt: s.since, durationSec });
    }
    for (const p of seen.keys()) if (!present.has(p)) seen.delete(p);
    for (const p of durations.keys()) if (!present.has(p)) durations.delete(p);

    const groups = planGroups(files, t, timing);
    let waiting = groups.filter((g) => !g.ready).reduce((n, g) => n + g.files.length, 0);
    setStatus({ state: 'watching', lastScanAt, waiting, failed: [...failed] });
    for (const g of groups.filter((x) => x.ready)) {
      if (stopped || holds || activeDir() !== dir) {
        waiting += g.files.length; // 녹음 폴더를 바꾸는 중·꺼짐: 다음에
        continue;
      }
      failed.push(...(await processGroup(dir, g)));
    }
    if (activeDir() === dir && !stopped) setStatus({ state: 'watching', waiting, failed });
    else if (!activeDir()) setStatus({ state: 'off', waiting: 0, failed: [] }); // 가져오는 사이 껐으면
  }

  function scan(): Promise<void> {
    scanning ??= scanOnce()
      .catch((err) => {
        log('inbox: 살피기 실패', message(err));
        setStatus({ state: 'error', error: message(err) });
      })
      .finally(() => {
        scanning = null;
      });
    return scanning;
  }

  async function refresh(): Promise<void> {
    const dir = stopped ? null : activeDir();
    if (dir !== watchingDir) {
      seen.clear();
      durations.clear();
    }
    const changed = dir !== watchingDir || !timer;
    watchingDir = dir;
    if (!dir) {
      if (timer) timers.clearInterval(timer);
      timer = null;
      setStatus({ state: 'off', waiting: 0, failed: [] });
      return;
    }
    timer ??= timers.setInterval(() => void scan(), timing.scanMs);
    if (!changed) return;
    if (scanning) await scanning; // 앞 폴더를 살피던 중이면 끝난 뒤 새로
    await scan();
  }

  return {
    refresh,
    stop: () => {
      stopped = true;
      if (timer) timers.clearInterval(timer);
      timer = null;
    },
    scan,
    status: () => status,
    busy: () => importing,
    hold: () => {
      holds++;
      let released = false;
      return () => {
        if (!released) holds--;
        released = true;
      };
    },
    settled: async () => {
      while (scanning || follow.size) await Promise.all([scanning, ...follow]);
    },
  };
}
