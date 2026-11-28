import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as mod from './import-audio.mjs';

const { timeFromName } = mod;
const now = new Date(2026, 10, 6, 20, 0, 0);
const at = (name: string) => {
  const d = timeFromName(name, now);
  if (!d) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

describe('timeFromName (가져온 녹음 파일 이름의 시각)', () => {
  it('녹음 앱들이 짓는 이름', () => {
    expect(at('2026-11-04 오후 4.49.27.m4a')).toBe('2026-11-04 16:49:27');
    expect(at('2026-11-04 오전 12.05.00.m4a')).toBe('2026-11-04 00:05:00');
    expect(at('20261104_164927.m4a')).toBe('2026-11-04 16:49:27');
    expect(at('2026-11-04 16-49-27.wav')).toBe('2026-11-04 16:49:27');
    expect(at('Recording 2026.11.04 09:03:07.mp3')).toBe('2026-11-04 09:03:07');
  });

  // 2026-11-06: 통화 녹음 이름의 전화번호를 날짜로 읽어 112년 폴더가 생기고 목록에 안 나와 "삭제된 녹음"으로 보였다 (번호는 지어낸 것)
  it('통화 녹음: 전화번호 숫자는 건너뛰고 연도 두 자리 시각을 읽는다', () => {
    expect(at('통화 01012345678_261106_174715.m4a')).toBe('2026-11-06 17:47:15');
    expect(at('통화 01099990000_261106_174715.m4a')).toBe('2026-11-06 17:47:15');
    expect(at('Call 821012345678_261106_090000.m4a')).toBe('2026-11-06 09:00:00');
    expect(at('통화 홍길동_261105_235959.m4a')).toBe('2026-11-05 23:59:59');
  });

  it('있을 수 없는 시각이면 읽지 않는다 (파일 수정 시각으로 대신함)', () => {
    expect(at('통화 01012345678.m4a')).toBeNull();
    expect(at('2026-13-04 10-00-00.m4a')).toBeNull();
    expect(at('2026-02-30 10-00-00.m4a')).toBeNull();
    expect(at('2026-11-04 24-00-00.m4a')).toBeNull();
    expect(at('1999-11-04 10-00-00.m4a')).toBeNull();
    expect(at('2027-11-04 10-00-00.m4a')).toBeNull(); // 아직 오지 않은 날
    expect(at('새 녹음 3.m4a')).toBeNull();
  });

  it('어떤 숫자 이름이든 고른 시각은 2000년부터 내일까지, 폴더 이름은 네 자리 연도', () => {
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
    const parts = ['통화 ', '_', '-', ' ', '.', '010', '82', '2026', '26', '11', '06', '17', '47', '15', '99', '00', '오후 ', 'Call '];
    for (let k = 0; k < 5000; k++) {
      const name = Array.from({ length: 2 + rnd(8) }, () => parts[rnd(parts.length)]).join('') + String(rnd(1e8)) + '.m4a';
      const d = timeFromName(name, now);
      if (!d) continue;
      expect(d.getFullYear(), name).toBeGreaterThanOrEqual(2000);
      expect(d.getTime(), name).toBeLessThanOrEqual(now.getTime() + 86400e3);
    }
  });
});

// ── 확인 창에서 고른 회의 날짜로 가져오기 (실제 afconvert 변환) ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-import-test-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
function wav(name: string, sec = 1, mtime?: Date) {
  const rate = 16000;
  const n = rate * sec;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 10) * 3000), 44 + i * 2);
  const f = path.join(tmp, name);
  fs.writeFileSync(f, b);
  if (mtime) fs.utimesSync(f, mtime, mtime);
  return f;
}

describe.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/afconvert'))('가져오기 회의 날짜', () => {
  it('짐작: 파일 이름 → 수정 시각 − 길이 → 지금 (있을 수 없는 수정 시각은 버림)', async () => {
    expect((await mod.guessStart([wav('통화 01012345678_261106_174715.wav')])).source).toBe('name');
    const g = await mod.guessStart([wav('새 녹음.wav', 2, new Date(2026, 9, 3, 10, 0, 2))]);
    expect([g.source, g.at.getHours(), g.at.getMinutes(), g.at.getSeconds()]).toEqual(['mtime', 10, 0, 0]);
    expect((await mod.guessStart([wav('압축 푼 녹음.wav', 1, new Date(1980, 0, 1))])).source).toBe('now');
  });

  it('고른 날짜로 폴더·meta.json을 만든다, 있을 수 없는 날짜면 짐작으로', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'rec-'));
    const dir = await mod.importAudio([wav('a.wav')], root, { startedAt: new Date(2025, 2, 4, 9, 30).toISOString() });
    expect(path.basename(dir)).toBe('2025-03-04_09-30-00_meeting');
    expect(new Date(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')).startedAt).getTime()).toBe(new Date(2025, 2, 4, 9, 30).getTime());
    const dir2 = await mod.importAudio([wav('2026-01-02 10-00-00.wav')], root, { startedAt: '2099-01-01T00:00:00Z' });
    expect(path.basename(dir2)).toBe('2026-01-02_10-00-00_meeting');
  }, 30000);
});

// ── 여러 파일: 이름 순서(숫자는 크기 순)로 이어 붙이고, 표준 44바이트 머리로 다시 쓴다 ──
function tone(name: string, sec: number, level: number) {
  const rate = 16000;
  const n = rate * sec;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(level, 44 + i * 2);
  const f = path.join(tmp, name);
  fs.writeFileSync(f, b);
  return f;
}

