// macOS: Google Drive 데스크톱 앱이 내려 둔 '내 드라이브' 찾기 (결정 86).
// 로그인하면 계정마다 ~/Library/CloudStorage/GoogleDrive-<계정>/ 이 생기고 그 안에 '내 드라이브'(영어 판은 'My Drive')가 있다.
// 앱이 깔렸는지는 /Applications 또는 ~/Applications 의 'Google Drive.app'으로 본다 — 로그인하지 않았으면 CloudStorage에 아무것도 없다.
// 홈 폴더·앱 폴더·파일 시스템은 받을 수 있다 — 시험은 임시 폴더로 (실제 Drive 폴더는 읽지 않는다).
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CloudDrive, DriveAccount } from '../types.mjs';

const PREFIX = 'GoogleDrive-';
const MY_DRIVE = ['내 드라이브', 'My Drive'];
const APP = 'Google Drive.app';

export interface CloudDriveDeps {
  home?: () => string;
  systemApps?: string; // 시스템 앱 폴더
  fs?: Pick<typeof nodeFs, 'readdirSync' | 'statSync'>;
}

export function createCloudDrive({ home = os.homedir, systemApps = '/Applications', fs = nodeFs }: CloudDriveDeps = {}): CloudDrive {
  const isDir = (p: string) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  return {
    find() {
      const base = path.join(home(), 'Library', 'CloudStorage');
      let names: string[] = [];
      try {
        names = fs.readdirSync(base).map(String);
      } catch {} // 없으면(로그인한 클라우드 앱이 하나도 없음) 빈 목록
      const drives: DriveAccount[] = [];
      for (const name of names.sort()) {
        const account = name.startsWith(PREFIX) ? name.slice(PREFIX.length) : '';
        if (!account) continue;
        const root = MY_DRIVE.map((sub) => path.join(base, name, sub)).find(isDir);
        if (root) drives.push({ account, root });
      }
      const installed = drives.length > 0 || [systemApps, path.join(home(), 'Applications')].some((d) => isDir(path.join(d, APP)));
      return { installed, drives };
    },
  };
}

export const cloudDrive: CloudDrive = createCloudDrive();
