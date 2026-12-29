import { ChildProcess, execFile, spawn } from 'child_process';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const MIHOMO_VERSION = 'v1.19.2';
const MIHOMO_WIN_ZIP_NAME = `mihomo-windows-amd64-compatible-${MIHOMO_VERSION}.zip`;

const MIHOMO_DOWNLOAD_URLS = [
  `https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${MIHOMO_WIN_ZIP_NAME}`,
  `https://ghfast.top/https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${MIHOMO_WIN_ZIP_NAME}`,
  `https://mirror.ghproxy.com/https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}/${MIHOMO_WIN_ZIP_NAME}`
];

const GEOIP_DOWNLOAD_URLS = [
  'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb',
  'https://ghfast.top/https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb',
  'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb'
];

const GEOSITE_DOWNLOAD_URLS = [
  'https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat',
  'https://ghfast.top/https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat',
  'https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat'
];

function downloadFileWithRedirects(
  url: string,
  destPath: string,
  onProgress?: (percent: number) => void,
  redirectDepth = 0
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirectDepth > 6) {
      reject(new Error('Too many redirects'));
      return;
    }
    const req = https.get(
      url,
      {
        headers: { 'User-Agent': 'NetPulseProxy/1.0' },
        timeout: 25000
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          const nextUrl = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, url).toString();
          downloadFileWithRedirects(nextUrl, destPath, onProgress, redirectDepth + 1).then(
            resolve,
            reject
          );
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }

        const totalBytes = Number(res.headers['content-length'] || 0);
        let receivedBytes = 0;
        const fileStream = fs.createWriteStream(destPath);

        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (totalBytes > 0 && onProgress) {
            onProgress(Math.min(99, Math.round((receivedBytes / totalBytes) * 100)));
          }
        });

        res.pipe(fileStream);
        fileStream.on('finish', () => {
          fileStream.close(() => resolve());
        });
        fileStream.on('error', (err) => {
          fs.rmSync(destPath, { force: true });
          reject(err);
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Download timed out'));
    });
  });
}

export class MihomoCoreManager {
  public readonly runtimeDir: string;
  public readonly binDir: string;
  public readonly configPath: string;
  public readonly geoipPath: string;
  public readonly geositePath: string;

  private proc: ChildProcess | null = null;
  private onLog: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => void;
  private onExit: (code: number | null) => void;

  constructor(
    baseDir: string,
    onLog: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => void,
    onExit: (code: number | null) => void
  ) {
    this.runtimeDir = path.join(baseDir, 'mihomo-runtime');
    this.binDir = path.join(baseDir, 'bin');
    this.configPath = path.join(this.runtimeDir, 'config.yaml');
    this.geoipPath = path.join(this.runtimeDir, 'country.mmdb');
    this.geositePath = path.join(this.runtimeDir, 'geosite.dat');
    fs.mkdirSync(this.runtimeDir, { recursive: true });
    fs.mkdirSync(this.binDir, { recursive: true });
    this.onLog = onLog;
    this.onExit = onExit;
  }

  public getCoreExecutablePath(customPath?: string): string {
    if (customPath && fs.existsSync(customPath)) {
      return customPath;
    }
    const exeName = process.platform === 'win32' ? 'mihomo.exe' : 'mihomo';
    return path.join(this.binDir, exeName);
  }

  public isInstalled(customPath?: string): boolean {
    return fs.existsSync(this.getCoreExecutablePath(customPath));
  }

  public hasGeoipDb(): boolean {
    return fs.existsSync(this.geoipPath) && fs.statSync(this.geoipPath).size > 50_000;
  }

  public hasGeositeDb(): boolean {
    return fs.existsSync(this.geositePath) && fs.statSync(this.geositePath).size > 200_000;
  }

  public isRunning(): boolean {
    return this.proc !== null && !this.proc.killed && this.proc.exitCode === null;
  }

  public writeConfig(yamlContent: string): string {
    fs.mkdirSync(this.runtimeDir, { recursive: true });
    fs.writeFileSync(this.configPath, yamlContent, 'utf8');
    return this.configPath;
  }

  public async installCoreFromFile(sourceExePath: string): Promise<string> {
    const dest = path.join(this.binDir, process.platform === 'win32' ? 'mihomo.exe' : 'mihomo');
    if (this.isRunning()) {
      await this.stop();
    }
    fs.copyFileSync(sourceExePath, dest);
    return dest;
  }