describe('가져오기 형식 확인', () => {
  it('모르는 형식이면 파일 이름과 함께 알린다', async () => {
    await expect(mod.describe(['/a/회의.wav', '/a/메모.txt'])).rejects.toThrow('가져올 수 없는 형식입니다: 메모.txt');
    await expect(mod.importAudio(['/a/회의.WAV', '/a/표.xlsx'], tmp)).rejects.toThrow('가져올 수 없는 형식입니다: 표.xlsx');
    await expect(mod.importAudio([], tmp)).rejects.toThrow('가져올 파일이 없습니다');
    expect(mod.EXTS).toContain('.m4a');
  });
});

describe.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/afconvert'))('여러 파일 이어 붙이기', () => {
  it('이름 순서(10이 2 뒤), 표본율 16kHz 유지, 파일별 시작 시각·길이를 meta.imported에', async () => {
    const files = [tone('녹음 10.wav', 1, 3000), tone('녹음 2.wav', 2, -2000)];
    const list = await mod.describe(files);
    expect(list.map((x) => x.name)).toEqual(['녹음 2.wav', '녹음 10.wav']);
    expect(list.map((x) => Math.round(x.durationSec ?? 0))).toEqual([2, 1]);

    const root = fs.mkdtempSync(path.join(tmp, 'join-'));
    const dir = await mod.importAudio(files, root, { startedAt: new Date(2026, 0, 5, 9, 0).toISOString(), notes: '  녹음 전 합의한 것  ', speakers: 3 });
    const b = fs.readFileSync(path.join(dir, 'mic.wav'));
    expect([b.toString('ascii', 0, 4), b.toString('ascii', 36, 40), b.readUInt32LE(24), b.readUInt32LE(40)]).toEqual(['RIFF', 'data', 16000, b.length - 44]);
    expect(b.length - 44).toBe(3 * 16000 * 2);
    // 앞 2초는 '녹음 2'(-2000), 뒤 1초는 '녹음 10'(3000)
    expect([b.readInt16LE(44 + 1000 * 2), b.readInt16LE(44 + (2 * 16000 + 1000) * 2)]).toEqual([-2000, 3000]);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ mode: 'meeting', sampleRate: 16000, bitDepth: 16, files: { mic: { file: 'mic.wav', durationSec: 3 } }, speakers: 3, notes: '녹음 전 합의한 것' });
    expect(meta.imported).toEqual([{ name: '녹음 2.wav', offsetSec: 0, durationSec: 2 }, { name: '녹음 10.wav', offsetSec: 2, durationSec: 1 }]);
    expect(new Date(meta.endedAt).getTime() - new Date(meta.startedAt).getTime()).toBe(3000);
    // 같은 시각으로 또 가져오면 -2를 붙인다
    const again = await mod.importAudio([files[1]!], root, { startedAt: new Date(2026, 0, 5, 9, 0).toISOString() });
    expect(path.basename(again)).toBe('2026-01-05_09-00-00_meeting-2');
  }, 30000);
});

describe.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/afconvert'))('받은 순서대로 이어 붙이기 (keepOrder, 결정 85)', () => {
  it('이름 순서가 아니라 넘긴 순서로 잇고 meta.imported도 그 순서', async () => {
    const files = [tone('나중 이름.wav', 1, 3000), tone('가 먼저.wav', 1, -2000)];
    const root = fs.mkdtempSync(path.join(tmp, 'keep-'));
    const dir = await mod.importAudio(files, root, { startedAt: new Date(2026, 0, 6, 9, 0).toISOString(), keepOrder: true });
    const b = fs.readFileSync(path.join(dir, 'mic.wav'));
    expect([b.readInt16LE(44 + 1000 * 2), b.readInt16LE(44 + (16000 + 1000) * 2)]).toEqual([3000, -2000]);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    expect(meta.imported.map((x: { name: string }) => x.name)).toEqual(['나중 이름.wav', '가 먼저.wav']);
  }, 30000);
});

describe.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/afconvert'))('처음 meta.json에 같이 쓸 키 (meta, 결정 87)', () => {
  it('넘긴 키는 처음 쓰는 meta.json에 함께, 이 파일이 쓰는 키는 바꾸지 않는다. 안 넘기면 예전과 같다', async () => {
    const files = [tone('2026-01-07 09-00-00.wav', 1, 1000)];
    const root = fs.mkdtempSync(path.join(tmp, 'meta-'));
    const inbox = { files: ['2026-01-07 09-00-00.wav'], gapsSec: [], startSource: 'name', hashes: ['ab'] };
    const dir = await mod.importAudio(files, root, { startedAt: new Date(2026, 0, 7, 9, 0).toISOString(), keepOrder: true, meta: { inbox, mode: 'memo' } });
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    expect(meta.inbox).toEqual(inbox);
    expect(meta.mode).toBe('meeting');
    const plain = await mod.importAudio(files, root, { startedAt: new Date(2026, 0, 7, 10, 0).toISOString() });
    const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(plain, 'meta.json'), 'utf8')));
    expect(keys).toEqual(['mode', 'sampleRate', 'bitDepth', 'startedAt', 'endedAt', 'devices', 'files', 'imported']);
  }, 30000);
});
