// 화면(window.recorderApi)과 본체를 잇는 다리. 화면 TypeScript의 API 타입은 이 객체에서 끌어낸다 (RecorderApi) —
// 99개 함수를 따로 적은 두 번째 목록을 두지 않는다. 함수를 더하거나 바꾸면 여기만 고친다 (pnpm run typecheck가 화면 쪽 사용을 확인).
// 받은 값은 아직 unknown/any: 화면에서 처음 쓰는 곳이 생길 때 그 함수에 JSDoc으로 모양을 적는다.
// 가짜 API(scripts/dev/stub-preload.js)·점검(verify/doctor.js)이 이 파일의 두 칸 들여쓴 `이름:` 줄을 읽어 함수 목록을 만든다 — 모양을 지킨다.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** 폰 녹음 받을 폴더 지켜보기 상태 (src/app/inbox-watch.mts의 InboxStatus와 같은 모양)
 * @typedef {{ state: 'off' | 'watching' | 'importing' | 'error', lastScanAt: string | null, waiting: number, processed: number, lastMeetingId?: string, error?: string, failed: { name: string, error: string }[] }} InboxStatus */

const recorderApi = {
  info: () => ipcRenderer.invoke('app:info'),
  start: (opts) => ipcRenderer.invoke('rec:start', opts),
  chunk: (track, samples) => ipcRenderer.send('rec:chunk', { track, samples }),
  stop: (opts) => ipcRenderer.invoke('rec:stop', opts),
  toggle: (mode) => ipcRenderer.send('rec:toggle', mode),
  pause: (on) => ipcRenderer.send('rec:pause', on),
  cancel: () => ipcRenderer.send('rec:cancel'),
  setSpeakers: (n) => ipcRenderer.send('rec:speakers', n),
  onClock: (cb) => ipcRenderer.on('rec:clock', (_e, c) => cb(c)),
  failed: () => ipcRenderer.send('rec:failed'),
  log: (msg) => ipcRenderer.send('app:log', msg),
  reveal: (p) => ipcRenderer.send('app:reveal', p),
  openRecordings: () => ipcRenderer.send('app:openRecordings'),
  chooseRecordings: () => ipcRenderer.invoke('recordings:choose'),
  resetRecordings: () => ipcRenderer.invoke('recordings:reset'),
  /** 폰 녹음을 받을 폴더 고르기. 취소면 null, 녹음 폴더와 겹치면 저장하지 말라고 overlap
   * @returns {Promise<{ ok: true, dir: string } | { ok: false, reason: 'overlap' } | null>} */
  chooseInbox: () => ipcRenderer.invoke('inbox:chooseDir'),
  openInbox: () => ipcRenderer.send('inbox:open'),
  /** 폰 녹음 받을 폴더 지켜보기 상태 (결정 85) @returns {Promise<InboxStatus>} */
  inboxStatus: () => ipcRenderer.invoke('inbox:status'),
  /** @param {(s: InboxStatus) => void} cb */
  onInboxStatus: (cb) => ipcRenderer.on('inbox:statusChanged', (_e, s) => cb(s)),
  /** 가져오지 못한 파일 중 받을 폴더에 남아 있는 것을 다시 시도하고 바로 살핀다 (결정 87). 바뀐 상태는 inbox:statusChanged로 온다
   * @returns {Promise<number>} 다시 시도한 파일 수 */
  inboxRetry: () => ipcRenderer.invoke('inbox:retry'),
  /** Google Drive 데스크톱 앱과 로그인된 계정마다 내 드라이브 폴더 (결정 86). 부를 때마다 새로 본다
   * @returns {Promise<{ installed: boolean, drives: { account: string, root: string }[] }>} */
  inboxDrive: () => ipcRenderer.invoke('inbox:drive'),
  /** 그 내 드라이브에 MeetingRecorder 폴더를 만들거나(있으면 그대로) 받을 폴더로 저장하고 지켜보기를 켠다. 저장한 설정은 dict:settingsChanged로 온다
   * @param {string} root inboxDrive가 돌려준 root
   * @returns {Promise<{ ok: true, dir: string, created: boolean } | { ok: false, reason: 'overlap' }>} */
  createDriveFolder: (root) => ipcRenderer.invoke('inbox:createDriveFolder', root),
  permStatus: () => ipcRenderer.invoke('perm:status'),
  permRequest: (kind) => ipcRenderer.invoke('perm:request', kind),
  permOpenSettings: (kind) => ipcRenderer.send('perm:openSettings', kind),
  fnKeyWarning: () => ipcRenderer.invoke('perm:fnKey'),
  openKeyboardSettings: () => ipcRenderer.send('perm:openKeyboard'),
  onboardingGet: () => ipcRenderer.invoke('onboarding:get'),
  onboardingSet: (patch) => ipcRenderer.invoke('onboarding:set', patch),
  onboardingFnTest: (on) => ipcRenderer.send('onboarding:fnTest', on),
  onOnboardingFn: (cb) => ipcRenderer.on('onboarding:fn', (_e, s) => cb(s)),
  onOnboardingTap: (cb) => ipcRenderer.on('onboarding:tap', () => cb()),
  focusApp: () => ipcRenderer.send('app:focus'),
  appReady: () => ipcRenderer.send('app:ready'),
  onPermChanged: (cb) => ipcRenderer.on('perm:changed', () => cb()),
  onCommand: (cb) => ipcRenderer.on('rec:cmd', (_e, cmd) => cb(cmd)),
  onFnStatus: (cb) => ipcRenderer.on('fn:status', (_e, s) => cb(s)),
  dictSettings: () => ipcRenderer.invoke('dict:settings'),
  dictSaveSettings: (patch) => ipcRenderer.invoke('dict:saveSettings', patch),
  onDictSettings: (cb) => ipcRenderer.on('dict:settingsChanged', (_e, s) => cb(s)),
  dictDownload: () => ipcRenderer.invoke('dict:download'),
  setupStatus: () => ipcRenderer.invoke('setup:status'),
  setupInstall: (id) => ipcRenderer.invoke('setup:install', id),
  setupRemove: (id) => ipcRenderer.invoke('setup:remove', id),
  onSetup: (cb) => ipcRenderer.on('setup:status', (_e, list) => cb(list)),
  onDictEngine: (cb) => ipcRenderer.on('dict:engine', (_e, s) => cb(s)),
  onDictResult: (cb) => ipcRenderer.on('dict:result', (_e, r) => cb(r)),
  onDictStage: (cb) => ipcRenderer.on('dict:stage', (_e, s) => cb(s)),
  providers: (opts) => ipcRenderer.invoke('dict:providers', opts),
  usage: (opts) => ipcRenderer.invoke('usage:get', opts),
  dictPage: (opts) => ipcRenderer.invoke('dict:page', opts),
  dictStats: () => ipcRenderer.invoke('dict:stats'),
  compressMeeting: (dir) => ipcRenderer.invoke('meeting:compress', dir),
  declineCompress: (dir, declined) => ipcRenderer.invoke('meeting:compressDecline', dir, declined),
  askStart: (question, scope) => ipcRenderer.invoke('ask:start', question, scope),
  askList: () => ipcRenderer.invoke('ask:list'),
  askStop: (id) => ipcRenderer.invoke('ask:stop', id),
  askRemove: (id) => ipcRenderer.invoke('ask:remove', id),
  askSeen: (id) => ipcRenderer.invoke('ask:seen', id),
  onAsk: (cb) => ipcRenderer.on('ask:update', (_e, job) => cb(job)),
  history: () => ipcRenderer.invoke('history:list'),
  recordingsAccess: () => ipcRenderer.invoke('recordings:access'),
  strayFolders: () => ipcRenderer.invoke('recordings:stray'),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  repaste: (text) => ipcRenderer.invoke('dict:repaste', text),
  makeMinutes: (dir, speakers) => ipcRenderer.invoke('minutes:make', dir, speakers),
  resumeMinutes: (dir) => ipcRenderer.invoke('minutes:resume', dir),
  pickAudio: (paths) => ipcRenderer.invoke('meeting:pick', paths),
  importMeeting: (paths, opts) => ipcRenderer.invoke('meeting:import', paths, opts),
  makeGlossary: (dir) => ipcRenderer.invoke('glossary:make', dir),
  makeActions: (dir) => ipcRenderer.invoke('actions:make', dir),
  toggleAction: (dir, id, done) => ipcRenderer.invoke('actions:toggle', dir, id, done),
  makeFlow: (dir, focus) => ipcRenderer.invoke('flow:make', dir, focus),
  remakeFlow: (dir, id, instruction) => ipcRenderer.invoke('flow:remake', dir, id, instruction),
  removeFlow: (dir, id) => ipcRenderer.invoke('flow:remove', dir, id),
  saveFlowSvg: (name, svg) => ipcRenderer.invoke('flow:saveSvg', name, svg),
  chatFlow: (dir, id, messages) => ipcRenderer.invoke('flow:chat', dir, id, messages),
  applyFlow: (dir, id, revision) => ipcRenderer.invoke('flow:apply', dir, id, revision),
  explainTerm: (dir, term) => ipcRenderer.invoke('glossary:explain', dir, term),
  updateTerm: (dir, id, patch) => ipcRenderer.invoke('glossary:update', dir, id, patch),
  // 끌어다 놓은 파일의 경로 (렌더러는 샌드박스라 File.path가 없다)
  filePath: (file) => webUtils.getPathForFile(file),
  renameSpeaker: (dir, from, to) => ipcRenderer.invoke('speaker:rename', dir, from, to),
  tokenStatus: () => ipcRenderer.invoke('tokens:status'),
  saveToken: (kind, value) => ipcRenderer.invoke('tokens:save', kind, value),
  clearToken: (kind) => ipcRenderer.invoke('tokens:clear', kind),
  verifyToken: (kind) => ipcRenderer.invoke('tokens:verify', kind),
  openExternal: (url) => ipcRenderer.send('app:openExternal', url),
  readMinutes: (dir) => ipcRenderer.invoke('minutes:read', dir),
  cleanScript: (dir) => ipcRenderer.invoke('script:clean', dir),
  toggleTodo: (dir, index, done) => ipcRenderer.invoke('minutes:todo', dir, index, done),
  makeReview: (dir) => ipcRenderer.invoke('review:make', dir),
  addReview: (dir, request) => ipcRenderer.invoke('review:add', dir, request),
  applyReview: (dir, fixes) => ipcRenderer.invoke('review:apply', dir, fixes),
  setReviewStatus: (dir, ids, status) => ipcRenderer.invoke('review:status', dir, ids, status),
  chatReview: (dir, ids, messages) => ipcRenderer.invoke('review:chat', dir, ids, messages),
  revertReview: (dir, id) => ipcRenderer.invoke('review:revert', dir, id),
  redoRange: (dir, id, start, end) => ipcRenderer.invoke('review:redo', dir, id, start, end),
  applyRedo: (dir, id) => ipcRenderer.invoke('review:redoApply', dir, id),
  finalizeReview: (dir) => ipcRenderer.invoke('review:finalize', dir),
  reopenReview: (dir) => ipcRenderer.invoke('review:reopen', dir),
  trashMeeting: (dir) => ipcRenderer.invoke('meeting:trash', dir),
  deleteDictation: (id) => ipcRenderer.invoke('dict:delete', id),
  onSwipe: (cb) => ipcRenderer.on('nav:swipe', (_e, dir) => cb(dir)),
  onMinutes: (cb) => ipcRenderer.on('minutes:status', (_e, s) => cb(s)),
  watchMeeting: (dir) => ipcRenderer.invoke('meeting:watch', dir),
  onMeetingChanged: (cb) => ipcRenderer.on('meeting:changed', (_e, s) => cb(s)),
  onRecordingsChanged: (cb) => ipcRenderer.on('recordings:changed', () => cb()),
};

/** @typedef {typeof recorderApi} RecorderApi */

contextBridge.exposeInMainWorld('recorderApi', recorderApi);