  public async downloadCore(
    onProgress: (percent: number, message: string) => void
  ): Promise<string> {
    if (this.isRunning()) {
      await this.stop();
    }

    const zipPath = path.join(this.binDir, MIHOMO_WIN_ZIP_NAME);
    const extractDir = path.join(this.binDir, 'extract_tmp');
    const destExe = path.join(this.binDir, 'mihomo.exe');

    let downloaded = false;
    let lastErr = '';

    for (let i = 0; i < MIHOMO_DOWNLOAD_URLS.length; i++) {
      const url = MIHOMO_DOWNLOAD_URLS[i];
      try {
        onProgress(5, `正在尝试源 ${i + 1}/${MIHOMO_DOWNLOAD_URLS.length} 下载 Mihomo ${MIHOMO_VERSION}...`);
        await downloadFileWithRedirects(url, zipPath, (p) => {
          onProgress(Math.max(5, Math.round(p * 0.75)), `正在下载 Mihomo 内核 (${p}%)...`);
        });
        downloaded = true;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        this.onLog('warn', `下载源 ${i + 1} 失败: ${lastErr}`);
      }
    }

    if (!downloaded) {
      throw new Error(`自动下载 Mihomo 失败 (${lastErr})，你可以手动下载 mihomo.exe 后在设置页导入。`);
    }

    onProgress(80, '正在解压 Mihomo 内核...');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });

    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
      ],
      { windowsHide: true, timeout: 30000 }
    );

    const files = fs.readdirSync(extractDir);
    const exeFile = files.find((f) => f.toLowerCase().endsWith('.exe'));
    if (!exeFile) {
      throw new Error('压缩包内未找到 mihomo 可执行文件');
    }

    fs.copyFileSync(path.join(extractDir, exeFile), destExe);
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.rmSync(zipPath, { force: true });

    onProgress(88, '正在下载大陆直连分流库 (country.mmdb + geosite.dat)...');
    await this.downloadGeoip().catch((err) => {
      this.onLog('warn', `GeoIP 下载未完成（将使用内置域名规则分流）: ${String(err)}`);
    });
    await this.downloadGeosite().catch((err) => {
      this.onLog('warn', `Geosite 下载未完成（将使用内置大陆域名库）: ${String(err)}`);
    });

    onProgress(100, 'Mihomo 内核准备就绪');
    return destExe;
  }

  public async downloadGeoip(): Promise<void> {
    if (this.hasGeoipDb()) return;
    const tmpPath = `${this.geoipPath}.tmp`;
    let lastErr = '';
    for (const url of GEOIP_DOWNLOAD_URLS) {
      try {
        await downloadFileWithRedirects(url, tmpPath);
        if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 50_000) {
          fs.renameSync(tmpPath, this.geoipPath);
          this.onLog('info', 'GeoIP 数据库 (country.mmdb) 下载完成');
          return;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    fs.rmSync(tmpPath, { force: true });
    throw new Error(lastErr || 'GeoIP download failed');
  }

  public async downloadGeosite(): Promise<void> {
    if (this.hasGeositeDb()) return;
    const tmpPath = `${this.geositePath}.tmp`;
    let lastErr = '';
    for (const url of GEOSITE_DOWNLOAD_URLS) {
      try {
        await downloadFileWithRedirects(url, tmpPath);
        if (fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 200_000) {
          fs.renameSync(tmpPath, this.geositePath);
          this.onLog('info', 'Geosite 大陆域名分流库 (geosite.dat) 下载完成');
          return;
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    fs.rmSync(tmpPath, { force: true });
    throw new Error(lastErr || 'Geosite download failed');
  }

  public async start(customPath?: string): Promise<void> {
    const exePath = this.getCoreExecutablePath(customPath);
    if (!fs.existsSync(exePath)) {
      throw new Error('未检测到 Mihomo 内核，请先点击“安装内核”或导入本地 mihomo.exe');
    }

    if (this.isRunning()) {
      await this.stop();
    }

    this.onLog('info', `启动 Mihomo 内核: ${exePath}`);
    const child = spawn(exePath, ['-d', this.runtimeDir, '-f', this.configPath], {
      cwd: this.runtimeDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.proc = child;

    const handleChunk = (buf: Buffer, defaultLevel: 'info' | 'error') => {
      const lines = buf
        .toString('utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        let level: 'info' | 'warn' | 'error' | 'debug' = defaultLevel;
        if (/level=error|ERR/i.test(line)) level = 'error';
        else if (/level=warning|WARN/i.test(line)) level = 'warn';
        else if (/level=debug/i.test(line)) level = 'debug';
        this.onLog(level, line);
      }
    };

    child.stdout?.on('data', (b: Buffer) => handleChunk(b, 'info'));
    child.stderr?.on('data', (b: Buffer) => handleChunk(b, 'error'));

    child.on('exit', (code) => {
      if (this.proc === child) {
        this.proc = null;
      }
      this.onLog(code === 0 || code === null ? 'info' : 'warn', `Mihomo 进程已退出 (code=${code})`);
      this.onExit(code);
    });
  }

  public async stop(): Promise<void> {
    if (!this.proc) return;
    const child = this.proc;
    this.proc = null;

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        resolve();
      };
      child.once('exit', done);
      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
        done();
      }, 2500);
    });
  }
}
