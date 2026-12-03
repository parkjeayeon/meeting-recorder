// 폰 녹음 받을 폴더 지켜보기를 실제 소리 파일로 한 번 (결정 85). 실제 녹음 폴더·앱 데이터·받을 폴더는 건드리지 않는다 — 모두 임시 폴더.
//   pnpm run build:ts && ELECTRON_RUN_AS_NODE=1 pnpm exec electron scripts/dev/inbox-check.js     → 실패하면 끝 코드 1
// 하는 일: afconvert로 만든 짧은 m4a 3개(이름 시각 둘은 5분 간격, 하나는 1시간 뒤)를 임시 받을 폴더에 두고, 진짜 importAudio·길이 읽기로
// 지켜보기를 돌린다(시계는 가짜로 넘긴다, 회의록은 가짜). 회의 2개·meta.inbox·처리됨·기록·회의록 복사를 보고,
// 같은 파일을 다시 올리면 가져오지 않고 옮기기만 하는지도 본다. 회의 폴더를 만든 뒤 앱이 꺼진 것처럼 끊고 다시 켜면
// meta.json의 inbox.hashes로 그 회의를 찾아 같은 회의를 또 만들지 않는지도 본다 (결정 87). 실패하면 임시 폴더를 남겨 둔다.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const LIB = path.join(__dirname, '../../lib');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-inbox-check-'));
const inbox = path.join(tmp, 'Drive', '폰 녹음');
const rec = path.join(tmp, 'Recordings');
const userData = path.join(tmp, 'userData');
for (const d of [inbox, rec, userData]) fs.mkdirSync(d, { recursive: true });

const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) problems.push(what);
};
setTimeout(() => {
  console.error('지켜보기 시험 시간 초과', tmp);
  process.exit(1);
}, 120000).unref();

// 16kHz 모노 사인파 WAV → AAC m4a (폰 녹음처럼)
function makeM4a(name, sec, hz) {
  const rate = 16000;
  const n = rate * sec;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 6000), 44 + i * 2);
  const wav = path.join(tmp, `${name}.wav`);
  fs.writeFileSync(wav, b);
  const out = path.join(tmp, `${name}.m4a`);
  execFileSync('/usr/bin/afconvert', ['-f', 'm4af', '-d', 'aac', wav, out]);
  return out;
}

const p2 = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;

