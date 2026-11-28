// 녹음 파일 가져오기: 다른 앱에서 녹음한 파일을 회의 폴더(mic.wav + meta.json)로 만든다. 여러 개면 이름 순서대로 이어 붙인다.
// macOS 기본 변환기(afconvert)로 16비트 모노 WAV로 바꾼다. 16kHz 이하 녹음은 16kHz, 그 밖은 48kHz로 맞춘다
// (회의록이 정수 배로 묶어 16kHz로 줄이므로 44.1kHz 같은 값은 쓰지 않는다).
// Apple이 쓴 WAV는 'FLLR' 같은 덩어리가 붙어 소리 데이터가 44바이트 뒤에서 시작하지 않는다. 회의록 파이프라인은 44바이트 헤더를
// 가정하므로 data 덩어리만 꺼내 표준 헤더로 다시 쓴다. 원본 파일은 읽기만 한다.
// 본체(src/app/meeting.mts)가 불러 쓴다 (결정 70).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sandbox from '../core/sandbox.mjs';
import { writeJsonAtomic } from '../core/write.mjs'; // 파일 쓰기는 끊겨도 깨지지 않게 (결정 45)
import { platform } from '../platform/index.mjs'; // 소리 변환·정보 명령 (macOS afconvert·afinfo, 결정 78)

export const EXTS = ['.wav', '.m4a', '.mp3', '.aac', '.caf', '.aif', '.aiff', '.flac', '.mp4', '.mov', '.3gp'];

function run(cmd: string, args: string[], { write = [] as string[] } = {}): Promise<string> {
  const [bin, argv] = sandbox.wrap(cmd, args, { write, network: 'none' });
  return new Promise((resolve, reject) => {
    execFile(bin, argv, { timeout: 30 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(stdout)));
  });
}

async function probe(file: string): Promise<{ rate: number | null; durationSec: number | null }> {
  const out = await run(...platform.audio.info(file)).catch(() => '');
  return { rate: Number(/Data format:.*?(\d+) Hz/.exec(out)?.[1]) || null, durationSec: Number(/estimated duration: ([\d.]+)/.exec(out)?.[1]) || null };
}
const sampleRate = async (file: string): Promise<number | null> => (await probe(file)).rate;

// 이어 붙일 순서: 이름 순서 (녹음 앱은 보통 시각을 넣어 이름을 짓는다)
const sortFiles = (files: string[]): string[] => [...files].sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'ko', { numeric: true }));

// 가져오기 확인 창에 보여 줄 목록 (순서·길이). 형식이 맞지 않으면 여기서 알린다
export async function describe(files: string[]): Promise<{ path: string; name: string; durationSec: number | null }[]> {
  const bad = files.find((f) => !EXTS.includes(path.extname(f).toLowerCase()));
  if (bad) throw new Error(`가져올 수 없는 형식입니다: ${path.basename(bad)}`);
  return Promise.all(sortFiles(files).map(async (f) => ({ path: f, name: path.basename(f), durationSec: (await probe(f)).durationSec })));
}

// 녹음 시각 짐작 (가져오기 확인 창에 미리 채운다, 사용자가 고칠 수 있다): 첫 파일 이름의 시각 → 첫 파일 수정 시각(녹음이 끝난 때)에서 길이를 뺀 것 → 지금.
// 수정 시각은 메신저·AirDrop으로 받으면 받은 시각이 되고, 압축을 풀면 1970년이 되기도 해서 있을 수 없는 값이면 버린다
const sane = (d: unknown): d is Date => d instanceof Date && !Number.isNaN(d.getTime()) && d.getFullYear() >= 2000 && d.getTime() <= Date.now() + 86400e3;
export async function guessStart(files: string[]): Promise<{ at: Date; source: 'name' | 'mtime' | 'now' }> {
  const first = sortFiles(files)[0]!;
  const named = timeFromName(path.basename(first));
  if (named) return { at: named, source: 'name' };
  const { durationSec } = await probe(first);
  const fromMtime = new Date(fs.statSync(first).mtimeMs - (durationSec ?? 0) * 1000);
  if (sane(fromMtime)) return { at: fromMtime, source: 'mtime' };
  return { at: new Date(), source: 'now' };
}

// WAV 안 data 덩어리의 위치와 길이
function dataChunk(file: string): { offset: number; size: number } {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(64 * 1024);
    const n = fs.readSync(fd, head, 0, head.length, 0);
    for (let i = 12; i + 8 <= n; ) {
      const id = head.toString('latin1', i, i + 4);
      const size = head.readUInt32LE(i + 4);
      if (id === 'data') return { offset: i + 8, size: Math.min(size, fs.fstatSync(fd).size - i - 8) };
      i += 8 + size + (size & 1);
    }
  } finally {
    fs.closeSync(fd);
  }
  throw new Error('변환한 파일에서 소리 데이터를 찾지 못했습니다');
}

function wavHeader(dataBytes: number, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // 모노
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

// 파일 이름에 녹음 시각이 있으면 그걸 쓴다 ("2026-11-04 오후 4.49.27", "20261104_164927", "2026-11-04 16-49-27",
// 통화 녹음의 "261106_174715"(연도 두 자리) 등). 숫자 덩어리 가운데에서는 읽지 않고(전화번호를 날짜로 읽지 않게),
// 있을 수 없는 날짜(2000년 전·내일 뒤, 13월, 2월 30일 등)는 건너뛰고 다음 후보를 본다
const NAME_TIMES = [
  /(?<!\d)(\d{4})[-._]?(\d{2})[-._]?(\d{2})[\s_T-]*(오전|오후|AM|PM)?\s*(\d{1,2})[.:\-_]?(\d{2})[.:\-_]?(\d{2})(?!\d)/gi,
  /(?<!\d)(\d{2})(\d{2})(\d{2})[\s_T-]+()(\d{2})(\d{2})(\d{2})(?!\d)/g,
];
export function timeFromName(name: string, now = new Date()): Date | null {
  const found = NAME_TIMES.flatMap((re) => [...name.matchAll(re)]).sort((a, b) => a.index! - b.index!);
  for (const m of found) {
    const year = m[1]!.length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
    const [month, day, min, sec] = [m[2], m[3], m[6], m[7]].map(Number) as [number, number, number, number];
    let hour = Number(m[5]);
    if (/오후|PM/i.test(m[4] ?? '') && hour < 12) hour += 12;
    if (/오전|AM/i.test(m[4] ?? '') && hour === 12) hour = 0;
    if (hour > 23 || min > 59 || sec > 59) continue;
    const d = new Date(year, month - 1, day, hour, min, sec);
    if (d.getMonth() !== month - 1 || d.getDate() !== day) continue; // 13월·2월 30일처럼 넘친 날짜
    if (year < 2000 || d.getTime() > now.getTime() + 86400e3) continue;
    return d;
  }
  return null;
}

function folderName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}_meeting`;
}

// files: 가져올 녹음 파일 (이름 순서대로 이어 붙인다), recordingsDir: 녹음 폴더 → 만든 회의 폴더.
// notes: 녹음에 담기지 않은 내용(회의록에 '녹음 외 메모'로), speakers: 참석 인원,
// startedAt: 확인 창에서 사용자가 정한 회의 시각 (없거나 있을 수 없는 값이면 짐작),
// keepOrder: 이름 순으로 다시 놓지 않고 받은 순서대로 이어 붙인다 (폰 녹음 받을 폴더가 녹음 시각 순으로 넘긴다, 결정 85),
// meta: 처음 쓰는 meta.json에 같이 넣을 키 (폰 녹음의 inbox — 회의가 목록에 나타나는 순간 출처도 함께 있게, 결정 87).
// 이 파일이 쓰는 키(mode·files·imported 등)와 이름이 같으면 이 파일의 값을 둔다
export async function importAudio(
  files: string[],
  recordingsDir: string,
  { notes = '', speakers = null, startedAt: chosen = null, keepOrder = false, meta: extra = {} }: { notes?: string; speakers?: number | null; startedAt?: string | null; keepOrder?: boolean; meta?: Record<string, unknown> } = {},
): Promise<string> {
  if (!files.length) throw new Error('가져올 파일이 없습니다');
  const bad = files.find((f) => !EXTS.includes(path.extname(f).toLowerCase()));
  if (bad) throw new Error(`가져올 수 없는 형식입니다: ${path.basename(bad)}`);
  const sorted = keepOrder ? [...files] : sortFiles(files);
  const rates = await Promise.all(sorted.map(sampleRate));
  const rate = rates.every((r) => r && r <= 16000) ? 16000 : 48000;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-import-'));
  let dir: string | null = null;
  try {
    const parts: { file: string; offset: number; size: number }[] = [];
    for (const [i, file] of sorted.entries()) {
      const out = path.join(tmp, `${i}.wav`);
      const [bin, args] = platform.audio.convert(file, out, { format: 'wav', rate, channels: 1 });
      await run(bin, args, { write: [tmp] }).catch((err) => {
        throw new Error(`${path.basename(file)}을(를) 변환하지 못했습니다: ${err.message}`);
      });
      parts.push({ file: out, ...dataChunk(out) });
    }

    // 녹음 시각: 첫 파일 이름의 시각, 없으면 첫 파일 수정 시각(녹음이 끝난 때)에서 길이를 뺀다
    const durations = parts.map((p) => p.size / 2 / rate);
    const total = durations.reduce((a, b) => a + b, 0);
    let startedAt = chosen && sane(new Date(chosen)) ? new Date(chosen) : timeFromName(path.basename(sorted[0]!)) ?? new Date(fs.statSync(sorted[0]!).mtimeMs - durations[0]! * 1000);
    // 수정 시각도 이상하면(압축 풀기 등으로 1970년·미래) 지금으로. 폴더 이름이 늘 네 자리 연도라 목록에서 사라지지 않게
    if (!(startedAt.getFullYear() >= 2000 && startedAt.getTime() <= Date.now() + 86400e3)) startedAt = new Date();
    let name = folderName(startedAt);
    for (let n = 2; fs.existsSync(path.join(recordingsDir, name)); n++) name = `${folderName(startedAt)}-${n}`;
    dir = path.join(recordingsDir, name);
    fs.mkdirSync(dir);

    // 표준 44바이트 헤더 + 각 파일의 소리 데이터를 차례로
    const mic = path.join(dir, 'mic.wav');
    const dataBytes = parts.reduce((a, p) => a + p.size, 0);
    const fd = fs.openSync(mic, 'w');
    try {
      fs.writeSync(fd, wavHeader(dataBytes, rate));
      const buf = Buffer.alloc(4 * 1024 * 1024);
      for (const p of parts) {
        const src = fs.openSync(p.file, 'r');
        for (let pos = 0; pos < p.size; ) {
          const n = fs.readSync(src, buf, 0, Math.min(buf.length, p.size - pos), p.offset + pos);
          if (!n) break;
          fs.writeSync(fd, buf, 0, n);
          pos += n;
        }
        fs.closeSync(src);
      }
    } finally {
      fs.closeSync(fd);
    }

    let offset = 0;
    const sources = sorted.map((f, i) => {
      const s = { name: path.basename(f), offsetSec: Number(offset.toFixed(2)), durationSec: Number(durations[i]!.toFixed(2)) };
      offset += durations[i]!;
      return s;
    });
    // meta.json을 마지막에 써야 목록에 나타난다 (그 전에는 만드는 중인 폴더로 보고 건너뛴다)
    const base: Record<string, unknown> = {
      mode: 'meeting', sampleRate: rate, bitDepth: 16, startedAt, endedAt: new Date(startedAt.getTime() + total * 1000),
      devices: null, files: { mic: { file: 'mic.wav', durationSec: Number(total.toFixed(2)) } }, imported: sources,
      ...(speakers ? { speakers } : {}), ...(notes.trim() ? { notes: notes.trim().slice(0, 4000) } : {}),
    };
    const meta = { ...base, ...Object.fromEntries(Object.entries(extra).filter(([k]) => !(k in base))) };
    writeJsonAtomic(path.join(dir, 'meta.json'), meta);
    return dir;
  } catch (err) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