(async () => {
  const { createInboxWatch, DONE_DIR, MINUTES_DIR, LEDGER_FILE } = await import(pathToFileURL(path.join(LIB, 'app/inbox-watch.mjs')).href);
  const importAudio = await import(pathToFileURL(path.join(LIB, 'meeting/import-audio.mjs')).href);

  // 어제 오전 10시에 시작한 회의 (이름의 시각이 미래면 읽지 않으므로)
  const base = new Date();
  base.setDate(base.getDate() - 1);
  base.setHours(10, 0, 0, 0);
  const at = (min) => new Date(base.getTime() + min * 60000);
  const names = [stamp(at(0)), stamp(at(5)), stamp(at(65))].map((s) => `${s}.m4a`);
  const sources = [makeM4a('a', 4, 440), makeM4a('b', 3, 660), makeM4a('c', 2, 880)];
  sources.forEach((src, i) => fs.copyFileSync(src, path.join(inbox, names[i])));
  fs.mkdirSync(path.join(inbox, '다른 폴더'));
  fs.copyFileSync(sources[0], path.join(inbox, '다른 폴더', 'x.m4a')); // 하위 폴더는 보지 않는다
  fs.copyFileSync(sources[0], path.join(inbox, `${names[0]}.part`)); // 내려받는 중 표시

  let t = Date.now();
  const minutesRuns = [];
  const settings = { inboxDir: inbox, inboxEnabled: true, inboxCopyMinutes: true, minutes: true };
  const make = (over = {}) => createInboxWatch({
    settings: () => settings,
    recordingsDir: () => rec,
    userData: () => userData,
    importAudio: (files, dir, opts) => importAudio.importAudio(files, dir, opts),
    duration: async (file) => (await importAudio.describe([file]))[0]?.durationSec ?? null,
    runMinutes: async (dir) => {
      minutesRuns.push(path.basename(dir));
      fs.writeFileSync(path.join(dir, 'minutes.md'), `# 가짜 회의록\n화자 1 이야기\n`);
      fs.writeFileSync(path.join(dir, 'minutes.json'), JSON.stringify({ status: 'done' }));
    },
    send: () => {},
    log: (...a) => console.log('  [inbox]', ...a),
    now: () => t,
    timers: { setInterval: () => 1, clearInterval: () => {} },
    ...over,
  });
  let w = make();
  const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const settle = async () => {
    await w.refresh();
    await w.scan();
    t += 60_000;
    await w.scan();
    t += 180_000;
    await w.scan();
    await w.settled();
  };

  await settle();
  const meetings = fs.readdirSync(rec).filter((n) => n.endsWith('_meeting')).sort();
  check(meetings.length === 2, `회의 2개 (${meetings.join(', ')})`);
  const meta = meetings.map((m) => JSON.parse(fs.readFileSync(path.join(rec, m, 'meta.json'), 'utf8')));
  check(JSON.stringify(meta[0]?.inbox?.files) === JSON.stringify(names.slice(0, 2)), `첫 회의는 앞 두 파일, 녹음 시각 순 (${JSON.stringify(meta[0]?.inbox)})`);
  check(meta[0]?.inbox?.startSource === 'name' && Math.abs((meta[0]?.inbox?.gapsSec?.[0] ?? 0) - 296) < 3, `간격 약 296초(5분 − 4초), 근거는 이름`);
  check(new Date(meta[0]?.startedAt).getTime() === at(0).getTime(), `첫 회의 시작 = 첫 파일 이름 시각`);
  check(Math.abs((meta[0]?.files?.mic?.durationSec ?? 0) - 7) < 0.3, `첫 회의 길이 약 7초 (${meta[0]?.files?.mic?.durationSec})`);
  check(JSON.stringify(meta[0]?.imported?.map((x) => x.name)) === JSON.stringify(names.slice(0, 2)), `이어 붙인 순서 (meta.imported)`);
  check(JSON.stringify(meta[0]?.inbox?.hashes) === JSON.stringify(sources.slice(0, 2).map(sha)), `meta.inbox.hashes = 파일마다 sha256, 같은 차례 (결정 87)`);
  check(JSON.stringify(meta[1]?.inbox?.files) === JSON.stringify([names[2]]), `1시간 뒤 파일은 따로`);
  check(fs.readFileSync(path.join(rec, meetings[0], 'mic.wav')).toString('ascii', 0, 4) === 'RIFF', `mic.wav`);
  const done = fs.readdirSync(path.join(inbox, DONE_DIR)).sort();
  check(JSON.stringify(done) === JSON.stringify([...names].sort()), `원본 3개가 처리됨으로 (${done.join(', ')})`);
  check(JSON.stringify(fs.readdirSync(inbox).sort()) === JSON.stringify([`${names[0]}.part`, MINUTES_DIR, '다른 폴더', DONE_DIR].sort()), `받을 폴더에 남은 것: 임시 파일·하위 폴더만`);
  const ledger = JSON.parse(fs.readFileSync(path.join(userData, LEDGER_FILE), 'utf8'));
  check(Object.keys(ledger.processed).length === 3 && Object.keys(ledger.failed).length === 0 && Object.keys(ledger.pending ?? {}).length === 0, `기록: 처리 3, 실패 0, 끊긴 것 0`);
  check(JSON.stringify(minutesRuns.sort()) === JSON.stringify(meetings), `회의록 실행 2번`);
  const copies = fs.readdirSync(path.join(inbox, MINUTES_DIR)).sort();
  check(JSON.stringify(copies) === JSON.stringify(meetings.map((m) => `${m}.md`)), `회의록 폴더에 복사 (${copies.join(', ')})`);

  // 같은 파일을 다시 올림 → 가져오지 않고 옮기기만
  fs.copyFileSync(sources[1], path.join(inbox, names[1]));
  await settle();
  check(fs.readdirSync(rec).filter((n) => n.endsWith('_meeting')).length === 2, `다시 올린 파일은 회의를 만들지 않음`);
  check(fs.existsSync(path.join(inbox, DONE_DIR, names[1].replace('.m4a', ' (2).m4a'))), `처리됨에 ' (2)'로 옮김`);
  check(w.status().state === 'watching' && w.status().processed === 4 && w.status().failed.length === 0, `상태 ${JSON.stringify(w.status())}`);
  w.stop();

  // 회의 폴더(meta.json까지)를 만든 뒤 앱이 꺼진 것처럼: 가져오기가 끝나지 않는 지켜보기 → 버리고 새로 켠다 (결정 87)
  const lateName = `${stamp(at(180))}.m4a`;
  const late = makeM4a('d', 3, 550);
  fs.copyFileSync(late, path.join(inbox, lateName));
  let started = false;
  const dead = make({ importAudio: async (files, dir, opts) => {
    await importAudio.importAudio(files, dir, opts);
    started = true;
    return new Promise(() => {});
  } });
  await dead.refresh();
  await dead.scan();
  t += 60_000;
  await dead.scan();
  t += 180_000;
  void dead.scan();
  for (let i = 0; i < 200 && !started; i++) await new Promise((r) => setTimeout(r, 50));
  dead.stop();
  const cut = JSON.parse(fs.readFileSync(path.join(userData, LEDGER_FILE), 'utf8'));
  check(started && Object.keys(cut.pending ?? {}).join() === sha(late), `끊긴 가져오기: 기록에 pending 하나 (${JSON.stringify(cut.pending)})`);
  const before = fs.readdirSync(rec).filter((n) => n.endsWith('_meeting')).sort();
  check(before.length === 3, `끊기기 전에 회의 폴더는 만들어짐 (${before.length})`);
  const runsBefore = minutesRuns.length;
  w = make();
  await settle();
  const after = fs.readdirSync(rec).filter((n) => n.endsWith('_meeting')).sort();
  check(JSON.stringify(after) === JSON.stringify(before), `다시 켜도 같은 회의를 또 만들지 않음 (${after.length})`);
  const healed = JSON.parse(fs.readFileSync(path.join(userData, LEDGER_FILE), 'utf8'));
  const lateMeeting = before.find((m) => !meetings.includes(m));
  check(Object.keys(healed.pending ?? {}).length === 0 && healed.processed[sha(late)]?.meetingId === lateMeeting, `기록: pending → 그 회의로 처리됨 (${JSON.stringify(healed.processed[sha(late)])})`);
  check(fs.existsSync(path.join(inbox, DONE_DIR, lateName)) && !fs.existsSync(path.join(inbox, lateName)), `원본은 처리됨으로`);
  check(minutesRuns.length === runsBefore + 1 && minutesRuns.at(-1) === lateMeeting, `회의록이 없던 그 회의만 회의록 실행`);
  w.stop();

  if (problems.length) {
    console.error(`\n실패 ${problems.length}개 — 임시 폴더를 남겼습니다: ${tmp}`);
    process.exit(1);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n폰 녹음 지켜보기 시험 통과');
  process.exit(0);
})().catch((err) => {
  console.error(err, '\n임시 폴더:', tmp);
  process.exit(1);
});
