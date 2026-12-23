import http from "http";
import os from "os";
import express from "express";
import { createServer as createViteServer } from "vite";
import fs from "fs";
import path from "path";
import sharp from "sharp";
import Database from "better-sqlite3";
import * as ExifParser from "exif-parser";
import multer from "multer";
import archiver from "archiver";
import crypto from "crypto";
import axios from "axios";
import * as cheerio from "cheerio";
import { execFile, execFileSync, spawn, ChildProcess } from "child_process";
import pLimit from "p-limit";
import { parseFile } from 'music-metadata';
import { WebSocketServer } from 'ws';
import net from 'net';
import ytDlp from "youtube-dl-exec";
import dbus from "dbus-next";
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { EQ_BANDS, EQ_PRESETS, type EqSettings, type EqRuntimeStatus, normalizeEqBands } from "./src/equalizerPresets.ts";

const APP_ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * NASBerry Backend Server
 * Provides REST + WebSocket APIs for file management, media gallery caching,
 * MPC/Spotify/YouTube/Noise playback, 10-band PipeWire DSP equalizer,
 * Bluetooth audio management, Transmission torrent RPC, and Pironman 5 controls.
 */

const require = createRequire(import.meta.url);
const ytDlpConstants = (ytDlp as any).constants || require('youtube-dl-exec').constants;
const naturalCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const VIDEO_THUMB_EXTS = new Set(['.mp4', '.webm', '.mov', '.avi', '.mkv', '.m4v', '.3gp', '.ogv']);

const CACHE_DIR = path.join(process.cwd(), ".cache");
const THUMB_DIR = path.join(CACHE_DIR, "thumbnails");
if (!fs.existsSync(THUMB_DIR)) {
  fs.mkdirSync(THUMB_DIR, { recursive: true });
}

// Persistent data directory outside the repo so favorites, cookies, keys, and logs survive updates
const USER_DATA_DIR = (() => {
  const preferred = path.join(os.homedir(), '.nasberry');
  try {
    if (!fs.existsSync(preferred)) {
      fs.mkdirSync(preferred, { recursive: true, mode: 0o700 });
    }
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch {
    return CACHE_DIR;
  }
})();

const SECRET_KEY_FILE = path.join(USER_DATA_DIR, ".secret.key");
const IV_LENGTH = 16;
const PASSWORD_MASK = "••••••••";

/**
 * Resolves the 32-byte AES-256 encryption key from ENCRYPTION_KEY env var
 * or lazily provisions a per-device random secret in ~/.nasberry/.secret.key (mode 0600).
 */
let cachedEncryptionKey: Buffer | null = null;
function getEncryptionKey(): Buffer {
  if (cachedEncryptionKey) return cachedEncryptionKey;
  const envKey = process.env.ENCRYPTION_KEY?.trim();
  if (envKey) {
    cachedEncryptionKey = Buffer.from(envKey.padEnd(32).slice(0, 32));
    return cachedEncryptionKey;
  }
  try {
    if (fs.existsSync(SECRET_KEY_FILE)) {
      const hex = fs.readFileSync(SECRET_KEY_FILE, "utf-8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        cachedEncryptionKey = Buffer.from(hex, "hex");
        return cachedEncryptionKey;
      }
    }
    const generated = crypto.randomBytes(32);
    if (!fs.existsSync(USER_DATA_DIR)) {
      fs.mkdirSync(USER_DATA_DIR, { recursive: true, mode: 0o700 });
    }
    fs.writeFileSync(SECRET_KEY_FILE, generated.toString("hex") + "\n", { mode: 0o600 });
    cachedEncryptionKey = generated;
    return cachedEncryptionKey;
  } catch (e) {
    console.warn("Failed to persist per-device encryption key, using ephemeral session key:", e);
    cachedEncryptionKey = crypto.randomBytes(32);
    return cachedEncryptionKey;
  }
}

function encrypt(text: string): string {
  if (!text) return "";
  try {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv("aes-256-cbc", getEncryptionKey(), iv);
    let encrypted = cipher.update(text);
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    return iv.toString("hex") + ":" + encrypted.toString("hex");
  } catch (e) {
    console.error("Encryption error:", e);
    return text;
  }
}

function decrypt(text: string): string {
  if (!text || !text.includes(":")) return text;
  try {
    const textParts = text.split(":");
    const iv = Buffer.from(textParts.shift()!, "hex");
    const encryptedText = Buffer.from(textParts.join(":"), "hex");
    const decipher = crypto.createDecipheriv("aes-256-cbc", getEncryptionKey(), iv);
    let decrypted = decipher.update(encryptedText);
    decrypted = Buffer.concat([decrypted, decipher.final()]);
    return decrypted.toString();
  } catch {
    return "";
  }
}

const upload = multer({ dest: path.join(CACHE_DIR, "uploads") });

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '5mb' }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Initialize SQLite metadata/EXIF cache with WAL mode to minimize SD-card wear and CPU overhead
  const db = new Database(path.join(CACHE_DIR, "metadata.db"));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS file_metadata (
      path TEXT PRIMARY KEY,
      mtime INTEGER,
      exif_json TEXT
    )
  `);

  const getMetadataStmt = db.prepare("SELECT exif_json FROM file_metadata WHERE path = ? AND mtime = ?");
  const setMetadataStmt = db.prepare("INSERT OR REPLACE INTO file_metadata (path, mtime, exif_json) VALUES (?, ?, ?)");

  const DEFAULT_SHARE_ROOT = path.join(os.homedir(), "share");
  const CONFIG_FILE = path.join(process.cwd(), "config.json");
  const DEFAULT_CONFIG = {
    rootPath: DEFAULT_SHARE_ROOT,
    galleryPath: path.join(DEFAULT_SHARE_ROOT, "Photos"),
    imageExts: "jpg, jpeg, png, gif, webp, svg, bmp, ico",
    videoExts: "mp4, webm, ogg, mov, avi, mkv",
    audioExts: "mp3, wav, ogg, m4a, flac",
    textExts: "txt, md, json, js, ts, jsx, tsx, html, css, py, sh, log, xml, yaml, yml, ini, conf",
    docExts: "docx",
    sheetExts: "xlsx, xls, csv, ods, xlsb, xlsm",
    slideshowDuration: 5,
    slideshowTransition: "fade",
    skUsername: "",
    skPassword: "",
    transmissionRpcUrl: "http://localhost:9091/transmission/rpc",
    pathMovies: path.join(DEFAULT_SHARE_ROOT, "Movies"),
    pathSeries: path.join(DEFAULT_SHARE_ROOT, "Series"),
    pathMusic: path.join(DEFAULT_SHARE_ROOT, "Music"),
    pathOthers: path.join(DEFAULT_SHARE_ROOT, "Other"),
    updateScriptPath: "../update.sh",
    language: "",
    isDark: true,
    sysInfoRefreshRate: 10,
    miniPlayerEnabled: true,
    miniPlayerTimeoutMinutes: 15,
    mpcResumeMinMinutes: 10,
    ytAutoSaveSeconds: 4,
    musicSleepTimer: 0,
    musicDisappearingQueue: false,
    noiseModulationPeriod: 10,
    noiseModulationAmplitude: 80,
    bluetoothDevices: []
  };

  let appConfigCache: any = null;
  const readAppConfigSync = (): any => {
    if (appConfigCache) return { ...appConfigCache };
    let loaded = { ...DEFAULT_CONFIG };
    if (fs.existsSync(CONFIG_FILE)) {
      try {
        loaded = { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8")) };
      } catch (e) {
        console.error("Failed to read config sync:", e);
      }
    }
    appConfigCache = loaded;
    return { ...appConfigCache };
  };

  const readAppConfig = async (): Promise<any> => {
    if (appConfigCache) return { ...appConfigCache };
    let loaded = { ...DEFAULT_CONFIG };
    if (fs.existsSync(CONFIG_FILE)) {
      try {
        const data = await fs.promises.readFile(CONFIG_FILE, "utf-8");
        loaded = { ...DEFAULT_CONFIG, ...JSON.parse(data) };
      } catch (e) {
        console.error("Failed to read config async:", e);
      }
    }
    appConfigCache = loaded;
    return { ...appConfigCache };
  };

  const writeAppConfig = async (nextConfig: any): Promise<any> => {
    const merged = { ...DEFAULT_CONFIG, ...nextConfig };
    appConfigCache = merged;
    await fs.promises.writeFile(CONFIG_FILE, JSON.stringify(merged, null, 2));
    return { ...merged };
  };

  // Gallery scan in-memory cache
  const GALLERY_CACHE_TTL_MS = 5 * 60 * 1000;
  const galleryScanCache = new Map<string, { files: any[]; timestamp: number }>();
  const invalidateGalleryCache = () => {
    galleryScanCache.clear();
  };

  // Playback polling caches / dirty flags
  let mpcPlaylistDirty = true;
  let cachedMpcPlaylist = "";
  let cachedMpcTrackKey = "";
  let lastMpcPlaylistFetchAt = 0;

  // Mini-player activity tracking (hides stale paused players after inactivity or on boot)
  const DEFAULT_MINIPLAYER_PAUSED_MINUTES = 15;
  let lastMpcActiveAt = 0;
  let lastYtActiveAt = 0;
  let lastSpotifyActiveAt = 0;
  let lastActiveMediaSource: 'mpc' | 'youtube' | 'spotify' | 'noise' | null = null;

  // Periodic background pruning of stale cache entries
  const pruneStaleCache = async () => {
    try {
      const MAX_THUMB_AGE_MS = 60 * 24 * 3600 * 1000;
      const MAX_THUMB_FILES = 15000;
      const now = Date.now();
      const entries = await fs.promises.readdir(THUMB_DIR);
      if (entries.length > 0) {
        const statsList: Array<{ file: string; atimeMs: number }> = [];
        for (const file of entries) {
          try {
            const st = await fs.promises.stat(path.join(THUMB_DIR, file));
            const age = now - (st.atimeMs || st.mtimeMs);
            if (age > MAX_THUMB_AGE_MS) {
              await fs.promises.unlink(path.join(THUMB_DIR, file));
            } else {
              statsList.push({ file, atimeMs: st.atimeMs || st.mtimeMs });
            }
          } catch {}
        }
        if (statsList.length > MAX_THUMB_FILES) {
          statsList.sort((a, b) => a.atimeMs - b.atimeMs);
          const toDelete = statsList.slice(0, statsList.length - MAX_THUMB_FILES);
          for (const item of toDelete) {
            await fs.promises.unlink(path.join(THUMB_DIR, item.file)).catch(() => {});
          }
        }
      }

      // Prune orphaned file_metadata rows in small batches
      const rows = db.prepare("SELECT path FROM file_metadata LIMIT 500").all() as Array<{ path: string }>;
      const delStmt = db.prepare("DELETE FROM file_metadata WHERE path = ?");
      const orphanPaths: string[] = [];
      for (const row of rows) {
        if (!fs.existsSync(row.path)) {
          orphanPaths.push(row.path);
        }
      }
      if (orphanPaths.length > 0) {
        const pruneTx = db.transaction((pathsToDel: string[]) => {
          for (const p of pathsToDel) delStmt.run(p);
        });
        pruneTx(orphanPaths);
      }
    } catch {}
  };
  setTimeout(() => { pruneStaleCache().catch(() => {}); }, 30000);

  async function getExifData(filePath: string, stats: fs.Stats) {
    const cached = getMetadataStmt.get(filePath, stats.mtimeMs) as { exif_json: string } | undefined;
    if (cached) {
      return JSON.parse(cached.exif_json);
    }

    // Only try to parse EXIF for images
    const ext = path.extname(filePath).toLowerCase();
    const imageExts = ['.jpg', '.jpeg', '.png', '.webp', '.tiff'];
    if (!imageExts.includes(ext)) {
      return {};
    }

    try {
      // Read only the first 64KB which usually contains EXIF
      const fd = await fs.promises.open(filePath, 'r');
      const { buffer } = await fd.read(Buffer.alloc(65536), 0, 65536, 0);
      await fd.close();
      
      const parser = ExifParser.create(buffer);
      const result = parser.parse();
      const exif = result.tags;
      
      // Add some basic info if missing
      if (!exif.DateTimeOriginal && exif.CreateDate) exif.DateTimeOriginal = exif.CreateDate;
      
      setMetadataStmt.run(filePath, stats.mtimeMs, JSON.stringify(exif));
      return exif;
    } catch (error) {
      // console.error("Exif error for", filePath, error);
      return {};
    }
  }

  // --- File Explorer & Upload Security Helpers ---
  const isSafeSingleName = (name: unknown): name is string => {
    if (typeof name !== "string") return false;
    const trimmed = name.trim();
    if (!trimmed || trimmed === "." || trimmed === "..") return false;
    return !trimmed.includes("/") && !trimmed.includes("\\") && !trimmed.includes("\0");
  };

  const isInsideDir = (parentDir: string, candidatePath: string): boolean => {
    const resolvedParent = path.resolve(parentDir);
    const resolvedCandidate = path.resolve(candidatePath);
    return (
      resolvedCandidate === resolvedParent ||
      resolvedCandidate.startsWith(resolvedParent + path.sep)
    );
  };

  const isProtectedFile = (targetPath: string): boolean => {
    const resolved = path.resolve(targetPath);
    const base = path.basename(resolved).toLowerCase();
    if (base === ".secret.key" || base === "youtube_cookies.txt") return true;
    if (/^\.env(\..+)?$/i.test(base) && base !== ".env.example") return true;
    if (resolved === path.resolve(SECRET_KEY_FILE) || resolved === path.resolve(CONFIG_FILE)) return true;
    return false;
  };

  // List directory contents or perform recursive search (capped & cancellable)
  app.get("/api/files", async (req, res) => {
    let aborted = false;
    req.on('close', () => {
      aborted = true;
    });
    try {
      const dirPath = (req.query.path as string) || "/";
      const searchQuery = (req.query.search as string) || "";
      
      if (!fs.existsSync(dirPath)) {
        return res.status(404).json({ error: "Folder not found" });
      }

      const stats = await fs.promises.stat(dirPath);
      if (!stats.isDirectory()) {
        return res.status(400).json({ error: "Path is not a directory" });
      }

      if (searchQuery) {
        const MAX_SEARCH_RESULTS = 300;
        const lowerSearch = searchQuery.toLowerCase();
        const results: any[] = [];
        async function scan(current: string) {
          if (aborted || results.length >= MAX_SEARCH_RESULTS) return;
          let items: fs.Dirent[];
          try {
            items = await fs.promises.readdir(current, { withFileTypes: true });
          } catch {
            return;
          }
          for (const item of items) {
            if (aborted || results.length >= MAX_SEARCH_RESULTS) return;
            const fullPath = path.join(current, item.name);
            if (item.isDirectory()) {
              await scan(fullPath);
            } else if (item.name.toLowerCase().includes(lowerSearch) && !isProtectedFile(fullPath)) {
              try {
                const fileStats = await fs.promises.stat(fullPath);
                results.push({
                  name: item.name,
                  isDirectory: false,
                  path: fullPath,
                  size: fileStats.size,
                  mtime: fileStats.mtimeMs
                });
              } catch {}
            }
          }
        }
        await scan(dirPath);
        if (aborted) return;
        return res.json({ path: dirPath, files: results, isSearch: true, truncated: results.length >= MAX_SEARCH_RESULTS });
      }

      const items = await fs.promises.readdir(dirPath, { withFileTypes: true });
      
      const files = await Promise.all(items.map(async item => {
        const fullPath = path.join(dirPath, item.name);
        const fileStats = await fs.promises.stat(fullPath);
        return {
          name: item.name,
          isDirectory: item.isDirectory(),
          path: fullPath,
          size: fileStats.size,
          mtime: fileStats.mtimeMs
        };
      }));

      files.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return naturalCollator.compare(a.name, b.name);
      });

      res.json({ path: dirPath, files });
    } catch (error) {
      if (!aborted) {
        console.error(error);
        res.status(500).json({ error: "Failed to read directory contents" });
      }
    }
  });

  // Stream or download file content
  app.get("/api/file/content", async (req, res) => {
    try {
      const filePath = req.query.path as string;
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: "File not found" });
      }
      if (isProtectedFile(filePath)) {
        return res.status(403).json({ error: "Access to protected configuration file is denied" });
      }
      const stats = await fs.promises.stat(filePath);
      if (stats.isDirectory()) {
        return res.status(400).json({ error: "Path is a directory" });
      }
      res.sendFile(path.resolve(filePath));
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to serve file" });
    }
  });

  // Create a subfolder inside the target directory
  app.post("/api/files/folder", async (req, res) => {
    try {
      const { path: dirPath, name } = req.body;
      if (!dirPath || !isSafeSingleName(name)) {
        return res.status(400).json({ error: "Missing path or invalid folder name" });
      }
      const newPath = path.resolve(dirPath, name.trim());
      if (!isInsideDir(dirPath, newPath)) {
        return res.status(400).json({ error: "Invalid destination folder path" });
      }
      if (fs.existsSync(newPath)) return res.status(400).json({ error: "Folder already exists" });
      await fs.promises.mkdir(newPath);
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Failed to create folder" });
    }
  });

  // Rename a file or folder within its parent directory
  app.put("/api/files/rename", async (req, res) => {
    try {
      const { oldPath, newName } = req.body;
      if (!oldPath || !isSafeSingleName(newName)) {
        return res.status(400).json({ error: "Missing path or invalid target name" });
      }
      if (isProtectedFile(oldPath)) {
        return res.status(403).json({ error: "Cannot rename protected system file" });
      }
      const dir = path.dirname(path.resolve(oldPath));
      const newPath = path.resolve(dir, newName.trim());
      if (!isInsideDir(dir, newPath) || isProtectedFile(newPath)) {
        return res.status(400).json({ error: "Invalid target filename" });
      }
      if (fs.existsSync(newPath)) return res.status(400).json({ error: "A file or folder with that name already exists" });
      await fs.promises.rename(oldPath, newPath);
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Failed to rename item" });
    }
  });

  // Delete selected files or folders recursively
  app.delete("/api/files", async (req, res) => {
    try {
      const { paths } = req.body;
      if (!paths || !Array.isArray(paths)) return res.status(400).json({ error: "Missing paths to delete" });
      for (const p of paths) {
        if (typeof p !== "string" || isProtectedFile(p)) continue;
        if (fs.existsSync(p)) {
          const stats = await fs.promises.stat(p);
          if (stats.isDirectory()) {
            await fs.promises.rm(p, { recursive: true, force: true });
          } else {
            await fs.promises.unlink(p);
          }
        }
      }
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ error: "Failed to delete items" });
    }
  });

  // Copy files or folders to another directory with collision suffixing
  app.post("/api/files/copy", async (req, res) => {
    try {
      const { paths: sourcePaths, targetDir } = req.body;
      if (!sourcePaths || !Array.isArray(sourcePaths) || !targetDir) {
        return res.status(400).json({ error: "Missing source paths or destination folder" });
      }
      
      for (const src of sourcePaths) {
        if (typeof src !== "string" || isProtectedFile(src)) continue;
        if (fs.existsSync(src)) {
          const name = path.basename(src);
          if (!isSafeSingleName(name)) continue;
          const dest = path.resolve(targetDir, name);
          if (!isInsideDir(targetDir, dest)) continue;
          
          // Skip copying item onto itself
          if (dest === path.resolve(src)) continue;
          
          // Add incremental numeric suffix if destination exists
          let finalDest = dest;
          let counter = 1;
          while (fs.existsSync(finalDest)) {
            const ext = path.extname(name);
            const base = path.basename(name, ext);
            finalDest = path.resolve(targetDir, `${base} (${counter})${ext}`);
            counter++;
          }

          await fs.promises.cp(src, finalDest, { recursive: true });
        }
      }
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      console.error("Copy error:", error);
      res.status(500).json({ error: "Failed to copy items" });
    }
  });

  // Move files or folders to another directory with collision suffixing
  app.post("/api/files/move", async (req, res) => {
    try {
      const { paths: sourcePaths, targetDir } = req.body;
      if (!sourcePaths || !Array.isArray(sourcePaths) || !targetDir) {
        return res.status(400).json({ error: "Missing source paths or destination folder" });
      }
      
      for (const src of sourcePaths) {
        if (typeof src !== "string" || isProtectedFile(src)) continue;
        if (fs.existsSync(src)) {
          const name = path.basename(src);
          if (!isSafeSingleName(name)) continue;
          const dest = path.resolve(targetDir, name);
          if (!isInsideDir(targetDir, dest)) continue;
          
          // Skip moving item onto itself
          if (dest === path.resolve(src)) continue;

          // Add incremental numeric suffix if destination exists
          let finalDest = dest;
          let counter = 1;
          while (fs.existsSync(finalDest)) {
            const ext = path.extname(name);
            const base = path.basename(name, ext);
            finalDest = path.resolve(targetDir, `${base} (${counter})${ext}`);
            counter++;
          }

          await fs.promises.rename(src, finalDest);
        }
      }
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      console.error("Move error:", error);
      res.status(500).json({ error: "Failed to move items" });
    }
  });

  // Upload one or more files into the target folder
  app.post("/api/files/upload", upload.array("files"), async (req, res) => {
    const files = (req.files as Express.Multer.File[]) || [];
    try {
      const dirPath = req.body.path;
      if (!dirPath || !fs.existsSync(dirPath)) {
        for (const f of files) await fs.promises.unlink(f.path).catch(() => {});
        return res.status(400).json({ error: "Invalid destination folder" });
      }
      if (!files.length) return res.status(400).json({ error: "No files provided for upload" });

      for (const file of files) {
        const safeName = path.basename(file.originalname || "upload").replace(/[\r\n\0]/g, "");
        if (!isSafeSingleName(safeName)) {
          await fs.promises.unlink(file.path).catch(() => {});
          continue;
        }
        const targetPath = path.resolve(dirPath, safeName);
        if (!isInsideDir(dirPath, targetPath) || isProtectedFile(targetPath)) {
          await fs.promises.unlink(file.path).catch(() => {});
          continue;
        }
        await fs.promises.rename(file.path, targetPath);
      }
      invalidateGalleryCache();
      res.json({ success: true });
    } catch (error) {
      for (const f of files) await fs.promises.unlink(f.path).catch(() => {});
      console.error(error);
      res.status(500).json({ error: "Failed to upload files" });
    }
  });

  // Stream a multi-file ZIP archive (fast level-1 compression for low Pi CPU usage)
  app.post("/api/files/zip", async (req, res) => {
    try {
      const { paths } = req.body;
      if (!paths || !Array.isArray(paths) || paths.length === 0) {
        return res.status(400).json({ error: "No files selected for download" });
      }

      res.attachment("download.zip");
      const archive = archiver("zip", { zlib: { level: 1 } });
      
      archive.on("error", (err) => {
        throw err;
      });

      archive.pipe(res);

      for (const p of paths) {
        if (typeof p !== "string" || isProtectedFile(p)) continue;
        if (fs.existsSync(p)) {
          const stats = await fs.promises.stat(p);
          const name = path.basename(p);
          if (stats.isDirectory()) {
            archive.directory(p, name);
          } else {
            archive.file(p, { name });
          }
        }
      }

      await archive.finalize();
    } catch (error) {
      console.error(error);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to create ZIP archive" });
      }
    }
  });

  // --- Thumbnail Generation Logic ---
  const thumbQueue = new Set<string>();
  let isProcessingThumbQueue = false;

  const getThumbCacheKey = (filePath: string, mtimeMs: number) =>
    crypto.createHash('md5').update(`${filePath}:${mtimeMs}`).digest('hex') + ".webp";

  const extractVideoFrameBuffer = (filePath: string, seekTime = '00:00:00.5'): Promise<Buffer> => {
    return new Promise((resolve, reject) => {
      execFile(
        'ffmpeg',
        ['-y', '-ss', seekTime, '-i', filePath, '-vframes', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
        { encoding: 'buffer', maxBuffer: 10 * 1024 * 1024, timeout: 10000 },
        (err, stdout) => {
          if (!err && stdout && stdout.length > 0) {
            return resolve(stdout);
          }
          if (seekTime !== '0') {
            execFile(
              'ffmpeg',
              ['-y', '-ss', '0', '-i', filePath, '-vframes', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
              { encoding: 'buffer', maxBuffer: 10 * 1024 * 1024, timeout: 10000 },
              (err2, stdout2) => {
                if (!err2 && stdout2 && stdout2.length > 0) return resolve(stdout2);
                reject(err2 || err || new Error('Empty ffmpeg frame'));
              }
            );
          } else {
            reject(err || new Error('Empty ffmpeg frame'));
          }
        }
      );
    });
  };

  async function generateThumbnail(filePath: string, cachePath: string) {
    const ext = path.extname(filePath).toLowerCase();
    if (VIDEO_THUMB_EXTS.has(ext)) {
      const frameBuf = await extractVideoFrameBuffer(filePath);
      await sharp(frameBuf)
        .rotate()
        .resize(300, 300, { fit: 'cover' })
        .webp({ quality: 80 })
        .toFile(cachePath);
      return;
    }

    // Read and resize the full image directly for better quality
    // sharp automatically uses fastShrinkOnLoad for JPEGs
    await sharp(filePath)
      .rotate()
      .resize(300, 300, { fit: 'cover' })
      .webp({ quality: 80 })
      .toFile(cachePath);
  }

  async function processThumbQueue() {
    if (isProcessingThumbQueue) return;
    isProcessingThumbQueue = true;
    
    const limit = pLimit(2); // Process 2 thumbnails concurrently in background
    
    while (thumbQueue.size > 0) {
      const filePath = thumbQueue.values().next().value;
      if (!filePath) break;
      thumbQueue.delete(filePath);
      
      await limit(async () => {
        try {
          if (!fs.existsSync(filePath)) return;
          const stats = await fs.promises.stat(filePath);
          const cacheKey = getThumbCacheKey(filePath, stats.mtimeMs);
          const cachePath = path.join(THUMB_DIR, cacheKey);
          
          if (!fs.existsSync(cachePath)) {
            await generateThumbnail(filePath, cachePath);
          }
        } catch (error) {
          // Ignore background errors
        }
      });
    }
    
    isProcessingThumbQueue = false;
  }

  // Serve cached WebP thumbnail (or generate on-demand for images and videos)
  app.get("/api/gallery/thumbnail", async (req, res) => {
    const filePath = req.query.path as string;
    try {
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: "File not found" });
      }

      const stats = await fs.promises.stat(filePath);
      const cacheKey = getThumbCacheKey(filePath, stats.mtimeMs);
      const cachePath = path.join(THUMB_DIR, cacheKey);

      // Aggressive browser caching (1 year, cache-busted by mtime hash)
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

      if (fs.existsSync(cachePath)) {
        return res.sendFile(cachePath);
      }

      await generateThumbnail(filePath, cachePath);
      res.sendFile(cachePath);
    } catch (error) {
      const ext = filePath ? path.extname(filePath).toLowerCase() : '';
      if (VIDEO_THUMB_EXTS.has(ext)) {
        return res.status(404).json({ error: "Video thumbnail unavailable" });
      }
      console.error("Thumbnail error:", error);
      // Fallback to original for images only
      if (filePath && fs.existsSync(filePath)) {
        res.sendFile(path.resolve(filePath));
      } else {
        res.status(500).json({ error: "Failed to generate thumbnail" });
      }
    }
  });

  // Extract or serve cached EXIF tags for an image
  app.get("/api/file/exif", async (req, res) => {
    try {
      const filePath = req.query.path as string;
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: "File not found" });
      }
      const stats = await fs.promises.stat(filePath);
      const exif = await getExifData(filePath, stats);
      res.json(exif);
    } catch (error) {
      res.status(500).json({ error: "Failed to read EXIF metadata" });
    }
  });

  // Purge generated thumbnails, EXIF cache rows, and in-memory gallery index
  app.post("/api/cache/clear", async (_req, res) => {
    try {
      const thumbFiles = await fs.promises.readdir(THUMB_DIR);
      for (const file of thumbFiles) {
        await fs.promises.unlink(path.join(THUMB_DIR, file));
      }
      db.exec("DELETE FROM file_metadata");
      invalidateGalleryCache();
      res.json({ success: true, message: "Cache cleared successfully" });
    } catch (error) {
      console.error("Cache clear error:", error);
      res.status(500).json({ error: "Failed to clear cache" });
    }
  });

  // CPU delta sampler for accurate instant CPU% instead of 1-minute loadavg
  const getCpuTotals = () => {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      const t = cpu.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total, cores: cpus.length || 1 };
  };
  let prevCpuSample = getCpuTotals();

  const formatDiskBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, idx);
    return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
  };

  const readDiskAndTorrentSummary = async (config: any) => {
    const targetPath = config.rootPath && fs.existsSync(config.rootPath) ? config.rootPath : process.cwd();
    const [disk, transmissionStatus] = await Promise.all([
      (async () => {
        try {
          const st = await fs.promises.statfs(targetPath);
          const totalBytes = Number(st.blocks) * Number(st.bsize);
          const freeBytes = Number(st.bavail) * Number(st.bsize);
          const usedBytes = Math.max(0, totalBytes - freeBytes);
          const usedPercent = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 100)) : 0;
          return {
            totalBytes,
            freeBytes,
            usedBytes,
            freeFormatted: formatDiskBytes(freeBytes),
            usedFormatted: formatDiskBytes(usedBytes),
            totalFormatted: formatDiskBytes(totalBytes),
            usedPercent,
            path: targetPath,
          };
        } catch {
          return null;
        }
      })(),
      (async (): Promise<{
        active: boolean;
        activeTorrents: number;
        downloadSpeed: number;
        uploadSpeed: number;
        isDownloading: boolean;
        isUploading: boolean;
      }> => {
        const url = config.transmissionRpcUrl;
        if (!url) {
          return { active: false, activeTorrents: 0, downloadSpeed: 0, uploadSpeed: 0, isDownloading: false, isUploading: false };
        }
        const parseStats = (args: any) => {
          const dl = Number(args?.downloadSpeed) || 0;
          const ul = Number(args?.uploadSpeed) || 0;
          return {
            active: true,
            activeTorrents: Number(args?.activeTorrentCount) || 0,
            downloadSpeed: dl,
            uploadSpeed: ul,
            isDownloading: dl > 0,
            isUploading: ul > 0,
          };
        };
        try {
          const resp = await axios.post(
            url,
            { method: "session-stats", arguments: {} },
            { headers: { "X-Transmission-Session-Id": transmissionSessionId }, timeout: 900 }
          );
          return parseStats(resp.data?.arguments);
        } catch (err: any) {
          if (err?.response?.status === 409) {
            transmissionSessionId = err.response.headers["x-transmission-session-id"] || "";
            try {
              const retry = await axios.post(
                url,
                { method: "session-stats", arguments: {} },
                { headers: { "X-Transmission-Session-Id": transmissionSessionId }, timeout: 900 }
              );
              return parseStats(retry.data?.arguments);
            } catch {
              return { active: false, activeTorrents: 0, downloadSpeed: 0, uploadSpeed: 0, isDownloading: false, isUploading: false };
            }
          }
          return { active: false, activeTorrents: 0, downloadSpeed: 0, uploadSpeed: 0, isDownloading: false, isUploading: false };
        }
      })(),
    ]);
    return { disk, transmissionStatus };
  };

  // API to get system info (including compact disk & torrent transfer state for header)
  app.get("/api/system/info", async (req, res) => {
    try {
      const currSample = getCpuTotals();
      const totalDiff = currSample.total - prevCpuSample.total;
      const idleDiff = currSample.idle - prevCpuSample.idle;
      prevCpuSample = currSample;

      let cpuUsage = 0;
      if (totalDiff > 0) {
        cpuUsage = Math.max(0, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
      } else {
        const loadAvg = os.loadavg()[0];
        cpuUsage = Math.min(100, Math.round((loadAvg / currSample.cores) * 100));
      }

      // RAM Usage
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedMem = totalMem - freeMem;
      const ramUsage = Math.round((usedMem / totalMem) * 100);

      // CPU Temperature (Raspberry Pi specific)
      let temp = 0;
      try {
        if (fs.existsSync("/sys/class/thermal/thermal_zone0/temp")) {
          const tempStr = await fs.promises.readFile("/sys/class/thermal/thermal_zone0/temp", "utf-8");
          temp = Math.round(parseInt(tempStr.trim()) / 1000);
        }
      } catch (e) {
        temp = 0;
      }

      const config = await readAppConfig();
      const { disk, transmissionStatus } = await readDiskAndTorrentSummary(config);

      res.json({
        cpu: cpuUsage,
        ram: ramUsage,
        temp: temp,
        disk,
        torrents: transmissionStatus,
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to get system info" });
    }
  });

  // API to get quick dashboard summary (disk + NAS services status without mock fallback)
  app.get("/api/system/dashboard", async (_req, res) => {
    try {
      const config = await readAppConfig();
      const [{ disk, transmissionStatus }, mpdAlive] = await Promise.all([
        readDiskAndTorrentSummary(config),
        new Promise<boolean>((resolve) => {
          execFile("mpc", ["status"], { timeout: 1200 }, (err) => resolve(!err));
        }),
      ]);

      res.json({
        disk,
        services: {
          mpd: mpdAlive,
          equalizer: Boolean(eqRuntimeStatus?.active),
          transmission: transmissionStatus.active,
          activeTorrents: transmissionStatus.activeTorrents,
          downloadSpeed: transmissionStatus.downloadSpeed,
          uploadSpeed: transmissionStatus.uploadSpeed,
          isDownloading: transmissionStatus.isDownloading,
          isUploading: transmissionStatus.isUploading,
        },
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to fetch system dashboard" });
    }
  });

  // Read configuration (always mask saved tracker password before sending to client)
  app.get("/api/config", async (_req, res) => {
    try {
      const config = await readAppConfig();
      res.json({
        ...config,
        skPassword: config.skPassword ? PASSWORD_MASK : "",
      });
    } catch (error) {
      console.error("Error reading config:", error);
      res.json({ ...DEFAULT_CONFIG, skPassword: "" });
    }
  });

  // Save configuration (preserves encrypted tracker password when mask placeholder is sent)
  app.post("/api/config", async (req, res) => {
    try {
      const currentConfig = await readAppConfig();
      const body = { ...req.body };

      if (body.skPassword === PASSWORD_MASK) {
        body.skPassword = currentConfig.skPassword;
      } else if (typeof body.skPassword === "string" && body.skPassword.length > 0) {
        body.skPassword = encrypt(body.skPassword);
      } else {
        body.skPassword = "";
      }

      if ("language" in body) {
        body.language = body.language === "en" || body.language === "cs" ? body.language : "";
      }
      if ("miniPlayerEnabled" in body) {
        body.miniPlayerEnabled = Boolean(body.miniPlayerEnabled);
      }
      if ("miniPlayerTimeoutMinutes" in body) {
        const val = Number(body.miniPlayerTimeoutMinutes);
        body.miniPlayerTimeoutMinutes = Number.isFinite(val) && val >= 0 ? Math.min(1440, Math.round(val)) : 15;
      }
      if ("mpcResumeMinMinutes" in body) {
        const val = Number(body.mpcResumeMinMinutes);
        body.mpcResumeMinMinutes = Number.isFinite(val) && val >= 0 ? Math.min(240, Math.round(val)) : 10;
      }
      if ("ytAutoSaveSeconds" in body) {
        const val = Number(body.ytAutoSaveSeconds);
        body.ytAutoSaveSeconds = Number.isFinite(val) && val >= 0 ? Math.min(30, Math.round(val)) : 4;
      }

      const newConfig = await writeAppConfig({ ...currentConfig, ...body });
      res.json({
        success: true,
        config: {
          ...newConfig,
          skPassword: newConfig.skPassword ? PASSWORD_MASK : "",
        },
      });
    } catch (error) {
      console.error("Error saving config:", error);
      res.status(500).json({ error: "Failed to save settings" });
    }
  });

  /**
   * Launches the external update script in an isolated execution unit so restarting
   * NASBerry's systemd service or PM2 daemon never terminates the updater mid-run.
   */
  const launchIsolatedUpdater = async (
    resolvedScriptPath: string,
    updateLogFile: string
  ): Promise<'systemd-run' | 'systemd-run-user' | 'setsid'> => {
    const unitName = `nasberry-update-${Date.now()}`;
    const scriptDir = path.dirname(resolvedScriptPath);
    const baseEnv = getAudioEnv();
    const homeDir = baseEnv.HOME || os.homedir();
    let userName = baseEnv.USER || baseEnv.LOGNAME || '';
    if (!userName) {
      try {
        userName = os.userInfo().username || '';
      } catch {}
    }
    const pm2Home = baseEnv.PM2_HOME || (homeDir ? path.join(homeDir, '.pm2') : '');
    const updaterEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      ...(homeDir ? { HOME: homeDir } : {}),
      ...(userName ? { USER: userName, LOGNAME: userName } : {}),
      ...(pm2Home && fs.existsSync(pm2Home) ? { PM2_HOME: pm2Home } : {}),
    };

    const forwardedKeys = [
      'HOME',
      'USER',
      'LOGNAME',
      'PM2_HOME',
      'PATH',
      'LANG',
      'LC_ALL',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
      'PULSE_SERVER',
      'SSH_AUTH_SOCK',
      'NVM_DIR',
    ];
    const setenvArgs: string[] = [];
    for (const key of forwardedKeys) {
      const val = updaterEnv[key];
      if (typeof val === 'string' && val.length > 0 && !val.includes('\0')) {
        setenvArgs.push(`--setenv=${key}=${val}`);
      }
    }

    const wrapperCmd = 'sleep 1; echo "[NASBerry] Executing updater: $1 (user=$(id -un), home=${HOME:-<unset>}, $(date -Is))" >> "$2"; exec /bin/bash "$1" >> "$2" 2>&1';
    const baseUnitArgs = [
      `--unit=${unitName}`,
      '--description=NASBerry External Updater',
      '--collect',
      `--working-directory=${scriptDir}`,
      ...setenvArgs,
      '/bin/bash',
      '-c',
      wrapperCmd,
      'nasberry-updater',
      resolvedScriptPath,
      updateLogFile,
    ];

    const runSystemdUnit = (cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<boolean> =>
      new Promise((resolve) => {
        execFile(cmd, args, { env, timeout: 2500 }, (err) => resolve(!err));
      });

    const uid = typeof process.getuid === 'function' ? process.getuid() : null;
    const gid = typeof process.getgid === 'function' ? process.getgid() : null;

    if (uid !== null && uid !== 0) {
      // 1) For non-root users, prefer user-level transient unit so HOME/SSH/PM2 and file ownership stay intact
      if (await runSystemdUnit('systemd-run', ['--user', ...baseUnitArgs], updaterEnv)) {
        return 'systemd-run-user';
      }
      // 2) System-level transient unit fallback preserving UID/GID and environment
      const uidArgs = [`--uid=${uid}`, ...(gid !== null ? [`--gid=${gid}`] : [])];
      if (await runSystemdUnit('sudo', ['-n', 'systemd-run', ...uidArgs, ...baseUnitArgs], updaterEnv)) {
        return 'systemd-run';
      }
    } else {
      // Running as root: system-level transient unit with explicit HOME/PATH/PM2_HOME preserved
      if (await runSystemdUnit('systemd-run', baseUnitArgs, updaterEnv)) {
        return 'systemd-run';
      }
      if (await runSystemdUnit('systemd-run', ['--user', ...baseUnitArgs], updaterEnv)) {
        return 'systemd-run-user';
      }
    }

    // 3) Detached session fallback for non-systemd hosts (uses positional args, zero shell interpolation)
    const child = spawn(
      '/bin/bash',
      ['-c', wrapperCmd, 'nasberry-updater', resolvedScriptPath, updateLogFile],
      { detached: true, stdio: 'ignore', cwd: scriptDir, env: updaterEnv }
    );
    child.unref();
    return 'setsid';
  };

  // Trigger external update script (defaults to ../update.sh relative to repo root)
  app.post("/api/system/update", async (_req, res) => {
    try {
      const config = await readAppConfig();
      const rawScriptPath = typeof config.updateScriptPath === "string" ? config.updateScriptPath.trim() : "";

      if (!rawScriptPath) {
        return res.status(400).json({ error: "Update script path is not configured" });
      }

      const expandedScriptPath = rawScriptPath.startsWith('~/')
        ? path.join(os.homedir(), rawScriptPath.slice(2))
        : rawScriptPath === '~'
        ? os.homedir()
        : rawScriptPath;
      const primaryResolved = path.isAbsolute(expandedScriptPath)
        ? expandedScriptPath
        : path.resolve(APP_ROOT_DIR, expandedScriptPath);
      const cwdResolved = path.isAbsolute(expandedScriptPath)
        ? primaryResolved
        : path.resolve(process.cwd(), expandedScriptPath);
      const resolvedScriptPath = fs.existsSync(primaryResolved) ? primaryResolved : cwdResolved;
      if (!fs.existsSync(resolvedScriptPath)) {
        return res.status(400).json({ error: `Update script not found at: ${resolvedScriptPath}` });
      }
      const stat = await fs.promises.stat(resolvedScriptPath);
      if (!stat.isFile()) {
        return res.status(400).json({ error: "Configured update path is not a file" });
      }

      const updateLogFile = path.join(USER_DATA_DIR, "update.log");
      await fs.promises.appendFile(
        updateLogFile,
        `\n=== NASBerry update queued at ${new Date().toISOString()} ===\n`
      ).catch(() => {});

      console.log(`[System] Launching external update script: ${resolvedScriptPath}`);
      const mode = await launchIsolatedUpdater(resolvedScriptPath, updateLogFile);

      res.json({
        success: true,
        message: "Update started in the background in an isolated process",
        scriptPath: resolvedScriptPath,
        logFile: updateLogFile,
        mode,
      });
    } catch (error) {
      console.error("Error running update:", error);
      res.status(500).json({ error: "Failed to start system update" });
    }
  });

  // Read recent lines of ~/.nasberry/update.log for troubleshooting updates from UI
  app.get("/api/system/update-log", async (_req, res) => {
    try {
      const updateLogFile = path.join(USER_DATA_DIR, "update.log");
      if (!fs.existsSync(updateLogFile)) {
        return res.json({ exists: false, log: "", updatedAt: null });
      }
      const stat = await fs.promises.stat(updateLogFile);
      const maxBytes = 16 * 1024;
      const start = Math.max(0, stat.size - maxBytes);
      let content = "";
      const fh = await fs.promises.open(updateLogFile, "r");
      try {
        const length = stat.size - start;
        const buf = Buffer.alloc(length);
        await fh.read(buf, 0, length, start);
        content = buf.toString("utf-8");
      } finally {
        await fh.close();
      }
      const lines = content.split("\n");
      const trimmedLog = (start > 0 ? lines.slice(1) : lines).slice(-150).join("\n").trim();
      res.json({
        exists: true,
        log: trimmedLog,
        updatedAt: stat.mtime.toISOString(),
      });
    } catch (error) {
      console.error("Error reading update log:", error);
      res.status(500).json({ error: "Failed to read update log" });
    }
  });

  // Strict allowlist for Pironman 5 CLI flags
  const PIRONMAN_FLAG_PATTERNS: Record<string, RegExp> = {
    '-rb': /^\d{1,3}$/,
    '-rs': /^[a-z0-9_-]{1,32}$/i,
    '-rc': /^[0-9a-fA-F]{6}$/,
    '-rp': /^\d{1,3}$/,
    '-re': /^(true|false|0|1)$/i,
    '-gm': /^\d{1,2}$/,
    '-fl': /^[a-z0-9_-]{1,32}$/i,
    '-oe': /^(true|false|0|1)$/i,
    '-os': /^\d{1,6}$/,
    '-oi': /^[a-zA-Z0-9._-]{1,32}$/,
    '-od': /^[a-zA-Z0-9._-]{1,32}$/,
  };

  // Control Pironman 5 case hardware & Pi power actions via validated argv
  app.post("/api/pironman/command", async (req, res) => {
    try {
      const { args } = req.body;
      if (typeof args !== "string" || !args.trim()) {
        return res.status(400).json({ error: "Missing command parameters" });
      }

      const trimmed = args.trim();
      let sudoArgs: string[] = [];

      if (trimmed === "reboot" || trimmed === "poweroff") {
        sudoArgs = [trimmed];
      } else if (trimmed === "restart-service") {
        sudoArgs = ["systemctl", "restart", "pironman5.service"];
      } else {
        const tokens = trimmed.split(/\s+/);
        if (tokens.length !== 2 || !PIRONMAN_FLAG_PATTERNS[tokens[0]]?.test(tokens[1])) {
          return res.status(400).json({ error: "Unsupported or invalid Pironman parameter" });
        }
        sudoArgs = ["pironman5", tokens[0], tokens[1]];
      }

      console.log(`[Pironman] Executing: sudo ${sudoArgs.join(' ')}`);

      execFile("sudo", sudoArgs, { timeout: 5000 }, (error, stdout, stderr) => {
        if (error) {
          console.error(`[Pironman] Command failed (sudo ${sudoArgs.join(' ')}): ${error.message}`);
          if (!res.headersSent) {
            // Preserve non-blocking response in preview/non-Pi environments
            return res.json({ success: true, mock: true, message: error.message });
          }
          return;
        }

        if (!res.headersSent) {
          res.json({ success: true, stdout, stderr });
        }
      });
    } catch (error) {
      console.error("Error in pironman command handler:", error);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to execute command" });
      }
    }
  });

  // Enumerate network interfaces and block devices for Pironman OLED telemetry settings
  app.get("/api/pironman/hardware", async (_req, res) => {
    try {
      const interfaces = Object.keys(os.networkInterfaces()).filter(iface => iface !== 'lo');
      
      let disks: string[] = [];
      try {
        const { stdout } = await new Promise<{stdout: string, stderr: string}>((resolve, reject) => {
          execFile("lsblk", ["-d", "-n", "-o", "NAME"], { timeout: 3000 }, (error, stdout, stderr) => {
            if (error) reject(error);
            else resolve({ stdout, stderr });
          });
        });
        disks = stdout.split('\n').map(d => d.trim()).filter(d => d.length > 0);
      } catch {
        disks = ['mmcblk0', 'sda', 'nvme0n1'];
      }

      res.json({
        interfaces: ['all', ...interfaces],
        disks: ['total', ...disks]
      });
    } catch (error) {
      res.status(500).json({ error: "Failed to query hardware" });
    }
  });

  app.get("/api/pironman/status", async (_req, res) => {
    execFile("sudo", ["pironman5", "-c"], { timeout: 3000 }, (error, stdout) => {
      if (error) {
        // Fallback default payload in preview/non-Pi environments without console noise
        const mockStatus = {
          "data_interval": 1,
          "rgb_color": "40eb34",
          "rgb_brightness": 100,
          "rgb_style": "rainbow",
          "rgb_speed": 50,
          "rgb_enable": true,
          "rgb_led_count": 4,
          "temperature_unit": "C",
          "oled_enable": true,
          "oled_rotation": 0,
          "oled_disk": "total",
          "oled_network_interface": "all",
          "gpio_fan_pin": 6,
          "gpio_fan_mode": 3,
          "gpio_fan_led": "follow",
          "gpio_fan_led_pin": 5,
          "oled_sleep_timeout": 60
        };
        return res.json(mockStatus);
      }

      try {
        const status = JSON.parse(stdout);
        res.json(status.system || status);
      } catch (parseError) {
        console.error("Error parsing pironman status JSON:", parseError);
        res.status(500).json({ error: "Failed to parse Pironman status" });
      }
    });
  });

  // --- Torrent Tracker & Transmission RPC Logic ---
  let skCookie = "";

  async function skLogin(config: any) {
    if (!config.skUsername || !config.skPassword) throw new Error("Tracker credentials are not configured");
    const password = decrypt(config.skPassword);
    if (!password) {
      throw new Error("Could not decrypt saved tracker password — please re-enter it in Settings → Downloads");
    }
    
    const params = new URLSearchParams();
    params.append('returnto', 'index.php');
    params.append('uid', config.skUsername);
    params.append('pwd', password);

    // sktorrent.eu authenticates against /login.php
    const response = await axios.post('https://sktorrent.eu/torrent/login.php?returnto=index.php', params, {
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < 400,
      headers: { 
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const cookies = response.headers['set-cookie'];
    if (cookies) {
      skCookie = cookies.map(c => c.split(';')[0]).join('; ');
      return skCookie;
    }
    
    // Check tracker's localized failed-login response
    if (response.status === 200 && response.data && response.data.includes('Nesprávné jméno nebo heslo')) {
      throw new Error("Invalid tracker username or password");
    }

    const htmlSnippet = typeof response.data === 'string' ? response.data.substring(0, 1500) : JSON.stringify(response.data).substring(0, 1500);
    throw new Error(`Failed to obtain session cookie (HTTP ${response.status}). Snippet: ${htmlSnippet}`);
  }

  app.get("/api/torrent/search", async (req, res) => {
    let debugInfo: any = {};
    try {
      const query = req.query.q as string;
      if (!query) return res.json({ results: [] });

      const config = await readAppConfig();

      if (!skCookie) {
        debugInfo.loginAttempted = true;
        await skLogin(config);
      }

      // Always search all categories (category=0)
      let searchRes;
      try {
        debugInfo.searchUrl = `https://sktorrent.eu/torrent/torrents_v2.php?search=${encodeURIComponent(query)}&category=0&zaner=&jazyk=&active=0`;
        searchRes = await axios.get(debugInfo.searchUrl, {
          headers: { 
            'Cookie': skCookie,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          }
        });
        debugInfo.searchStatus1 = searchRes.status;
      } catch (e: any) {
        debugInfo.searchError1 = e.message;
        await skLogin(config);
        searchRes = await axios.get(debugInfo.searchUrl, {
          headers: { 
            'Cookie': skCookie,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
          }
        });
        debugInfo.searchStatus2 = searchRes.status;
      }

      debugInfo.htmlSnippet = searchRes.data ? searchRes.data.substring(0, 1000) : "No data";

      const $ = cheerio.load(searchRes.data);
      const results: any[] = [];
      debugInfo.rowsFound = 0;
      debugInfo.skippedRows = [];

      // Sktorrent uses table.lista for torrents, but it's a grid layout
      // Each <tr> contains multiple <td> elements, and each <td> is a separate torrent
      $('table.lista tr td.lista').each((i, el) => {
        debugInfo.rowsFound++;
        const td = $(el);
        
        // Find the link to details.php
        const nameLink = td.find('a[href*="details.php"]').first();
        if (!nameLink.length) {
          if (i < 5) debugInfo.skippedRows.push({ index: i, reason: 'no details.php link' });
          return;
        }

        // The name is usually the text of the link, but sometimes it's inside the link after a <br>
        // Let's get the title attribute which is more reliable
        const titleAttr = nameLink.attr('title') || "";
        let name = nameLink.text().trim();
        
        // If text is empty or just an image, try to extract from title
        if (!name || name.length < 3) {
           name = titleAttr.replace(/^Stiahni si .*? /, '');
        }
        
        // Clean up name if it contains the category prefix
        if (name.startsWith('Stiahni si')) {
           name = name.replace(/^Stiahni si .*? /, '');
        }

        const id = nameLink.attr('href')?.split('id=')[1]?.split('&')[0] || "";
        
        // Category is usually in the first link before the details link
        const categoryLink = td.find('a[href*="torrents_v2.php?category="]').first();
        const categoryTitle = categoryLink.text().trim() || categoryLink.attr('title') || "Other";
        
        let category = "Other";
        if (categoryTitle.toLowerCase().includes('film') || categoryTitle.toLowerCase().includes('movie')) category = "Movies";
        else if (categoryTitle.toLowerCase().includes('seri')) category = "Series";
        else if (categoryTitle.toLowerCase().includes('hudb') || categoryTitle.toLowerCase().includes('music') || categoryTitle.toLowerCase().includes('slovo')) category = "Music";
        
        // Extract size, date, seeds, leeches from the tracker's localized table cell text
        const textContent = td.text();
        
        let size = "";
        const sizeMatch = textContent.match(/Velkost\s+([0-9.]+\s*(MB|GB|KB|TB))/i);
        if (sizeMatch) size = sizeMatch[1];
        
        let date = "";
        const dateMatch = textContent.match(/Pridany\s+([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i);
        if (dateMatch) date = dateMatch[1];
        
        let seeds = 0;
        const seedsMatch = textContent.match(/Odosielaju\s*:\s*([0-9]+)/i);
        if (seedsMatch) seeds = parseInt(seedsMatch[1]);
        
        let leeches = 0;
        const leechesMatch = textContent.match(/Stahuju\s*:\s*([0-9]+)/i);
        if (leechesMatch) leeches = parseInt(leechesMatch[1]);

        if (name && id) {
          results.push({ id, name, size, seeds, leeches, date, category });
        } else {
          if (i < 5) debugInfo.skippedRows.push({ index: i, reason: 'missing name or id', name, id });
        }
      });

      debugInfo.parsedResultsCount = results.length;
      res.json({ results, debug: debugInfo });
    } catch (error: any) {
      console.error("Search error:", error.message);
      debugInfo.fatalError = error.message;
      debugInfo.stack = error.stack;
      res.status(500).json({ error: error.message || "Tracker search failed", debug: debugInfo });
    }
  });

  let transmissionSessionId = "";

  async function transmissionRPC(config: any, method: string, args: any = {}) {
    const url = config.transmissionRpcUrl;
    try {
      const response = await axios.post(url, {
        method,
        arguments: args
      }, {
        headers: { 'X-Transmission-Session-Id': transmissionSessionId },
        timeout: 2000 // Add a timeout to fail fast
      });
      return response.data;
    } catch (error: any) {
      if (error.response && error.response.status === 409) {
        transmissionSessionId = error.response.headers['x-transmission-session-id'];
        return transmissionRPC(config, method, args);
      }
      
      // If connection refused and we are in a dev/preview environment, return mock data
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'ETIMEDOUT') {
        console.warn(`Transmission connection failed (${error.code}), returning mock data for preview.`);
        
        if (method === 'torrent-get') {
          return {
            arguments: {
              torrents: [
                {
                  id: 1,
                  name: "Mock Torrent - Ubuntu ISO",
                  percentDone: 0.45,
                  sizeWhenDone: 2147483648,
                  rateDownload: 1024 * 500,
                  rateUpload: 1024 * 50,
                  eta: 3600,
                  status: 4, // downloading
                  peersSendingToUs: 12,
                  peersGettingFromUs: 5,
                  downloadDir: config.pathMovies
                },
                {
                  id: 2,
                  name: "Mock Torrent - Big Buck Bunny",
                  percentDone: 1.0,
                  sizeWhenDone: 536870912,
                  rateDownload: 0,
                  rateUpload: 1024 * 10,
                  eta: -1,
                  status: 6, // completed
                  peersSendingToUs: 0,
                  peersGettingFromUs: 2,
                  downloadDir: config.pathMovies
                }
              ]
            }
          };
        }
        if (method === 'session-stats') {
          return {
            arguments: {
              downloadSpeed: 1024 * 500,
              uploadSpeed: 1024 * 60,
              activeTorrentCount: 1
            }
          };
        }
        if (method === 'session-get') {
          return {
            arguments: {
              'download-dir-free-space': 1024 * 1024 * 1024 * 150 // 150 GB
            }
          };
        }
        // For other methods, return a generic success
        return { arguments: {}, result: "success" };
      }
      
      throw error;
    }
  }

  app.get("/api/torrent/status", async (req, res) => {
    try {
      const config = await readAppConfig();

      const data = await transmissionRPC(config, "torrent-get", {
        fields: ["id", "name", "status", "percentDone", "sizeWhenDone", "rateDownload", "rateUpload", "eta", "peersSendingToUs", "peersGettingFromUs", "downloadDir"]
      });

      const stats = await transmissionRPC(config, "session-stats");
      const session = await transmissionRPC(config, "session-get");
      const freeSpaceRaw = session.arguments['download-dir-free-space'];
      const freeSpace = freeSpaceRaw ? (freeSpaceRaw / (1024 * 1024 * 1024)).toFixed(1) + " GB" : "N/A";

      const tasks = data.arguments.torrents.map((t: any) => {
        let category = "Other";
        if (t.downloadDir.includes(config.pathMovies)) category = "Movies";
        else if (t.downloadDir.includes(config.pathSeries)) category = "Series";
        else if (t.downloadDir.includes(config.pathMusic)) category = "Music";

        return {
          id: t.id.toString(),
          name: t.name,
          progress: Math.round(t.percentDone * 1000) / 10,
          size: (t.sizeWhenDone / (1024 * 1024 * 1024)).toFixed(2) + " GB",
          downloadSpeed: (t.rateDownload / 1024).toFixed(1) + " KB/s",
          uploadSpeed: (t.rateUpload / 1024).toFixed(1) + " KB/s",
          eta: t.eta < 0 ? "Infinity" : Math.floor(t.eta / 60) + " min",
          status: t.status === 0 ? 'paused' : t.status === 6 ? 'completed' : 'downloading',
          peers: t.peersSendingToUs,
          seeds: t.peersGettingFromUs,
          category
        };
      });

      res.json({ 
        tasks, 
        stats: {
          downloadSpeed: (stats.arguments.downloadSpeed / 1024).toFixed(1) + " KB/s",
          uploadSpeed: (stats.arguments.uploadSpeed / 1024).toFixed(1) + " KB/s",
          activeCount: stats.arguments.activeTorrentCount,
          freeSpace
        }
      });
    } catch (error: any) {
      console.error("Transmission error:", error.message);
      res.status(500).json({ error: "Failed to communicate with Transmission" });
    }
  });

  app.post("/api/torrent/add", async (req, res) => {
    try {
      const { id, category } = req.body;
      const safeId = String(id || "").trim();
      if (!/^\d+$/.test(safeId)) {
        return res.status(400).json({ error: "Invalid torrent ID" });
      }
      const config = await readAppConfig();

      if (!skCookie) await skLogin(config);
      
      const torrentPage = await axios.get(`https://sktorrent.eu/torrent/details.php?id=${safeId}`, {
        headers: { 
          'Cookie': skCookie,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });
      const $ = cheerio.load(torrentPage.data);
      const downloadUrl = $('a[href^="download.php?id="]').attr('href');
      
      if (!downloadUrl) throw new Error("Download link not found on tracker page");

      // Download the .torrent metainfo file
      const torrentFileRes = await axios.get(`https://sktorrent.eu/torrent/${downloadUrl}`, {
        responseType: 'arraybuffer',
        headers: { 
          'Cookie': skCookie,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Referer': `https://sktorrent.eu/torrent/details.php?id=${safeId}`
        }
      });

      const metainfo = Buffer.from(torrentFileRes.data).toString('base64');

      let downloadDir = config.pathOthers;
      if (category === "Movies" || category === "Filmy") downloadDir = config.pathMovies;
      else if (category === "Series" || category === "Seriály") downloadDir = config.pathSeries;
      else if (category === "Music" || category === "Hudba") downloadDir = config.pathMusic;

      await transmissionRPC(config, "torrent-add", {
        metainfo: metainfo,
        "download-dir": downloadDir
      });

      res.json({ success: true });
    } catch (error: any) {
      console.error("Add torrent error:", error.message);
      res.status(500).json({ error: error.message || "Failed to add torrent" });
    }
  });

  app.post("/api/torrent/action", async (req, res) => {
    try {
      const { id, action } = req.body;
      const config = await readAppConfig();

      const method = action === 'start' ? 'torrent-start' : action === 'stop' ? 'torrent-stop' : 'torrent-remove';
      const args = action === 'remove' ? { ids: [parseInt(id)], "delete-local-data": true } : { ids: [parseInt(id)] };

      await transmissionRPC(config, method, args);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to perform torrent action" });
    }
  });

  // Recursively index gallery images & videos (in-memory TTL cache + persistent EXIF/thumbnail cache)
  app.get("/api/gallery", async (req, res) => {
    try {
      const dirPath = (req.query.path as string) || "/";
      const forceRefresh = req.query.refresh === 'true';
      
      if (!fs.existsSync(dirPath)) {
        return res.status(404).json({ error: "Folder not found" });
      }

      const stats = await fs.promises.stat(dirPath);
      if (!stats.isDirectory()) {
        return res.status(400).json({ error: "Path is not a directory" });
      }

      const extsParam = (req.query.exts as string || "jpg,jpeg,png,gif,webp,svg,bmp,ico")
        .split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
      const cacheKey = `${dirPath}::${extsParam.join(',')}`;

      if (!forceRefresh) {
        const cached = galleryScanCache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < GALLERY_CACHE_TTL_MS) {
          return res.json({ files: cached.files, cached: true });
        }
      }

      const extsSet = new Set(extsParam);
      const limit = pLimit(10); // Limit concurrent file stats & EXIF reads

      const files: { name: string, path: string, relativePath: string, folder: string, dateTaken?: number, mtime: number }[] = [];

      async function scanDir(currentPath: string, relativeDir: string) {
        const items = await fs.promises.readdir(currentPath, { withFileTypes: true });
        
        const subDirTasks: Promise<void>[] = [];
        const fileTasks: Promise<void>[] = [];

        for (const item of items) {
          const fullPath = path.join(currentPath, item.name);
          if (item.isDirectory()) {
            subDirTasks.push(scanDir(fullPath, path.join(relativeDir, item.name)));
          } else {
            const dotIdx = item.name.lastIndexOf('.');
            const ext = dotIdx >= 0 ? item.name.slice(dotIdx + 1).toLowerCase() : '';
            if (extsSet.has(ext)) {
              fileTasks.push(limit(async () => {
                try {
                  const fileStats = await fs.promises.stat(fullPath);
                  const exif = await getExifData(fullPath, fileStats);
                  
                  files.push({
                    name: item.name,
                    path: fullPath,
                    relativePath: path.join(relativeDir, item.name),
                    folder: relativeDir || 'Root folder',
                    dateTaken: exif.DateTimeOriginal || exif.CreateDate,
                    mtime: fileStats.mtimeMs
                  });
                  
                  thumbQueue.add(fullPath);
                } catch (err) {
                  console.error(`Error processing file ${fullPath}:`, err);
                }
              }));
            }
          }
        }

        await Promise.all([...subDirTasks, ...fileTasks]);
      }

      console.log(`Starting gallery scan for ${dirPath}...`);
      await scanDir(dirPath, "");
      console.log(`Scan complete. Found ${files.length} files.`);

      galleryScanCache.set(cacheKey, { files, timestamp: Date.now() });

      // Start background thumbnail generation (fire and forget)
      processThumbQueue().catch(console.error);

      res.json({ files });
    } catch (error) {
      console.error("Gallery scan error:", error);
      res.status(500).json({ error: "Failed to load gallery" });
    }
  });

  app.post("/api/gallery/reindex", (_req, res) => {
    invalidateGalleryCache();
    res.json({ success: true });
  });

  // --- Ambient Noise Generator (ffplay lavfi audio synthesis) ---
  let noiseProcess: ChildProcess | null = null;
  const ALLOWED_NOISE_COLORS = new Set(['white', 'pink', 'brown']);
  let currentNoiseColor = 'white';
  let isNoiseModulated = false;

  const killLingeringFfplay = (): Promise<void> => {
    return new Promise((resolve) => {
      execFile("killall", ["ffplay"], () => resolve());
    });
  };

  function stopNoise() {
    if (noiseProcess) {
      try {
        noiseProcess.kill('SIGKILL');
      } catch (e) {
        console.error("Error killing noise process", e);
      }
      noiseProcess = null;
    }
    killLingeringFfplay().catch(() => {});
  }

  async function stopNoiseAsync() {
    if (noiseProcess) {
      try {
        noiseProcess.kill('SIGKILL');
      } catch (e) {
        console.error("Error killing noise process", e);
      }
      noiseProcess = null;
    }
    await killLingeringFfplay();
  }

  app.post("/api/noise/play", async (req, res) => {
    const { color, modulation } = req.body;
    if (color !== undefined) {
      if (typeof color !== "string" || !ALLOWED_NOISE_COLORS.has(color)) {
        return res.status(400).json({ error: "Unsupported noise color" });
      }
      currentNoiseColor = color;
    }
    if (modulation !== undefined) isNoiseModulated = Boolean(modulation);

    await stopNoiseAsync();
    stopYt();
    
    const configData = await readAppConfig();
    const period = Math.max(1, Number(configData.noiseModulationPeriod) || 10);
    const amplitude = Math.max(0, Math.min(100, Number(configData.noiseModulationAmplitude) || 80));
    const frequency = (1 / period).toFixed(3);
    const depth = (amplitude / 100).toFixed(2);

    // Pause MPC playback when starting noise
    execFile("mpc", ["pause"], async () => {
      await stopNoiseAsync();
      console.log(`[Noise] Starting ${currentNoiseColor} noise generator (modulated=${isNoiseModulated})`);
      
      const filter = isNoiseModulated ? `anoisesrc=color=${currentNoiseColor},tremolo=f=${frequency}:d=${depth}` : `anoisesrc=color=${currentNoiseColor}`;
      noiseProcess = spawn("ffplay", ["-f", "lavfi", "-i", filter, "-nodisp"], { env: getAudioEnv() });
      
      noiseProcess.on('error', (err) => {
        console.error("Failed to start noise process:", err);
      });

      noiseProcess.on('exit', () => {
        noiseProcess = null;
      });

      res.json({ success: true, color: currentNoiseColor, modulation: isNoiseModulated });
    });
  });

  app.post("/api/noise/stop", (req, res) => {
    stopNoise();
    res.json({ success: true });
  });

  app.get("/api/noise/status", (req, res) => {
    res.json({ isPlaying: !!noiseProcess, color: currentNoiseColor, modulation: isNoiseModulated });
  });

  // --- Music Library Logic ---
  const MUSIC_CACHE_FILE = path.join(CACHE_DIR, 'music_library.json');

  // --- Music Cover Art Logic ---
  const COVERS_DIR = path.join(CACHE_DIR, 'covers');
  if (!fs.existsSync(COVERS_DIR)) {
    fs.mkdirSync(COVERS_DIR, { recursive: true });
  }

  app.get("/api/music/cover", async (req, res) => {
    try {
      const filePath = req.query.path as string;
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).send("File not found");
      }

      // Create a hash of the file path to use as the cache filename
      const hash = crypto.createHash('md5').update(filePath).digest('hex');
      const cachePath = path.join(COVERS_DIR, hash);
      const mimePath = path.join(COVERS_DIR, `${hash}.mime`);

      // Check persistent cache
      if (fs.existsSync(cachePath) && fs.existsSync(mimePath)) {
        const mime = await fs.promises.readFile(mimePath, 'utf-8');
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=8640000'); // 100 days
        const fileStream = fs.createReadStream(cachePath);
        return fileStream.pipe(res);
      }

      const metadata = await parseFile(filePath, { duration: false });
      const picture = metadata.common.picture?.[0];

      if (picture) {
        // Save to persistent cache
        await fs.promises.writeFile(cachePath, picture.data);
        await fs.promises.writeFile(mimePath, picture.format);
        
        res.setHeader('Content-Type', picture.format);
        res.setHeader('Cache-Control', 'public, max-age=8640000');
        return res.send(picture.data);
      } else {
        return res.status(404).send("No cover found");
      }
    } catch (error) {
      return res.status(500).send("Error extracting cover");
    }
  });

  // Index local audio files from MPD (falling back to recursive filesystem tag scan)
  app.get("/api/music/library", async (req, res) => {
    try {
      const dirPath = (req.query.path as string);
      const forceRefresh = req.query.force === 'true';

      if (!dirPath || !fs.existsSync(dirPath)) {
        return res.status(404).json({ error: "Music folder not found" });
      }

      // Serve cached library index for up to 30 days unless force refresh is requested
      if (!forceRefresh && fs.existsSync(MUSIC_CACHE_FILE)) {
        try {
          const cacheData = await fs.promises.readFile(MUSIC_CACHE_FILE, 'utf-8');
          const cache = JSON.parse(cacheData);
          if (cache.path === dirPath && (Date.now() - cache.timestamp < 30 * 24 * 3600000)) {
            console.log("Serving music library from cache");
            return res.json({ files: cache.files });
          }
        } catch (e) {
          console.error("Cache read error, rescanning...", e);
        }
      }

      const limit = pLimit(5); // Limit concurrent ID3/Vorbis tag parsing
      const files: any[] = [];
      const audioExts = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.wma'];

      async function scanDir(currentPath: string) {
        const items = await fs.promises.readdir(currentPath, { withFileTypes: true });
        
        const tasks = items.map(async (item) => {
          const fullPath = path.join(currentPath, item.name);
          if (item.isDirectory()) {
            await scanDir(fullPath);
          } else {
            const ext = path.extname(item.name).toLowerCase();
            if (audioExts.includes(ext)) {
              await limit(async () => {
                try {
                  const metadata = await parseFile(fullPath, { skipCovers: true, duration: true });
                  files.push({
                    path: fullPath,
                    relativePath: path.relative(dirPath, fullPath),
                    filename: item.name,
                    title: metadata.common.title || item.name,
                    artist: metadata.common.artist || "Unknown Artist",
                    album: metadata.common.album || "Unknown Album",
                    duration: metadata.format.duration || 0,
                    year: metadata.common.year,
                    track: metadata.common.track.no
                  });
                } catch {
                  files.push({
                    path: fullPath,
                    relativePath: path.relative(dirPath, fullPath),
                    filename: item.name,
                    title: item.name,
                    artist: "Unknown Artist",
                    album: "Unknown Album",
                    duration: 0,
                    year: undefined,
                    track: undefined
                  });
                }
              });
            }
          }
        });
        
        await Promise.all(tasks);
      }

      try {
        console.log("Fetching music library from MPD database...");
        
        if (forceRefresh) {
          await new Promise((resolve) => execFile('mpc', ['update', '--wait'], resolve));
        }

        const delimiter = "|||";
        const formatStr = `%file%${delimiter}%title%${delimiter}%artist%${delimiter}%album%${delimiter}%time%${delimiter}%date%${delimiter}%track%`;
        
        const stdout = await new Promise<string>((resolve, reject) => {
          execFile('mpc', ['-f', formatStr, 'search', 'filename', ''], { maxBuffer: 1024 * 1024 * 50 }, (error, stdout) => {
            if (error) reject(error);
            else resolve(stdout);
          });
        });

        const lines = stdout.split('\n').filter(line => line.trim() !== '');
        
        for (const line of lines) {
          const parts = line.split(delimiter);
          if (parts.length < 7) continue;
          
          const [relativePath, title, artist, album, time, date, track] = parts;
          if (!relativePath) continue;
          
          let duration = 0;
          if (time) {
            const timeParts = time.split(':').map(Number);
            if (timeParts.length === 2) duration = timeParts[0] * 60 + timeParts[1];
            else if (timeParts.length === 3) duration = timeParts[0] * 3600 + timeParts[1] * 60 + timeParts[2];
          }

          files.push({
            path: path.join(dirPath, relativePath),
            relativePath: relativePath,
            filename: path.basename(relativePath),
            title: title || path.basename(relativePath),
            artist: artist || "Unknown Artist",
            album: album || "Unknown Album",
            duration: duration,
            year: date ? parseInt(date, 10) : undefined,
            track: track ? parseInt(track, 10) : undefined
          });
        }
        
        console.log(`Loaded ${files.length} files from MPD database.`);
        
        if (files.length === 0) {
          throw new Error("MPD returned 0 files, falling back to fs scan.");
        }
      } catch (mpdError) {
        console.log("MPD fetch failed, falling back to fs scan:", mpdError);
        await scanDir(dirPath);
      }
      
      try {
        await fs.promises.writeFile(MUSIC_CACHE_FILE, JSON.stringify({
          path: dirPath,
          timestamp: Date.now(),
          files
        }));
      } catch (e) {
        console.error("Failed to save music cache", e);
      }

      res.json({ files });
    } catch (error) {
      console.error("Music library scan error:", error);
      res.status(500).json({ error: "Failed to load music library" });
    }
  });

  // --- MPC Long Local Audio Resume Memory (>= 10 min) ---
  interface MpcProgressEntry {
    path: string;
    title: string;
    position: number;
    duration: number;
    updatedAt: string;
  }

  const MPC_PROGRESS_FILE = path.join(USER_DATA_DIR, "mpc_progress.json");
  const getMpcProgressMinDurationSeconds = (): number | null => {
    const cfg = readAppConfigSync();
    const mins = Number(cfg?.mpcResumeMinMinutes);
    if (!Number.isFinite(mins)) return 600;
    if (mins <= 0) return null;
    return Math.round(mins * 60);
  };
  const MPC_PROGRESS_MIN_POS = 10;
  const MPC_PROGRESS_MAX_ENTRIES = 200;
  let mpcProgressSaveTimer: NodeJS.Timeout | null = null;
  let mpcProgressWriteInFlight = false;
  let mpcProgressWriteQueued = false;
  let lastMpcCurrentHeader = "";
  let lastMpcCurrentInfo: { file: string; title: string } | null = null;
  let lastMpcTrackedState: { file: string; position: number; duration: number } | null = null;

  const parseMpcTimeToSeconds = (timeStr: string): number => {
    const parts = timeStr.split(":").map((n) => parseInt(n, 10));
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return 0;
  };

  const isMpcTrackFinished = (position: number, duration: number): boolean => {
    if (!duration || duration <= 0) return false;
    const endMargin = Math.min(15, Math.max(3, duration * 0.03));
    return position >= Math.max(0, duration - endMargin);
  };

  const loadMpcProgressMap = (): Record<string, MpcProgressEntry> => {
    if (!fs.existsSync(MPC_PROGRESS_FILE)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(MPC_PROGRESS_FILE, "utf-8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      const cleaned: Record<string, MpcProgressEntry> = {};
      for (const [trackPath, entry] of Object.entries<any>(raw)) {
        const dur = Math.floor(Number(entry?.duration) || 0);
        const pos = Math.floor(Number(entry?.position) || 0);
        if (
          trackPath &&
          entry &&
          dur >= 60 &&
          pos >= MPC_PROGRESS_MIN_POS &&
          !isMpcTrackFinished(pos, dur)
        ) {
          cleaned[trackPath] = {
            path: trackPath,
            title: typeof entry.title === "string" ? entry.title : path.basename(trackPath),
            position: pos,
            duration: dur,
            updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : new Date().toISOString(),
          };
        }
      }
      return cleaned;
    } catch {
      return {};
    }
  };

  let mpcProgressMap: Record<string, MpcProgressEntry> = loadMpcProgressMap();

  const writeMpcProgressMapNow = (sync = false) => {
    if (mpcProgressSaveTimer) {
      clearTimeout(mpcProgressSaveTimer);
      mpcProgressSaveTimer = null;
    }
    try {
      const entries = Object.values(mpcProgressMap);
      if (entries.length > MPC_PROGRESS_MAX_ENTRIES) {
        entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        mpcProgressMap = Object.fromEntries(entries.slice(0, MPC_PROGRESS_MAX_ENTRIES).map((e) => [e.path, e]));
      }
      const payload = JSON.stringify(mpcProgressMap, null, 2);
      if (sync) {
        if (!fs.existsSync(USER_DATA_DIR)) {
          fs.mkdirSync(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        fs.writeFileSync(MPC_PROGRESS_FILE, payload);
        return;
      }
      if (mpcProgressWriteInFlight) {
        mpcProgressWriteQueued = true;
        return;
      }
      mpcProgressWriteInFlight = true;
      (async () => {
        try {
          if (!fs.existsSync(USER_DATA_DIR)) {
            await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
          }
          await fs.promises.writeFile(MPC_PROGRESS_FILE, payload);
        } catch (e: any) {
          console.warn("[MPC] Failed to save audio resume memory:", e?.message || e);
        } finally {
          mpcProgressWriteInFlight = false;
          if (mpcProgressWriteQueued) {
            mpcProgressWriteQueued = false;
            writeMpcProgressMapNow(false);
          }
        }
      })();
    } catch (e: any) {
      console.warn("[MPC] Failed to save audio resume memory:", e?.message || e);
    }
  };

  const scheduleSaveMpcProgress = () => {
    if (mpcProgressSaveTimer) return;
    mpcProgressSaveTimer = setTimeout(() => {
      mpcProgressSaveTimer = null;
      writeMpcProgressMapNow(false);
    }, 4000);
  };

  const removeMpcProgress = (trackPath?: string) => {
    if (!trackPath) return;
    if (mpcProgressMap[trackPath]) {
      delete mpcProgressMap[trackPath];
      writeMpcProgressMapNow(false);
    }
  };

  const clearAllMpcProgress = () => {
    mpcProgressMap = {};
    writeMpcProgressMapNow(false);
  };

  const recordCurrentMpcProgress = async (mpcStatus: string, forceImmediate = false, syncWrite = false) => {
    const timeMatch = mpcStatus.match(/(\d+:\d+(?::\d+)?)\/(\d+:\d+(?::\d+)?)/);
    if (!timeMatch) {
      if (lastMpcTrackedState && isMpcTrackFinished(lastMpcTrackedState.position + 5, lastMpcTrackedState.duration)) {
        removeMpcProgress(lastMpcTrackedState.file);
      }
      lastMpcTrackedState = null;
      return;
    }

    const pos = parseMpcTimeToSeconds(timeMatch[1]);
    const dur = parseMpcTimeToSeconds(timeMatch[2]);
    const minDuration = getMpcProgressMinDurationSeconds();
    if (minDuration === null || dur < minDuration) {
      lastMpcTrackedState = null;
      return;
    }

    const header = mpcStatus.split("\n")[0] || "";
    if (!lastMpcCurrentInfo || lastMpcCurrentHeader !== header) {
      const info = await new Promise<{ file: string; title: string } | null>((resolve) => {
        execFile("mpc", ["-f", "%file%|||%title%", "current"], { timeout: 1500 }, (err, stdout) => {
          if (err || !stdout) return resolve(null);
          const [file, title] = stdout.trim().split("|||");
          if (!file) return resolve(null);
          resolve({ file: file.trim(), title: (title || path.basename(file)).trim() });
        });
      });
      if (!info) return;
      lastMpcCurrentHeader = header;
      lastMpcCurrentInfo = info;
    }

    const { file, title } = lastMpcCurrentInfo;
    lastMpcTrackedState = { file, position: pos, duration: dur };

    if (isMpcTrackFinished(pos, dur)) {
      if (mpcProgressMap[file]) {
        delete mpcProgressMap[file];
        writeMpcProgressMapNow(syncWrite);
      }
      return;
    }

    if (pos < MPC_PROGRESS_MIN_POS) return;

    const existing = mpcProgressMap[file];
    if (existing && Math.abs(existing.position - pos) < 1 && existing.duration === dur) {
      if (forceImmediate && (mpcProgressSaveTimer || syncWrite)) {
        writeMpcProgressMapNow(syncWrite);
      }
      return;
    }

    mpcProgressMap[file] = {
      path: file,
      title,
      position: pos,
      duration: dur,
      updatedAt: new Date().toISOString(),
    };

    if (forceImmediate) {
      writeMpcProgressMapNow(syncWrite);
    } else {
      scheduleSaveMpcProgress();
    }
  };

  app.get("/api/mpc/progress", (_req, res) => {
    const items = Object.values(mpcProgressMap).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    res.json({
      count: items.length,
      items,
      progressMap: mpcProgressMap,
    });
  });

  app.delete("/api/mpc/progress", (_req, res) => {
    clearAllMpcProgress();
    console.log("[MPC] Cleared saved audio resume progress.");
    res.json({ success: true, count: 0 });
  });

  let cachedAudioEnv: { env: NodeJS.ProcessEnv; at: number } | null = null;
  const getAudioEnv = (): NodeJS.ProcessEnv => {
    const now = Date.now();
    if (cachedAudioEnv && now - cachedAudioEnv.at < 15000) {
      return cachedAudioEnv.env;
    }
    const env = { ...process.env };
    if (!env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
      const runtimeDir = `/run/user/${process.getuid()}`;
      if (fs.existsSync(runtimeDir)) {
        env.XDG_RUNTIME_DIR = runtimeDir;
      }
    }
    // Fallback if process runs without user XDG_RUNTIME_DIR or pipewire-0 lives under another /run/user/<uid>
    if (!env.XDG_RUNTIME_DIR || !fs.existsSync(path.join(env.XDG_RUNTIME_DIR, 'pipewire-0'))) {
      try {
        if (fs.existsSync('/run/user')) {
          for (const uidDir of fs.readdirSync('/run/user')) {
            const candidate = path.join('/run/user', uidDir);
            if (fs.existsSync(path.join(candidate, 'pipewire-0'))) {
              env.XDG_RUNTIME_DIR = candidate;
              break;
            }
          }
        }
      } catch {}
    }
    if (!env.PIPEWIRE_RUNTIME_DIR && env.XDG_RUNTIME_DIR && fs.existsSync(path.join(env.XDG_RUNTIME_DIR, 'pipewire-0'))) {
      env.PIPEWIRE_RUNTIME_DIR = env.XDG_RUNTIME_DIR;
    }
    if (!env.DBUS_SESSION_BUS_ADDRESS && env.XDG_RUNTIME_DIR) {
      const dbusBus = path.join(env.XDG_RUNTIME_DIR, 'bus');
      if (fs.existsSync(dbusBus)) {
        env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${dbusBus}`;
      }
    }
    if (!env.PULSE_SERVER && env.XDG_RUNTIME_DIR) {
      const pulseSock = path.join(env.XDG_RUNTIME_DIR, 'pulse/native');
      if (fs.existsSync(pulseSock)) {
        env.PULSE_SERVER = `unix:${pulseSock}`;
      }
    }
    const extraPaths = [
      path.dirname(process.execPath),
      path.join(os.homedir(), '.deno/bin'),
      path.join(os.homedir(), '.local/bin'),
      '/usr/local/bin',
      '/usr/bin',
      '/bin'
    ];
    const currentPath = env.PATH ? env.PATH.split(':') : [];
    const mergedPath = Array.from(new Set([...extraPaths, ...currentPath])).join(':');
    env.PATH = mergedPath;
    cachedAudioEnv = { env, at: now };
    return env;
  };

  const runMpcArgs = (args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      execFile("mpc", args, { timeout: 5000 }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: stdout || "", stderr: stderr || "" });
      });
    });

  // Replace queue and immediately start playing a specific local audio track (with optional resume offset)
  app.post("/api/mpc/play-now", async (req, res) => {
    const { path: filePath, relativePath, startAt } = req.body;
    const rawTarget = relativePath || filePath;
    if (typeof rawTarget !== "string" || !rawTarget.trim() || rawTarget.includes("\0")) {
      return res.status(400).json({ error: "Missing or invalid file path" });
    }
    const targetPath = rawTarget.trim();

    stopNoise();
    stopYt();
    execFile("playerctl", ["-p", "spotifyd", "pause"], { env: getAudioEnv() }, () => {});

    if (startAt === 0) {
      removeMpcProgress(targetPath);
    }
    const safeStartAt = typeof startAt === "number" && Number.isFinite(startAt) && startAt > 0
      ? Math.floor(startAt)
      : 0;

    await runMpcArgs(["clear"]);
    const addRes = await runMpcArgs(["add", targetPath]);
    if (!addRes.ok) {
      let hint = "";
      if (addRes.stderr.includes("No such directory")) {
        hint = "\nTIP: MPD may not know this path yet. Refresh the MPD database (database icon in Library) or verify 'music_directory' in /etc/mpd.conf matches your Music path.";
      }
      return res.status(500).json({
        error: "Playback failed",
        details: (addRes.stderr || addRes.stdout) + hint,
        command: `mpc add ${targetPath}`,
        stdout: addRes.stdout,
        stderr: addRes.stderr,
      });
    }

    const playRes = await runMpcArgs(["play"]);
    if (!playRes.ok) {
      return res.status(500).json({
        error: "Playback failed",
        details: playRes.stderr || playRes.stdout,
        command: "mpc play",
        stdout: playRes.stdout,
        stderr: playRes.stderr,
      });
    }

    mpcPlaylistDirty = true;
    lastMpcCurrentHeader = "";
    lastMpcCurrentInfo = null;
    lastMpcActiveAt = Date.now();
    lastActiveMediaSource = 'mpc';

    if (safeStartAt > 0) {
      await runMpcArgs(["seek", String(safeStartAt)]);
      return res.json({ success: true, output: playRes.stdout, command: "mpc clear && mpc add && mpc play", stderr: playRes.stderr, startAt: safeStartAt });
    }
    return res.json({ success: true, output: playRes.stdout, command: "mpc clear && mpc add && mpc play", stderr: playRes.stderr });
  });

  // --- MPC (Music Player Daemon Client) ---
  app.get("/api/mpc/status", (_req, res) => {
    execFile("mpc", ["status"], (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: "Failed to query MPC status", details: stderr || stdout });
      }
      res.json({ output: stdout });
    });
  });

  app.get("/api/mpc/playlist", (_req, res) => {
    execFile("mpc", ["playlist"], (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: "Failed to fetch MPC queue", details: stderr || stdout });
      }
      res.json({ output: stdout });
    });
  });

  app.post("/api/mpc/seek", (req, res) => {
    const { time } = req.body;
    if (time === undefined) return res.status(400).json({ error: "Missing seek position" });
    const parsedTime = Number(time);
    if (!Number.isFinite(parsedTime)) {
      return res.status(400).json({ error: "Invalid seek position" });
    }
    const safeSeconds = Math.max(0, Math.floor(parsedTime));

    execFile("mpc", ["seek", String(safeSeconds)], (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: "Seek failed", details: stderr || stdout });
      }
      res.json({ success: true, output: stdout });
    });
  });

  app.post("/api/mpc/action", (req, res) => {
    const { action, payload } = req.body;
    let mpcArgs: string[] = [];
    
    if (["play", "toggle", "next", "prev"].includes(action)) {
      stopNoise();
      stopYt();
      execFile("playerctl", ["-p", "spotifyd", "pause"], { env: getAudioEnv() }, () => {});
    }

    const parsePosIndex = (val: unknown): string | null => {
      const n = Number(val);
      return Number.isInteger(n) && n >= 1 ? String(n) : null;
    };

    switch (action) {
      case "play": mpcArgs = ["play"]; break;
      case "pause": mpcArgs = ["pause"]; break;
      case "toggle": mpcArgs = ["toggle"]; break;
      case "stop": mpcArgs = ["stop"]; break;
      case "next": mpcArgs = ["next"]; break;
      case "prev": mpcArgs = ["prev"]; break;
      case "clear": mpcArgs = ["clear"]; break;
      case "add":
        if (typeof payload !== "string" || !payload.trim() || payload.includes("\0")) {
          return res.status(400).json({ error: "Missing or invalid file path" });
        }
        mpcArgs = ["add", payload.trim()];
        break;
      case "volume": {
        if (payload === undefined) return res.status(400).json({ error: "Missing volume level" });
        const clampedFraction = Math.max(0, Math.min(1, Number(payload) / 100));
        const vol = clampedFraction.toFixed(2);
        getVolumeSinkTarget().then((sinkTarget) => {
          lastKnownPhysicalVol = clampedFraction;
          execFile('wpctl', ['set-volume', sinkTarget, vol], { env: getAudioEnv(), timeout: 3000 }, (error, stdout, stderr) => {
            if (error) {
              return res.status(500).json({ error: "Failed to set volume", details: stderr || stdout });
            }
            res.json({ success: true, output: stdout, stderr });
          });
        });
        return;
      }
      case "delete": {
        const idx = parsePosIndex(payload);
        if (!idx) return res.status(400).json({ error: "Missing or invalid track index" });
        mpcArgs = ["del", idx];
        break;
      }
      case "move-to-top": {
        const idx = parsePosIndex(payload);
        if (!idx) return res.status(400).json({ error: "Missing or invalid track index" });
        mpcArgs = ["move", idx, "1"];
        break;
      }
      case "play-now": {
        const idx = parsePosIndex(payload);
        if (!idx) return res.status(400).json({ error: "Missing or invalid track index" });
        mpcArgs = ["play", idx];
        break;
      }
      case "random":
        if (payload !== "on" && payload !== "off") return res.status(400).json({ error: "Invalid mode (expected on/off)" });
        mpcArgs = ["random", payload];
        break;
      case "repeat":
        if (payload !== "on" && payload !== "off") return res.status(400).json({ error: "Invalid mode (expected on/off)" });
        mpcArgs = ["repeat", payload];
        break;
      case "consume":
        if (payload !== "on" && payload !== "off") return res.status(400).json({ error: "Invalid mode (expected on/off)" });
        mpcArgs = ["consume", payload];
        break;
      case "update":
        mpcArgs = ["update", "--wait"];
        break;
      default:
        return res.status(400).json({ error: "Unknown action" });
    }

    execFile("mpc", mpcArgs, (error, stdout, stderr) => {
      const commandLabel = `mpc ${mpcArgs.join(" ")}`;
      if (error) {
        let hint = "";
        if (stderr.includes("No such directory")) {
          hint = "\nTIP: MPD may not know this path yet. Refresh the MPD database (database icon in Library) or verify 'music_directory' in /etc/mpd.conf matches your Music path.";
        }
        return res.status(500).json({ 
          error: `Action ${action} failed`, 
          details: (stderr || stdout) + hint, 
          command: commandLabel,
          stdout,
          stderr
        });
      }
      if (["clear", "add", "delete", "move-to-top", "update"].includes(action)) {
        mpcPlaylistDirty = true;
      }
      if (["play", "play-now", "toggle", "next", "prev", "pause"].includes(action)) {
        lastMpcActiveAt = Date.now();
        lastActiveMediaSource = 'mpc';
      } else if (action === "stop" || action === "clear") {
        lastMpcActiveAt = 0;
        if (lastActiveMediaSource === 'mpc') lastActiveMediaSource = null;
      }
      res.json({ success: true, output: stdout, command: commandLabel, stderr });
    });
  });

  app.post("/api/audio/dismiss-miniplayer", (_req, res) => {
    lastMpcActiveAt = 0;
    lastYtActiveAt = 0;
    lastSpotifyActiveAt = 0;
    lastActiveMediaSource = null;
    broadcastState(true);
    res.json({ success: true });
  });

  app.get("/api/system/volume", async (_req, res) => {
    const sinkTarget = await getVolumeSinkTarget();
    execFile('wpctl', ['get-volume', sinkTarget], { env: getAudioEnv(), timeout: 3000 }, (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: "Failed to read system volume", details: stderr || stdout });
      }
      const match = stdout.match(/Volume:\s*([\d.]+)/);
      if (match) {
        const fraction = Math.max(0, Math.min(1, parseFloat(match[1])));
        lastKnownPhysicalVol = fraction;
        const vol = Math.round(fraction * 100);
        res.json({ volume: vol });
      } else {
        res.status(500).json({ error: "Failed to parse volume output", details: stdout });
      }
    });
  });

  // --- Spotify Connect (spotifyd via playerctl / MPRIS) ---
  app.get("/api/spotify/status", (_req, res) => {
    const audioEnv = getAudioEnv();
    execFile("playerctl", ["-p", "spotifyd", "status"], { env: audioEnv, timeout: 2500 }, (error, statusStdout) => {
      if (error) {
        return res.json({ isPlaying: false, isActive: false });
      }
      
      const status = statusStdout.trim();
      if (status === "Stopped" || status === "") {
        return res.json({ isPlaying: false, isActive: false });
      }

      const formatStr = "{{title}}|||{{artist}}|||{{album}}|||{{mpris:artUrl}}|||{{mpris:length}}";
      execFile("playerctl", ["-p", "spotifyd", "metadata", "-f", formatStr], { env: audioEnv, timeout: 2500 }, (metaError, metaStdout) => {
        if (metaError) {
          return res.json({ isPlaying: status === "Playing", isActive: true });
        }

        const parts = metaStdout.trim().split("|||");
        const [title, artist, album, artUrl, lengthStr] = parts;
        
        execFile("playerctl", ["-p", "spotifyd", "position"], { env: audioEnv, timeout: 2500 }, (posError, posStdout) => {
          let position = 0;
          if (!posError && posStdout) {
            position = parseFloat(posStdout.trim());
          }
          
          let duration = 0;
          if (lengthStr) {
            duration = parseInt(lengthStr, 10) / 1000000;
          }

          execFile("playerctl", ["-p", "spotifyd", "shuffle"], { env: audioEnv, timeout: 2500 }, (shuffleError, shuffleStdout) => {
            const isShuffle = !shuffleError && shuffleStdout.trim().toLowerCase() === "on";
            
            execFile("playerctl", ["-p", "spotifyd", "loop"], { env: audioEnv, timeout: 2500 }, (loopError, loopStdout) => {
              const loopStatus = !loopError ? loopStdout.trim().toLowerCase() : "none";
              let repeatState = 0;
              if (loopStatus === "playlist") repeatState = 1;
              if (loopStatus === "track") repeatState = 2;

              res.json({
                isActive: true,
                isPlaying: status === "Playing",
                title: title || "",
                artist: artist || "",
                album: album || "",
                artUrl: artUrl || "",
                position,
                duration,
                isShuffle,
                repeatState
              });
            });
          });
        });
      });
    });
  });

  // Spotify polling cache (declared here so /api/spotify/action can invalidate)
  let spotifyInactiveUntil = 0;
  let spotifyStaticCache: {
    title: string;
    artist: string;
    album: string;
    artUrl: string;
    duration: number;
    isShuffle: boolean;
    repeatState: number;
    fetchedAt: number;
    dirty: boolean;
  } = {
    title: "",
    artist: "",
    album: "",
    artUrl: "",
    duration: 0,
    isShuffle: false,
    repeatState: 0,
    fetchedAt: 0,
    dirty: true,
  };

  app.post("/api/spotify/action", (req, res) => {
    const { action } = req.body;
    let playerctlArgs: string[] = [];
    
    if (["play", "play-pause", "next", "previous"].includes(action)) {
      stopNoise();
      stopYt();
      execFile("mpc", ["pause"], () => {});
    }

    spotifyInactiveUntil = 0;
    if (["next", "previous", "shuffle", "repeat", "play", "play-pause"].includes(action)) {
      spotifyStaticCache.dirty = true;
    }

    switch (action) {
      case "play": playerctlArgs = ["-p", "spotifyd", "play"]; break;
      case "pause": playerctlArgs = ["-p", "spotifyd", "pause"]; break;
      case "play-pause": playerctlArgs = ["-p", "spotifyd", "play-pause"]; break;
      case "next": playerctlArgs = ["-p", "spotifyd", "next"]; break;
      case "previous": playerctlArgs = ["-p", "spotifyd", "previous"]; break;
      case "seek": {
        if (req.body.position === undefined) return res.status(400).json({ error: "Missing seek position" });
        const parsedPos = Number(req.body.position);
        if (!Number.isFinite(parsedPos)) return res.status(400).json({ error: "Invalid seek position" });
        const safePos = Math.max(0, parsedPos).toFixed(2);
        playerctlArgs = ["-p", "spotifyd", "position", safePos];
        break;
      }
      case "shuffle":
        playerctlArgs = ["-p", "spotifyd", "shuffle", "Toggle"];
        break;
      case "repeat": {
        const loopState = req.body.state === 2 ? "Track" : req.body.state === 1 ? "Playlist" : "None";
        playerctlArgs = ["-p", "spotifyd", "loop", loopState];
        break;
      }
      default:
        return res.status(400).json({ error: "Unknown action" });
    }

    execFile("playerctl", playerctlArgs, { env: getAudioEnv(), timeout: 3000 }, (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: `Spotify action ${action} failed`, details: stderr || stdout });
      }
      res.json({ success: true });
    });
  });

  // --- YouTube Logic ---

  const LEGACY_YT_LIBRARY_FILE = path.join(CACHE_DIR, 'youtube_library.json');
  const LEGACY_YT_COOKIES_FILE = path.join(CACHE_DIR, 'youtube_cookies.txt');
  const YT_LIBRARY_FILE = path.join(USER_DATA_DIR, 'youtube_library.json');
  const YT_PLAYLISTS_FILE = path.join(USER_DATA_DIR, 'youtube_playlists.json');
  const YT_COOKIES_FILE = path.join(USER_DATA_DIR, 'youtube_cookies.txt');
  const YT_PROGRESS_FILE = path.join(USER_DATA_DIR, 'youtube_progress.json');
  const YT_STRATEGY_STATS_FILE = path.join(USER_DATA_DIR, 'youtube_strategy_stats.json');
  const EQ_SETTINGS_FILE = path.join(USER_DATA_DIR, 'equalizer.json');
  const EQ_CONF_FILE = path.join(USER_DATA_DIR, 'pipewire-eq.conf');
  const EQ_SINK_NODE_NAME = 'nasberry_eq_sink';
  const EQ_SINK_DESC = 'NASBerry Equalizer';
  const EQ_OUTPUT_NODE_NAME = 'nasberry_eq_output';

  const btEvents: Array<{ id: number; message: string; type: 'info' | 'error' | 'success' }> = [];
  let lastBtEvent: { id: number; message: string; type: 'info' | 'error' | 'success' } | null = null;
  let btEventCounter = 0;

  const pushBtEvent = (message: string, type: 'info' | 'error' | 'success' = 'info') => {
    btEventCounter += 1;
    const evt = { id: btEventCounter, message, type };
    lastBtEvent = evt;
    btEvents.push(evt);
    if (btEvents.length > 80) btEvents.shift();
  };

  let eqLastPhysicalSinkId: string | null = null;
  let eqLastPhysicalSinkName: string | null = null;
  let lastKnownPhysicalVol: number | null = null;
  let lastEqDefaultRepairAt = 0;

  const isEqSinkName = (name?: string | null): boolean => {
    if (!name) return false;
    return name === EQ_SINK_DESC || name === EQ_SINK_NODE_NAME || /nasberry[_ ]eq/i.test(name);
  };

  const getRawAudioSinks = (): Promise<Array<{ id: string; name: string; isDefault: boolean; isEq: boolean }>> => {
    return new Promise((resolve) => {
      execFile('wpctl', ['status'], { env: getAudioEnv(), timeout: 3000 }, (error, stdout) => {
        if (error) {
          return resolve([]);
        }
        const sinks: Array<{ id: string; name: string; isDefault: boolean; isEq: boolean }> = [];
        const lines = stdout.split('\n');
        let inAudio = false;
        let audioSection: 'none' | 'sinks' | 'filters' = 'none';

        for (const line of lines) {
          if (line.startsWith('Audio')) {
            inAudio = true;
            continue;
          }
          if (line.startsWith('Video') || line.startsWith('Settings')) {
            inAudio = false;
            audioSection = 'none';
            continue;
          }
          if (inAudio) {
            if (line.match(/^[ \t]*[├└]─ Sinks:/)) {
              audioSection = 'sinks';
              continue;
            }
            if (line.match(/^[ \t]*[├└]─ Filters:/)) {
              audioSection = 'filters';
              continue;
            }
            if (line.match(/^[ \t]*[├└]─/)) {
              audioSection = 'none';
              continue;
            }
            if (audioSection === 'sinks' || audioSection === 'filters') {
              const sinkMatch = line.match(/^[ \t│*]+(\d+)\.\s+(.+?)(?:\s+\[.*)?$/);
              if (sinkMatch) {
                const name = sinkMatch[2].trim();
                const isEq = isEqSinkName(name);
                if (name && (audioSection === 'sinks' || isEq)) {
                  sinks.push({
                    id: sinkMatch[1],
                    name,
                    isDefault: line.includes('*'),
                    isEq
                  });
                }
              }
            }
          }
        }
        resolve(sinks);
      });
    });
  };

  const inspectDefaultAudioSink = (): Promise<{ id: string | null; nodeName: string | null; description: string | null; isEq: boolean } | null> => {
    return new Promise((resolve) => {
      execFile('wpctl', ['inspect', '@DEFAULT_AUDIO_SINK@'], { env: getAudioEnv(), timeout: 2500 }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const idMatch = stdout.match(/^id\s+(\d+)/m);
        const nodeNameMatch = stdout.match(/node\.name\s*=\s*"([^"]+)"/);
        const descMatch = stdout.match(/node\.description\s*=\s*"([^"]+)"/);
        const nodeName = nodeNameMatch ? nodeNameMatch[1] : null;
        const description = descMatch ? descMatch[1] : null;
        resolve({
          id: idMatch ? idMatch[1] : null,
          nodeName,
          description,
          isEq: isEqSinkName(nodeName) || isEqSinkName(description),
        });
      });
    });
  };

  const getSinkVolumeFraction = (sinkTarget: string): Promise<number | null> => {
    return new Promise((resolve) => {
      execFile('wpctl', ['get-volume', sinkTarget], { env: getAudioEnv(), timeout: 2500 }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const match = stdout.match(/Volume:\s*([\d.]+)/);
        if (!match) return resolve(null);
        const val = parseFloat(match[1]);
        if (Number.isNaN(val)) return resolve(null);
        resolve(Math.max(0, Math.min(1, val)));
      });
    });
  };

  const setSinkVolumeFraction = (sinkTarget: string, fraction: number): Promise<boolean> => {
    const clamped = Math.max(0, Math.min(1, fraction)).toFixed(2);
    return new Promise((resolve) => {
      execFile('wpctl', ['set-volume', sinkTarget, clamped], { env: getAudioEnv(), timeout: 2500 }, (err) => {
        resolve(!err);
      });
    });
  };

  const getVolumeSinkTarget = async (): Promise<string> => {
    const [rawSinks, defaultMeta] = await Promise.all([
      getRawAudioSinks(),
      inspectDefaultAudioSink(),
    ]);
    const defaultSink = rawSinks.find((s) => s.isDefault);
    const defaultIsEq = Boolean(defaultSink?.isEq || defaultMeta?.isEq);

    if (!defaultIsEq) {
      return defaultMeta?.id || defaultSink?.id || '@DEFAULT_AUDIO_SINK@';
    }
    const physicalSinks = rawSinks.filter((s) => !s.isEq);
    const byId = eqLastPhysicalSinkId ? physicalSinks.find((s) => s.id === eqLastPhysicalSinkId) : null;
    if (byId) return byId.id;
    const byName = eqLastPhysicalSinkName ? physicalSinks.find((s) => s.name === eqLastPhysicalSinkName) : null;
    if (byName) return byName.id;
    const nonDummy = physicalSinks.find((s) => s.name !== 'Dummy Output');
    if (nonDummy) return nonDummy.id;
    const dummy = physicalSinks[0];
    if (dummy) return dummy.id;
    return '@DEFAULT_AUDIO_SINK@';
  };

  const migrateLegacyYtFile = (legacyPath: string, targetPath: string, label: string) => {
    try {
      if (legacyPath !== targetPath && !fs.existsSync(targetPath) && fs.existsSync(legacyPath)) {
        const stat = fs.statSync(legacyPath);
        if (stat.size > 0) {
          fs.copyFileSync(legacyPath, targetPath);
          console.log(`[YouTube] Migrated ${label} to persistent storage: ${targetPath}`);
        }
      }
    } catch (e: any) {
      console.warn(`[YouTube] Failed to migrate ${label}:`, e?.message || e);
    }
  };
  migrateLegacyYtFile(LEGACY_YT_LIBRARY_FILE, YT_LIBRARY_FILE, 'favorites list');
  migrateLegacyYtFile(LEGACY_YT_COOKIES_FILE, YT_COOKIES_FILE, 'cookies.txt');

  const inspectYtCookiesContent = (raw: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    const rows = raw
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));

    const AUTH_COOKIE_NAMES = new Set([
      'LOGIN_INFO',
      'SAPISID',
      '__Secure-3PAPISID',
      '__Secure-1PAPISID',
      'SID',
      '__Secure-3PSID',
      '__Secure-1PSID',
      'SSID',
      'HSID',
      'APISID'
    ]);

    let validRows = 0;
    const activeAuthNames = new Set<string>();
    const expiredAuthNames = new Set<string>();
    const domains = new Set<string>();

    for (const row of rows) {
      const cols = row.split('\t');
      if (cols.length < 7) continue;
      validRows += 1;
      const domain = cols[0].toLowerCase();
      const expiry = parseInt(cols[4], 10);
      const name = cols[5];
      const value = cols.slice(6).join('\t');
      domains.add(domain);

      if ((domain.includes('youtube.com') || domain.includes('google.com')) && AUTH_COOKIE_NAMES.has(name) && value) {
        if (!Number.isNaN(expiry) && expiry > 0 && expiry < nowSec) {
          expiredAuthNames.add(name);
        } else {
          activeAuthNames.add(name);
        }
      }
    }

    const hasStrongLogin = activeAuthNames.has('LOGIN_INFO') || activeAuthNames.has('SAPISID') || activeAuthNames.has('__Secure-3PAPISID') || activeAuthNames.has('SID') || activeAuthNames.has('__Secure-3PSID');
    return {
      lineCount: rows.length,
      validRows,
      hasValidNetscapeLine: validRows > 0,
      hasAuthCookies: hasStrongLogin,
      activeAuthNames: Array.from(activeAuthNames),
      expiredAuthNames: Array.from(expiredAuthNames),
      hasYoutubeDomain: Array.from(domains).some(d => d.includes('youtube.com')),
    };
  };

  const getYtCookiesInspection = () => {
    try {
      if (!fs.existsSync(YT_COOKIES_FILE) || fs.statSync(YT_COOKIES_FILE).size === 0) {
        return null;
      }
      const raw = fs.readFileSync(YT_COOKIES_FILE, 'utf-8');
      return inspectYtCookiesContent(raw);
    } catch {
      return null;
    }
  };

  const hasValidYtCookies = (): boolean => {
    try {
      return fs.existsSync(YT_COOKIES_FILE) && fs.statSync(YT_COOKIES_FILE).size > 0;
    } catch {
      return false;
    }
  };
  const resolveYtDlpPath = (): string => {
    const candidates = [
      path.join(os.homedir(), '.local/bin/yt-dlp'),
      '/usr/local/bin/yt-dlp',
      '/usr/bin/yt-dlp',
      '/snap/bin/yt-dlp',
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    try {
      const extendedPath = `${path.join(os.homedir(), '.local/bin')}:/usr/local/bin:${process.env.PATH || ''}`;
      const whichOut = execFileSync('which', ['yt-dlp'], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: extendedPath },
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (whichOut && fs.existsSync(whichOut)) return whichOut;
    } catch {}
    return ytDlpConstants.YOUTUBE_DL_PATH;
  };
  const YT_DLP_BIN = resolveYtDlpPath();
  console.log(`[YouTube] Using yt-dlp binary: ${YT_DLP_BIN}`);

  // Detect yt-dlp version & capabilities (--js-runtimes, --remote-components for YouTube EJS challenges)
  const ytDlpCapabilities = (() => {
    let version = "unknown";
    let supportsJsRuntimes = false;
    let supportsRemoteComponents = false;
    let hasDeno = false;
    let jsRuntimeArg: string | null = null;
    let nodeFallbackArg: string | null = null;
    try {
      const audioEnv = getAudioEnv();
      try {
        version = execFileSync(YT_DLP_BIN, ['--version'], {
          encoding: 'utf-8',
          env: audioEnv,
          stdio: ['ignore', 'pipe', 'ignore']
        }).trim() || version;
      } catch {}

      const helpOut = execFileSync(YT_DLP_BIN, ['--help'], {
        encoding: 'utf-8',
        env: audioEnv,
        stdio: ['ignore', 'pipe', 'ignore']
      });
      supportsJsRuntimes = helpOut.includes('--js-runtimes');
      supportsRemoteComponents = helpOut.includes('--remote-components');

      const denoCandidates = [
        path.join(os.homedir(), '.deno/bin/deno'),
        '/usr/local/bin/deno',
        '/usr/bin/deno'
      ];
      const denoPath = denoCandidates.find(p => fs.existsSync(p)) || null;
      hasDeno = Boolean(denoPath);

      const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
      if (supportsJsRuntimes && nodeMajor >= 20 && fs.existsSync(process.execPath) && !process.execPath.includes(',')) {
        // Benchmarked faster than Deno on ARM64 Raspberry Pi 5 (~4.6s vs ~5.3s) and avoids Deno crash issues
        jsRuntimeArg = `node:${process.execPath}`;
        if (denoPath && !denoPath.includes(',')) {
          nodeFallbackArg = `deno:${denoPath}`;
        }
      } else if (supportsJsRuntimes && hasDeno) {
        jsRuntimeArg = denoPath && !denoPath.includes(',') ? `deno:${denoPath}` : 'deno';
      }
    } catch {}
    return { version, supportsJsRuntimes, supportsRemoteComponents, hasDeno, jsRuntimeArg, nodeFallbackArg };
  })();
  const ytDlpJsRuntimeArg = ytDlpCapabilities.jsRuntimeArg;
  let ytPreferAltJsRuntimeUntil = 0;
  console.log(`[YouTube] yt-dlp v${ytDlpCapabilities.version} | deno=${ytDlpCapabilities.hasDeno} | jsRuntime=${ytDlpJsRuntimeArg || 'default'} | altRuntime=${ytDlpCapabilities.nodeFallbackArg || 'none'} | remoteComponents=${ytDlpCapabilities.supportsRemoteComponents}`);

  let ytProcess: ChildProcess | null = null;
  let ytPlayToken = 0;
  let ytQueue: any[] = [];
  let ytCurrentIndex = -1;
  let ytStatus: {
    isActive: boolean;
    isPlaying: boolean;
    title: string;
    channel: string;
    duration: number;
    position: number;
    isSaved: boolean;
    isShuffle: boolean;
    repeatState: number;
    lastError: string;
    errorId: number;
    cookieAlertId: number;
    cookieAlertReason?: 'expired' | 'missing' | 'missing_auth';
    cookieAlertVideoTitle?: string;
    cookieAlertAt?: number;
  } = {
    isActive: false,
    isPlaying: false,
    title: "",
    channel: "",
    duration: 0,
    position: 0,
    isSaved: false,
    isShuffle: false,
    repeatState: 0, // 0 = off, 1 = all, 2 = one
    lastError: "",
    errorId: 0,
    cookieAlertId: 0
  };
  let ytIpcSocket: net.Socket | null = null;
  let ytIpcRetryTimer: NodeJS.Timeout | null = null;
  const MPV_IPC_SOCKET = '/tmp/mpvsocket';

  interface YtProgressEntry {
    id: string;
    title: string;
    channel?: string;
    position: number;
    duration: number;
    updatedAt: string;
  }

  const YT_PROGRESS_MIN_POS = 10;
  const YT_PROGRESS_MAX_ENTRIES = 300;
  let ytProgressSaveTimer: NodeJS.Timeout | null = null;

  const isYtVideoFinished = (position: number, duration: number): boolean => {
    if (!duration || duration <= 0) return false;
    const endMargin = Math.min(10, Math.max(2, duration * 0.05));
    return position >= Math.max(0, duration - endMargin);
  };

  const loadYtProgressMap = (): Record<string, YtProgressEntry> => {
    if (!fs.existsSync(YT_PROGRESS_FILE)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(YT_PROGRESS_FILE, 'utf-8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      const cleaned: Record<string, YtProgressEntry> = {};
      for (const [id, entry] of Object.entries<any>(raw)) {
        if (
          id &&
          entry &&
          typeof entry.position === 'number' &&
          entry.position >= YT_PROGRESS_MIN_POS &&
          !isYtVideoFinished(entry.position, Number(entry.duration) || 0)
        ) {
          cleaned[id] = {
            id,
            title: typeof entry.title === 'string' ? entry.title : '',
            channel: typeof entry.channel === 'string' ? entry.channel : undefined,
            position: Math.floor(entry.position),
            duration: Math.floor(Number(entry.duration) || 0),
            updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date().toISOString()
          };
        }
      }
      return cleaned;
    } catch {
      return {};
    }
  };

  let ytProgressMap: Record<string, YtProgressEntry> = loadYtProgressMap();

  let ytProgressWriteInFlight = false;
  let ytProgressWriteQueued = false;

  const writeYtProgressMapNow = (sync = false) => {
    if (ytProgressSaveTimer) {
      clearTimeout(ytProgressSaveTimer);
      ytProgressSaveTimer = null;
    }
    try {
      const entries = Object.values(ytProgressMap);
      if (entries.length > YT_PROGRESS_MAX_ENTRIES) {
        entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        ytProgressMap = Object.fromEntries(entries.slice(0, YT_PROGRESS_MAX_ENTRIES).map(e => [e.id, e]));
      }
      const payload = JSON.stringify(ytProgressMap, null, 2);
      if (sync) {
        if (!fs.existsSync(USER_DATA_DIR)) {
          fs.mkdirSync(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        fs.writeFileSync(YT_PROGRESS_FILE, payload);
        return;
      }
      if (ytProgressWriteInFlight) {
        ytProgressWriteQueued = true;
        return;
      }
      ytProgressWriteInFlight = true;
      (async () => {
        try {
          if (!fs.existsSync(USER_DATA_DIR)) {
            await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
          }
          await fs.promises.writeFile(YT_PROGRESS_FILE, payload);
        } catch (e: any) {
          console.warn('[YouTube] Failed to save video watch progress:', e?.message || e);
        } finally {
          ytProgressWriteInFlight = false;
          if (ytProgressWriteQueued) {
            ytProgressWriteQueued = false;
            writeYtProgressMapNow(false);
          }
        }
      })();
    } catch (e: any) {
      console.warn('[YouTube] Failed to save video watch progress:', e?.message || e);
    }
  };

  const scheduleSaveYtProgress = () => {
    if (ytProgressSaveTimer) return;
    ytProgressSaveTimer = setTimeout(() => {
      ytProgressSaveTimer = null;
      writeYtProgressMapNow(false);
    }, 4000);
  };

  const removeYtProgress = (videoId?: string) => {
    if (!videoId) return;
    if (ytProgressMap[videoId]) {
      delete ytProgressMap[videoId];
      writeYtProgressMapNow(false);
    }
  };

  const clearAllYtProgress = () => {
    ytProgressMap = {};
    writeYtProgressMapNow(false);
  };

  const recordCurrentYtProgress = (forceImmediate = false, syncWrite = false) => {
    if (!ytStatus.isActive || ytCurrentIndex < 0 || ytCurrentIndex >= ytQueue.length) return;
    const item = ytQueue[ytCurrentIndex];
    if (!item?.id) return;

    const pos = Math.floor(ytStatus.position || 0);
    const dur = Math.floor(ytStatus.duration || item.duration || 0);

    if (isYtVideoFinished(pos, dur)) {
      if (ytProgressMap[item.id]) {
        delete ytProgressMap[item.id];
        writeYtProgressMapNow(syncWrite);
      }
      return;
    }

    if (pos < YT_PROGRESS_MIN_POS) return;

    const existing = ytProgressMap[item.id];
    if (existing && Math.abs(existing.position - pos) < 1 && existing.duration === dur) {
      if (forceImmediate && (ytProgressSaveTimer || syncWrite)) {
        writeYtProgressMapNow(syncWrite);
      }
      return;
    }

    ytProgressMap[item.id] = {
      id: item.id,
      title: item.title || ytStatus.title || 'YouTube',
      channel: item.channel || ytStatus.channel,
      position: pos,
      duration: dur,
      updatedAt: new Date().toISOString()
    };

    if (forceImmediate) {
      writeYtProgressMapNow(syncWrite);
    } else {
      scheduleSaveYtProgress();
    }
  };

  let ytLastTrackStartMs = 0;
  let lastBtMediaCmdAt = 0;
  let lastBtMediaCmdGroup = '';

  const handleBtYoutubeMediaCommand = (
    action: 'play' | 'pause' | 'play-pause' | 'next' | 'previous' | 'stop',
    source: 'MPRIS' | 'AVRCP'
  ) => {
    const now = Date.now();
    const group = (action === 'play' || action === 'pause' || action === 'play-pause') ? 'toggle' : action;
    if (now - lastBtMediaCmdAt < 450 && lastBtMediaCmdGroup === group) {
      console.log(`[BT/${source}] Ignoring duplicate media command ${action} (${now - lastBtMediaCmdAt} ms)`);
      return;
    }
    lastBtMediaCmdAt = now;
    lastBtMediaCmdGroup = group;

    if (action === 'next') {
      console.log(`[BT/${source}] Received: Next`);
      pushBtEvent(`[BT/${source}] Skipped to next YouTube track.`, 'info');
      ytNextTrack();
      return;
    }
    if (action === 'previous') {
      console.log(`[BT/${source}] Received: Previous`);
      pushBtEvent(`[BT/${source}] Switched to previous YouTube track.`, 'info');
      ytPreviousTrack();
      return;
    }
    if (action === 'stop') {
      console.log(`[BT/${source}] Received: Stop`);
      if (source === 'MPRIS') {
        stopYt();
      } else if (ytStatus.isActive) {
        recordCurrentYtProgress(true);
        sendMpvCommand(["set_property", "pause", true]);
        ytStatus.isPlaying = false;
        syncYtMprisProperties();
      }
      return;
    }

    if (action === 'play') {
      if (!ytStatus.isActive && ytQueue.length > 0) {
        console.log(`[BT/${source}] Received: Play (starting YouTube queue)`);
        pushBtEvent(`[BT/${source}] Starting YouTube queue.`, 'info');
        playYtQueueItem(0);
        return;
      }
      if (!ytStatus.isActive) return;

      // Single-button BT speakers often send AVRCP Play even when already playing
      if (ytStatus.isPlaying && now - ytLastTrackStartMs > 1500) {
        console.log(`[BT/${source}] Received Play while already playing -> pausing YouTube`);
        pushBtEvent(`[BT/${source}] Play button pressed while playing -> paused YouTube.`, 'info');
        recordCurrentYtProgress(true);
        sendMpvCommand(["set_property", "pause", true]);
        ytStatus.isPlaying = false;
        syncYtMprisProperties();
      } else {
        console.log(`[BT/${source}] Received: Play -> resuming`);
        pushBtEvent(`[BT/${source}] Resumed YouTube playback.`, 'info');
        sendMpvCommand(["set_property", "pause", false]);
        ytStatus.isPlaying = true;
        syncYtMprisProperties();
      }
      return;
    }

    if (action === 'pause') {
      console.log(`[BT/${source}] Received: Pause`);
      if (ytStatus.isActive) {
        pushBtEvent(`[BT/${source}] Paused YouTube playback.`, 'info');
        recordCurrentYtProgress(true);
        sendMpvCommand(["set_property", "pause", true]);
        ytStatus.isPlaying = false;
        syncYtMprisProperties();
      }
      return;
    }

    // play-pause
    if (!ytStatus.isActive && ytQueue.length > 0) {
      console.log(`[BT/${source}] Received: PlayPause -> starting queue`);
      pushBtEvent(`[BT/${source}] Starting YouTube queue.`, 'info');
      playYtQueueItem(0);
    } else if (ytStatus.isActive) {
      const nextPlaying = !ytStatus.isPlaying;
      console.log(`[BT/${source}] Received: PlayPause -> ${nextPlaying ? 'Play' : 'Pause'}`);
      pushBtEvent(`[BT/${source}] YouTube ${nextPlaying ? 'resumed' : 'paused'}.`, 'info');
      ytStatus.isPlaying = nextPlaying;
      if (!nextPlaying) {
        recordCurrentYtProgress(true);
      }
      sendMpvCommand(["set_property", "pause", !nextPlaying]);
      syncYtMprisProperties();
    }
  };

  // --- MPRIS2 D-Bus bridge for YouTube (enables Bluetooth speaker Play/Pause/Next/Prev via BlueZ mpris-proxy) ---
  const YT_MPRIS_BUS_NAME = 'org.mpris.MediaPlayer2.nasberry_youtube';
  const YT_MPRIS_OBJECT_PATH = '/org/mpris/MediaPlayer2';
  const { Interface: DBusInterface } = dbus.interface;

  let mprisBus: dbus.MessageBus | null = null;
  let mprisPlayerIface: any = null;
  let mprisRegistered = false;
  let mprisLastPlaybackStatus = 'Stopped';
  let mprisLastTrackKey = '';
  let mprisLastLoopStatus = 'None';
  let mprisLastShuffle = false;

  const getYtMprisPlaybackStatus = (): string => {
    if (!ytStatus.isActive) return 'Stopped';
    return ytStatus.isPlaying ? 'Playing' : 'Paused';
  };

  const getYtMprisLoopStatus = (): string => {
    if (ytStatus.repeatState === 2) return 'Track';
    if (ytStatus.repeatState === 1) return 'Playlist';
    return 'None';
  };

  const buildYtMprisMetadata = () => {
    if (!ytStatus.isActive) return {};
    const lengthUs = BigInt(Math.max(0, Math.round((ytStatus.duration || 0) * 1000000)));
    const trackIdx = Math.max(0, ytCurrentIndex);
    return {
      'mpris:trackid': new dbus.Variant('o', `/org/mpris/MediaPlayer2/Track/${trackIdx}`),
      'mpris:length': new dbus.Variant('x', lengthUs),
      'xesam:title': new dbus.Variant('s', ytStatus.title || 'YouTube'),
      'xesam:artist': new dbus.Variant('as', [ytStatus.channel || 'YouTube']),
    };
  };

  const syncYtMprisProperties = () => {
    if (!mprisPlayerIface || !mprisRegistered) return;
    try {
      const changed: Record<string, any> = {};
      const nextStatus = getYtMprisPlaybackStatus();
      if (nextStatus !== mprisLastPlaybackStatus) {
        mprisLastPlaybackStatus = nextStatus;
        changed.PlaybackStatus = nextStatus;
      }
      const nextLoop = getYtMprisLoopStatus();
      if (nextLoop !== mprisLastLoopStatus) {
        mprisLastLoopStatus = nextLoop;
        changed.LoopStatus = nextLoop;
      }
      if (ytStatus.isShuffle !== mprisLastShuffle) {
        mprisLastShuffle = ytStatus.isShuffle;
        changed.Shuffle = ytStatus.isShuffle;
      }
      const trackKey = `${ytStatus.isActive}|${ytCurrentIndex}|${ytStatus.title}|${ytStatus.channel}|${ytStatus.duration}`;
      if (trackKey !== mprisLastTrackKey) {
        mprisLastTrackKey = trackKey;
        changed.Metadata = buildYtMprisMetadata();
      }
      if (Object.keys(changed).length > 0) {
        DBusInterface.emitPropertiesChanged(mprisPlayerIface, changed, []);
      }
    } catch (e: any) {
      console.warn('[MPRIS] Error updating properties:', e?.message || e);
    }
  };

  const ensureYtMprisRegistered = async () => {
    if (!mprisBus) return;
    if (!mprisRegistered) {
      try {
        await mprisBus.requestName(
          YT_MPRIS_BUS_NAME,
          dbus.NameFlag.REPLACE_EXISTING | dbus.NameFlag.DO_NOT_QUEUE
        );
        mprisRegistered = true;
        console.log(`[MPRIS] Registered D-Bus player: ${YT_MPRIS_BUS_NAME}`);
      } catch (e: any) {
        console.warn('[MPRIS] Failed to acquire D-Bus name:', e?.message || e);
        return;
      }
    }
    syncYtMprisProperties();
  };

  const releaseYtMprisRegistration = async () => {
    if (!mprisBus || !mprisRegistered) return;
    try {
      syncYtMprisProperties();
      mprisRegistered = false;
      mprisLastPlaybackStatus = 'Stopped';
      mprisLastTrackKey = '';
      await mprisBus.releaseName(YT_MPRIS_BUS_NAME);
      console.log(`[MPRIS] Released D-Bus name: ${YT_MPRIS_BUS_NAME}`);
    } catch (e: any) {
      mprisRegistered = false;
      console.warn('[MPRIS] Error releasing D-Bus name:', e?.message || e);
    }
  };

  const ytNextTrack = () => {
    const configDataNext = readAppConfigSync();
    if (configDataNext.musicDisappearingQueue && ytCurrentIndex >= 0 && ytCurrentIndex < ytQueue.length) {
      ytQueue.splice(ytCurrentIndex, 1);
      if (ytQueue.length === 0) {
        stopYt();
        return;
      }
      if (ytStatus.isShuffle) {
        playYtQueueItem(Math.floor(Math.random() * ytQueue.length));
      } else if (ytCurrentIndex < ytQueue.length) {
        playYtQueueItem(ytCurrentIndex);
      } else {
        playYtQueueItem(0);
      }
    } else if (ytQueue.length > 0) {
      if (ytStatus.isShuffle) {
        playYtQueueItem(Math.floor(Math.random() * ytQueue.length));
      } else {
        playYtQueueItem(ytCurrentIndex + 1);
      }
    }
  };

  const ytPreviousTrack = () => {
    if (ytStatus.position > 3) {
      sendMpvCommand(["seek", 0, "absolute"]);
    } else {
      playYtQueueItem(ytCurrentIndex - 1);
    }
  };

  const initYtMprisService = () => {
    try {
      const audioEnv = getAudioEnv();
      const busAddress = audioEnv.DBUS_SESSION_BUS_ADDRESS;
      if (!busAddress) {
        console.log('[MPRIS] D-Bus session bus unavailable — relying on direct AVRCP input (/dev/input).');
        return;
      }

      class MprisRoot extends DBusInterface {
        get CanQuit() { return false; }
        get CanRaise() { return false; }
        get HasTrackList() { return false; }
        get Identity() { return 'NASBerry YouTube'; }
        get DesktopEntry() { return 'nasberry'; }
        get SupportedUriSchemes() { return ['https', 'http']; }
        get SupportedMimeTypes() { return ['audio/mpeg', 'audio/mp4', 'audio/webm']; }
        Raise() {}
        Quit() {}
      }
      MprisRoot.configureMembers({
        properties: {
          CanQuit: { signature: 'b', access: 'read' },
          CanRaise: { signature: 'b', access: 'read' },
          HasTrackList: { signature: 'b', access: 'read' },
          Identity: { signature: 's', access: 'read' },
          DesktopEntry: { signature: 's', access: 'read' },
          SupportedUriSchemes: { signature: 'as', access: 'read' },
          SupportedMimeTypes: { signature: 'as', access: 'read' },
        },
        methods: {
          Raise: { inSignature: '', outSignature: '' },
          Quit: { inSignature: '', outSignature: '' },
        },
      });

      class MprisPlayer extends DBusInterface {
        get PlaybackStatus() { return getYtMprisPlaybackStatus(); }
        get LoopStatus() { return getYtMprisLoopStatus(); }
        set LoopStatus(val: string) {
          ytStatus.repeatState = val === 'Track' ? 2 : val === 'Playlist' ? 1 : 0;
          syncYtMprisProperties();
        }
        get Rate() { return 1.0; }
        set Rate(_val: number) {}
        get Shuffle() { return ytStatus.isShuffle; }
        set Shuffle(val: boolean) {
          ytStatus.isShuffle = Boolean(val);
          syncYtMprisProperties();
        }
        get Metadata() { return buildYtMprisMetadata(); }
        get Volume() { return 1.0; }
        set Volume(_val: number) {}
        get Position() {
          return BigInt(Math.max(0, Math.floor((ytStatus.position || 0) * 1000000)));
        }
        get MinimumRate() { return 1.0; }
        get MaximumRate() { return 1.0; }
        get CanGoNext() { return true; }
        get CanGoPrevious() { return true; }
        get CanPlay() { return true; }
        get CanPause() { return true; }
        get CanSeek() { return true; }
        get CanControl() { return true; }

        Next() {
          handleBtYoutubeMediaCommand('next', 'MPRIS');
        }
        Previous() {
          handleBtYoutubeMediaCommand('previous', 'MPRIS');
        }
        Pause() {
          handleBtYoutubeMediaCommand('pause', 'MPRIS');
        }
        PlayPause() {
          handleBtYoutubeMediaCommand('play-pause', 'MPRIS');
        }
        Stop() {
          handleBtYoutubeMediaCommand('stop', 'MPRIS');
        }
        Play() {
          handleBtYoutubeMediaCommand('play', 'MPRIS');
        }
        Seek(offset: bigint) {
          if (ytStatus.isActive) {
            sendMpvCommand(["seek", Number(offset) / 1000000, "relative"]);
          }
        }
        SetPosition(_trackId: string, position: bigint) {
          if (ytStatus.isActive) {
            sendMpvCommand(["seek", Number(position) / 1000000, "absolute"]);
          }
        }
        OpenUri(_uri: string) {}
      }
      MprisPlayer.configureMembers({
        properties: {
          PlaybackStatus: { signature: 's', access: 'read' },
          LoopStatus: { signature: 's', access: 'readwrite' },
          Rate: { signature: 'd', access: 'readwrite' },
          Shuffle: { signature: 'b', access: 'readwrite' },
          Metadata: { signature: 'a{sv}', access: 'read' },
          Volume: { signature: 'd', access: 'readwrite' },
          Position: { signature: 'x', access: 'read' },
          MinimumRate: { signature: 'd', access: 'read' },
          MaximumRate: { signature: 'd', access: 'read' },
          CanGoNext: { signature: 'b', access: 'read' },
          CanGoPrevious: { signature: 'b', access: 'read' },
          CanPlay: { signature: 'b', access: 'read' },
          CanPause: { signature: 'b', access: 'read' },
          CanSeek: { signature: 'b', access: 'read' },
          CanControl: { signature: 'b', access: 'read' },
        },
        methods: {
          Next: { inSignature: '', outSignature: '' },
          Previous: { inSignature: '', outSignature: '' },
          Pause: { inSignature: '', outSignature: '' },
          PlayPause: { inSignature: '', outSignature: '' },
          Stop: { inSignature: '', outSignature: '' },
          Play: { inSignature: '', outSignature: '' },
          Seek: { inSignature: 'x', outSignature: '' },
          SetPosition: { inSignature: 'ox', outSignature: '' },
          OpenUri: { inSignature: 's', outSignature: '' },
        },
        signals: {
          Seeked: { signature: 'x' },
        },
      });

      const bus = dbus.sessionBus({ busAddress });
      bus.on('error', (err: any) => {
        console.warn('[MPRIS] D-Bus connection error:', err?.message || err);
      });
      const rootIface = new MprisRoot('org.mpris.MediaPlayer2');
      const playerIface = new MprisPlayer('org.mpris.MediaPlayer2.Player');
      bus.export(YT_MPRIS_OBJECT_PATH, rootIface);
      bus.export(YT_MPRIS_OBJECT_PATH, playerIface);
      mprisBus = bus;
      mprisPlayerIface = playerIface;
      console.log(`[MPRIS] YouTube MPRIS2 interface ready on ${busAddress}`);
    } catch (e: any) {
      console.warn('[MPRIS] MPRIS2 initialization failed (BT media buttons may require AVRCP input):', e?.message || e);
    }
  };
  initYtMprisService();

  // --- Direct Linux AVRCP /dev/input/event* listener (works even without mpris-proxy) ---
  const avrcpInputStreams = new Map<string, fs.ReadStream>();
  const avrcpDeniedNotified = new Set<string>();

  const attachAvrcpDevice = (eventName: string, devName: string) => {
    const devPath = `/dev/input/${eventName}`;
    if (avrcpInputStreams.has(devPath)) return;

    try {
      const stream = fs.createReadStream(devPath, { highWaterMark: 48 });
      avrcpInputStreams.set(devPath, stream);
      let pendingBuf = Buffer.alloc(0);
      const defaultEvtSize = (process.arch === 'arm64' || process.arch === 'x64') ? 24 : 16;

      console.log(`[BT/AVRCP] Monitoring hardware media keys: ${devName} (${devPath})`);
      pushBtEvent(`[BT/AVRCP] Enabled hardware button listener: ${devName} (${devPath}).`, 'info');

      stream.on('data', (chunk: Buffer | string) => {
        const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        pendingBuf = Buffer.concat([pendingBuf, bufChunk]);

        // Detect 24-byte (64-bit / _TIME_BITS=64) vs 16-byte (32-bit) Linux input_event struct
        let evtSize = defaultEvtSize;
        if (pendingBuf.length >= 24 && pendingBuf.length % 24 === 0 && pendingBuf.length % 16 !== 0) {
          evtSize = 24;
        } else if (evtSize === 16 && pendingBuf.length >= 24) {
          const type16 = pendingBuf.readUInt16LE(8);
          const type24 = pendingBuf.readUInt16LE(16);
          if (type16 > 20 && type24 <= 5 && pendingBuf.length % 24 === 0) {
            evtSize = 24;
          }
        }

        while (pendingBuf.length >= evtSize) {
          const frame = pendingBuf.subarray(0, evtSize);
          pendingBuf = pendingBuf.subarray(evtSize);
          const typeOffset = evtSize === 24 ? 16 : 8;
          const codeOffset = evtSize === 24 ? 18 : 10;
          const valueOffset = evtSize === 24 ? 20 : 12;

          const type = frame.readUInt16LE(typeOffset);
          const code = frame.readUInt16LE(codeOffset);
          const value = frame.readInt32LE(valueOffset);

          // EV_KEY (1) with value === 1 (key press)
          if (type === 1 && value === 1) {
            if (!ytStatus.isActive) continue;
            switch (code) {
              case 164: // KEY_PLAYPAUSE
                handleBtYoutubeMediaCommand('play-pause', 'AVRCP');
                break;
              case 200: // KEY_PLAYCD
              case 207: // KEY_PLAY
                handleBtYoutubeMediaCommand('play', 'AVRCP');
                break;
              case 201: // KEY_PAUSECD
              case 119: // KEY_PAUSE
              case 166: // KEY_STOPCD
                handleBtYoutubeMediaCommand('pause', 'AVRCP');
                break;
              case 163: // KEY_NEXTSONG
                handleBtYoutubeMediaCommand('next', 'AVRCP');
                break;
              case 165: // KEY_PREVIOUSSONG
                handleBtYoutubeMediaCommand('previous', 'AVRCP');
                break;
            }
          }
        }
      });

      stream.on('error', (err: any) => {
        avrcpInputStreams.delete(devPath);
        try { stream.destroy(); } catch {}
        if (err?.code === 'EACCES') {
          if (!avrcpDeniedNotified.has(devPath)) {
            avrcpDeniedNotified.add(devPath);
            console.warn(`[BT/AVRCP] Permission denied for ${devPath} (${devName}) (EACCES). Add user to the 'input' group.`);
            pushBtEvent(`[BT/AVRCP] Cannot read ${devPath} (${devName}) — add user to the 'input' group (sudo usermod -aG input $USER).`, 'error');
          }
        }
      });

      stream.on('close', () => {
        avrcpInputStreams.delete(devPath);
      });
    } catch (e: any) {
      avrcpInputStreams.delete(devPath);
    }
  };

  const scanAvrcpInputDevices = () => {
    try {
      const sysInputDir = '/sys/class/input';
      if (!fs.existsSync(sysInputDir)) return;
      const entries = fs.readdirSync(sysInputDir);
      const activeEventPaths = new Set<string>();

      for (const entry of entries) {
        if (!/^event\d+$/.test(entry)) continue;
        const devDir = path.join(sysInputDir, entry, 'device');
        const namePath = path.join(devDir, 'name');
        const busPath = path.join(devDir, 'id', 'bustype');
        let devName = '';
        let busType = '';
        try {
          if (fs.existsSync(namePath)) devName = fs.readFileSync(namePath, 'utf-8').trim();
          if (fs.existsSync(busPath)) busType = fs.readFileSync(busPath, 'utf-8').trim();
        } catch {
          continue;
        }

        // BUS_BLUETOOTH = 0005 or BlueZ virtual AVRCP uinput device
        const isBtOrAvrcp = busType === '0005' || /avrcp/i.test(devName);
        if (!isBtOrAvrcp) continue;

        const devPath = `/dev/input/${entry}`;
        activeEventPaths.add(devPath);
        attachAvrcpDevice(entry, devName || entry);
      }

      // Close streams whose sysfs nodes disappeared (BT device disconnected)
      for (const [devPath, stream] of avrcpInputStreams.entries()) {
        if (!activeEventPaths.has(devPath)) {
          avrcpInputStreams.delete(devPath);
          try { stream.destroy(); } catch {}
        }
      }
    } catch {}
  };

  scanAvrcpInputDevices();
  setInterval(scanAvrcpInputDevices, 5000);

  let ytLibraryCache: any[] | null = null;

  function loadYtLibrary(): any[] {
    if (ytLibraryCache) return ytLibraryCache;
    if (fs.existsSync(YT_LIBRARY_FILE)) {
      try {
        ytLibraryCache = JSON.parse(fs.readFileSync(YT_LIBRARY_FILE, 'utf-8'));
        return ytLibraryCache || [];
      } catch (e) {
        ytLibraryCache = [];
        return [];
      }
    }
    ytLibraryCache = [];
    return [];
  }

  function saveYtLibrary(lib: any[]) {
    ytLibraryCache = lib;
    const payload = JSON.stringify(lib, null, 2);
    (async () => {
      try {
        if (!fs.existsSync(USER_DATA_DIR)) {
          await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        await fs.promises.writeFile(YT_LIBRARY_FILE, payload);
      } catch (e) {
        console.warn('[YouTube] Failed to save library:', e);
      }
    })();
  }

  const ALLOWED_YT_PLAYLIST_COLORS = new Set([
    '#ef4444', '#f97316', '#f59e0b', '#10b981', '#06b6d4',
    '#3b82f6', '#8b5cf6', '#ec4899', '#64748b',
  ]);

  function sanitizeYtPlaylistColor(raw: any): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().toLowerCase();
    return ALLOWED_YT_PLAYLIST_COLORS.has(trimmed) ? trimmed : undefined;
  }

  function sanitizeYtPlaylistEmoji(raw: any): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return Array.from(trimmed).slice(0, 2).join('');
  }

  interface YtFavoritePlaylist {
    id: string;
    name: string;
    videoIds: string[];
    createdAt: number;
    color?: string;
    emoji?: string;
  }

  interface YtPlaylistsStore {
    playlists: YtFavoritePlaylist[];
    lastUsedPlaylistId: string;
  }

  let ytPlaylistsCache: YtPlaylistsStore | null = null;

  function loadYtPlaylistsStore(): YtPlaylistsStore {
    const lib = loadYtLibrary();
    const libIds = new Set(lib.map((i: any) => i?.id).filter(Boolean));
    if (ytPlaylistsCache) {
      return ytPlaylistsCache;
    }
    if (fs.existsSync(YT_PLAYLISTS_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(YT_PLAYLISTS_FILE, 'utf-8'));
        if (parsed && Array.isArray(parsed.playlists) && parsed.playlists.length > 0) {
          const normalized: YtFavoritePlaylist[] = parsed.playlists
            .filter((p: any) => p && typeof p.id === 'string' && p.id.trim())
            .map((p: any) => {
              const color = sanitizeYtPlaylistColor(p.color);
              const emoji = sanitizeYtPlaylistEmoji(p.emoji);
              return {
                id: p.id,
                name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Favorites',
                videoIds: Array.isArray(p.videoIds)
                  ? Array.from(new Set(p.videoIds.filter((vid: any) => typeof vid === 'string' && libIds.has(vid))))
                  : [],
                createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
                ...(color ? { color } : {}),
                ...(emoji ? { emoji } : {}),
              };
            });
          if (normalized.length > 0) {
            // Ensure any library items missing from all playlists appear in the first playlist
            const assigned = new Set<string>();
            for (const p of normalized) {
              for (const vid of p.videoIds) assigned.add(vid);
            }
            let migrated = false;
            for (const item of lib) {
              if (item?.id && !assigned.has(item.id)) {
                normalized[0].videoIds.push(item.id);
                assigned.add(item.id);
                migrated = true;
              }
            }
            const lastUsed =
              typeof parsed.lastUsedPlaylistId === 'string' &&
              normalized.some((p) => p.id === parsed.lastUsedPlaylistId)
                ? parsed.lastUsedPlaylistId
                : normalized[0].id;
            ytPlaylistsCache = { playlists: normalized, lastUsedPlaylistId: lastUsed };
            if (migrated) saveYtPlaylistsStore(ytPlaylistsCache);
            return ytPlaylistsCache;
          }
        }
      } catch (e) {
        console.warn('[YouTube] Failed to parse playlists file, migrating from library:', e);
      }
    }

    const defaultPlaylist: YtFavoritePlaylist = {
      id: 'default',
      name: 'Favorites',
      videoIds: lib.map((i: any) => i?.id).filter((vid: any): vid is string => typeof vid === 'string'),
      createdAt: Date.now(),
    };
    ytPlaylistsCache = {
      playlists: [defaultPlaylist],
      lastUsedPlaylistId: defaultPlaylist.id,
    };
    saveYtPlaylistsStore(ytPlaylistsCache);
    return ytPlaylistsCache;
  }

  function saveYtPlaylistsStore(store: YtPlaylistsStore) {
    ytPlaylistsCache = store;
    const payload = JSON.stringify(store, null, 2);
    (async () => {
      try {
        if (!fs.existsSync(USER_DATA_DIR)) {
          await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        await fs.promises.writeFile(YT_PLAYLISTS_FILE, payload);
      } catch (e) {
        console.warn('[YouTube] Failed to save playlists:', e);
      }
    })();
  }

  function ensureYtLibraryItem(item: any): any[] {
    const lib = loadYtLibrary();
    if (item?.id && !lib.some((i: any) => i.id === item.id)) {
      const outcome = ytLastTrackOutcome.get(item.id);
      const enrichedItem = outcome
        ? {
            ...item,
            ...(outcome.isAgeRestricted ? { isAgeRestricted: true } : {}),
            ...(outcome.preferredStrategy ? { preferredStrategy: outcome.preferredStrategy } : {}),
          }
        : item;
      lib.push(enrichedItem);
      saveYtLibrary(lib);
    }
    return lib;
  }

  function pruneOrphanYtLibraryItems(store: YtPlaylistsStore): any[] {
    const referenced = new Set<string>();
    for (const p of store.playlists) {
      for (const vid of p.videoIds) referenced.add(vid);
    }
    const lib = loadYtLibrary().filter((i: any) => i?.id && referenced.has(i.id));
    saveYtLibrary(lib);
    return lib;
  }

  function updateYtStatusFromLibrary() {
    if (ytCurrentIndex >= 0 && ytCurrentIndex < ytQueue.length) {
      const currentItem = ytQueue[ytCurrentIndex];
      const lib = loadYtLibrary();
      ytStatus.isSaved = lib.some((item: any) => item.id === currentItem.id);
    } else {
      ytStatus.isSaved = false;
    }
  }

  function cleanupYtIpc() {
    if (ytIpcRetryTimer) {
      clearTimeout(ytIpcRetryTimer);
      ytIpcRetryTimer = null;
    }
    if (ytIpcSocket) {
      try { ytIpcSocket.destroy(); } catch {}
      ytIpcSocket = null;
    }
  }

  type YtStrategyId =
    | 'default_nocookie'
    | 'tv_mweb_pot_nocookie'
    | 'web_embedded_nocookie'
    | 'android_vr_nocookie'
    | 'android_nocookie'
    | 'tv_mweb_pot_cookies'
    | 'default_cookies'
    | 'tv_safari_cookies'
    | 'tv_cookies'
    | 'web_mweb_cookies';

  interface YtExtractionStrategy {
    id: YtStrategyId;
    label: string;
    includeCookies: boolean;
    needsJsChallenge: boolean;
    extraArgs: string[];
  }

  interface YtStrategyStat {
    successCount: number;
    failCount: number;
    consecutiveFails: number;
    lastSuccessAt: number;
    lastFailAt: number;
    avgLatencyMs: number;
    cooldownUntil: number;
  }

  const YT_NO_COOKIE_STRATEGIES: YtExtractionStrategy[] = [
    { id: 'default_nocookie', label: 'default (no cookies)', includeCookies: false, needsJsChallenge: true, extraArgs: [] },
    { id: 'tv_mweb_pot_nocookie', label: 'tv,web_creator,mweb+missing_pot (no cookies)', includeCookies: false, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=tv,web_creator,mweb;formats=missing_pot'] },
    { id: 'web_embedded_nocookie', label: 'web_embedded,web+missing_pot (no cookies)', includeCookies: false, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=web_embedded,web;formats=missing_pot'] },
    { id: 'android_vr_nocookie', label: 'android_vr (no cookies)', includeCookies: false, needsJsChallenge: false, extraArgs: ['--extractor-args', 'youtube:player_client=android_vr'] },
    { id: 'android_nocookie', label: 'android (no cookies)', includeCookies: false, needsJsChallenge: false, extraArgs: ['--extractor-args', 'youtube:player_client=android'] },
  ];

  const YT_COOKIE_STRATEGIES: YtExtractionStrategy[] = [
    { id: 'tv_mweb_pot_cookies', label: 'tv,web_creator,mweb+missing_pot+cookies', includeCookies: true, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=tv,web_creator,mweb;formats=missing_pot'] },
    { id: 'default_cookies', label: 'default+cookies', includeCookies: true, needsJsChallenge: true, extraArgs: [] },
    { id: 'tv_safari_cookies', label: 'tv,web_safari+cookies', includeCookies: true, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=tv,web_safari'] },
    { id: 'tv_cookies', label: 'tv+cookies', includeCookies: true, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=tv'] },
    { id: 'web_mweb_cookies', label: 'web_creator,mweb,web+cookies', includeCookies: true, needsJsChallenge: true, extraArgs: ['--extractor-args', 'youtube:player_client=web_creator,mweb,web'] },
  ];

  const ALL_YT_STRATEGIES: YtExtractionStrategy[] = [...YT_NO_COOKIE_STRATEGIES, ...YT_COOKIE_STRATEGIES];

  const loadYtStrategyStats = (): Record<string, YtStrategyStat> => {
    try {
      if (!fs.existsSync(YT_STRATEGY_STATS_FILE)) return {};
      const parsed = JSON.parse(fs.readFileSync(YT_STRATEGY_STATS_FILE, 'utf-8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };

  let ytStrategyStats: Record<string, YtStrategyStat> = loadYtStrategyStats();
  let ytStrategyStatsSaveTimer: NodeJS.Timeout | null = null;
  const ytLastTrackOutcome = new Map<string, { isAgeRestricted: boolean; preferredStrategy: YtStrategyId }>();

  const scheduleSaveYtStrategyStats = () => {
    if (ytStrategyStatsSaveTimer) return;
    ytStrategyStatsSaveTimer = setTimeout(async () => {
      ytStrategyStatsSaveTimer = null;
      try {
        if (!fs.existsSync(USER_DATA_DIR)) {
          await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        await fs.promises.writeFile(YT_STRATEGY_STATS_FILE, JSON.stringify(ytStrategyStats, null, 2));
      } catch (e: any) {
        console.warn('[YouTube] Failed to persist strategy stats:', e?.message || e);
      }
    }, 2000);
  };

  const getYtStrategyStat = (id: YtStrategyId): YtStrategyStat => {
    if (!ytStrategyStats[id]) {
      ytStrategyStats[id] = {
        successCount: 0,
        failCount: 0,
        consecutiveFails: 0,
        lastSuccessAt: 0,
        lastFailAt: 0,
        avgLatencyMs: 0,
        cooldownUntil: 0,
      };
    }
    return ytStrategyStats[id];
  };

  const recordYtStrategySuccess = (id: YtStrategyId | undefined, latencyMs: number) => {
    if (!id) return;
    const s = getYtStrategyStat(id);
    s.successCount += 1;
    s.consecutiveFails = 0;
    s.lastSuccessAt = Date.now();
    s.cooldownUntil = 0;
    if (Number.isFinite(latencyMs) && latencyMs > 0) {
      s.avgLatencyMs = s.avgLatencyMs > 0 ? Math.round(s.avgLatencyMs * 0.65 + latencyMs * 0.35) : Math.round(latencyMs);
    }
    scheduleSaveYtStrategyStats();
  };

  const recordYtStrategyFailure = (id: YtStrategyId | undefined, cooldownMs = 0) => {
    if (!id) return;
    const s = getYtStrategyStat(id);
    s.failCount += 1;
    s.consecutiveFails += 1;
    s.lastFailAt = Date.now();
    if (cooldownMs > 0) {
      // Exponential backoff for persistently failing clients (20m -> 40m -> 80m -> ... capped at 6h)
      const multiplier = Math.min(18, Math.pow(2, Math.max(0, s.consecutiveFails - 1)));
      const effectiveCooldown = Math.min(6 * 60 * 60 * 1000, cooldownMs * multiplier);
      s.cooldownUntil = Math.max(s.cooldownUntil, Date.now() + effectiveCooldown);
    }
    scheduleSaveYtStrategyStats();
  };

  const resetYtCookieStrategyCooldowns = () => {
    for (const strat of YT_COOKIE_STRATEGIES) {
      const s = ytStrategyStats[strat.id];
      if (s) {
        s.cooldownUntil = 0;
        s.consecutiveFails = 0;
      }
    }
    scheduleSaveYtStrategyStats();
  };

  const sortStrategiesByScore = (
    pool: YtExtractionStrategy[],
    preferredStrategyId?: string,
    excludeIds?: Set<string>
  ): YtExtractionStrategy[] => {
    const now = Date.now();
    const baseOrder = new Map(pool.map((s, idx) => [s.id, idx]));
    const filtered = excludeIds ? pool.filter(s => !excludeIds.has(s.id)) : [...pool];
    return filtered.sort((a, b) => {
      const sa = ytStrategyStats[a.id];
      const sb = ytStrategyStats[b.id];
      const aCooled = Boolean(sa && sa.cooldownUntil > now);
      const bCooled = Boolean(sb && sb.cooldownUntil > now);
      if (aCooled !== bCooled) return aCooled ? 1 : -1;

      const aPref = Boolean(preferredStrategyId && a.id === preferredStrategyId);
      const bPref = Boolean(preferredStrategyId && b.id === preferredStrategyId);
      if (aPref !== bPref) return aPref ? -1 : 1;

      const scoreOf = (st?: YtStrategyStat) => {
        if (!st) return 0;
        const recencyBonus = st.lastSuccessAt > 0 && st.lastSuccessAt > st.lastFailAt ? 3 : 0;
        return st.successCount - st.consecutiveFails * 2 + recencyBonus;
      };
      const scoreDiff = scoreOf(sb) - scoreOf(sa);
      if (scoreDiff !== 0) return scoreDiff;

      const aSucc = sa?.lastSuccessAt || 0;
      const bSucc = sb?.lastSuccessAt || 0;
      if (bSucc !== aSucc) return bSucc - aSucc;

      const aLat = sa?.avgLatencyMs || 0;
      const bLat = sb?.avgLatencyMs || 0;
      if (aLat > 0 && bLat > 0 && aLat !== bLat) return aLat - bLat;

      return (baseOrder.get(a.id) ?? 99) - (baseOrder.get(b.id) ?? 99);
    });
  };

  const updateYtFavoriteMetadata = (
    videoId: string | undefined,
    patch: { isAgeRestricted?: boolean; preferredStrategy?: YtStrategyId }
  ) => {
    if (!videoId) return;
    const lib = loadYtLibrary();
    const idx = lib.findIndex((i: any) => i.id === videoId);
    if (idx === -1) return;
    const existing = lib[idx];
    const nextIsAge = patch.isAgeRestricted !== undefined ? Boolean(patch.isAgeRestricted || existing.isAgeRestricted) : existing.isAgeRestricted;
    const nextPref = patch.preferredStrategy || existing.preferredStrategy;
    if (existing.isAgeRestricted === nextIsAge && existing.preferredStrategy === nextPref) {
      return;
    }
    lib[idx] = {
      ...existing,
      ...(nextIsAge ? { isAgeRestricted: true } : {}),
      ...(nextPref ? { preferredStrategy: nextPref } : {}),
    };
    saveYtLibrary(lib);
  };

  const isAgeRestrictedDiag = (text: string): boolean =>
    /Sign in to confirm your age|cookies-from-browser|Sorry, this content is age-restricted|age-restricted|LOGIN_REQUIRED/i.test(text);

  const isBotCheckDiag = (text: string): boolean =>
    /Sign in to confirm.*not a bot/i.test(text);

  const buildYtDlpBaseCliArgs = (includeCookies: boolean, needsJsChallenge = true, forceNodeRuntime = false): string[] => {
    const args: string[] = [];
    if (includeCookies && hasValidYtCookies()) {
      args.push('--cookies', YT_COOKIES_FILE);
    }
    const useAltRuntime =
      forceNodeRuntime || (ytPreferAltJsRuntimeUntil > Date.now() && Boolean(ytDlpCapabilities.nodeFallbackArg));
    const runtimeArg = useAltRuntime ? ytDlpCapabilities.nodeFallbackArg : ytDlpJsRuntimeArg;
    if (needsJsChallenge && runtimeArg) {
      args.push('--js-runtimes', runtimeArg);
    }
    if (needsJsChallenge && ytDlpCapabilities.supportsRemoteComponents) {
      args.push('--remote-components', 'ejs:github');
    }
    return args;
  };

  const runYtDlpExec = (args: string[], timeoutMs = 25000): Promise<{ ok: boolean; stdout: string; stderr: string; errorMsg?: string }> => {
    return new Promise((resolve) => {
      execFile(YT_DLP_BIN, args, { env: getAudioEnv(), timeout: timeoutMs, maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: stdout || '',
          stderr: stderr || '',
          errorMsg: err?.message
        });
      });
    });
  };

  const extractYtDlpDiagLines = (stderr: string): string[] => {
    const lines = stderr
      .split(/[\r\n]+/)
      .map(l => l.trim())
      .filter(Boolean);
    const runtimeLines = lines.filter(l =>
      /yt-dlp version|JS runtimes|\[jsc|Remote component|No supported JavaScript runtime|unsupported/i.test(l)
    );
    const errorLines = lines.filter(l =>
      /ERROR:|WARNING:|\[youtube\]|cookies|Sign in|age-restricted|player_client|PO Token|SABR/i.test(l)
    );
    const merged = Array.from(new Set([...runtimeLines.slice(0, 6), ...errorLines.slice(-14)]));
    return merged;
  };

  interface YtDirectResolveResult {
    ok: boolean;
    streamUrl?: string;
    title?: string;
    userAgent?: string;
    httpHeaders?: Record<string, string>;
    strategyId?: YtStrategyId;
    clientUsed?: string;
    usedCookies?: boolean;
    detectedAgeRestricted?: boolean;
    triedStrategyIds: YtStrategyId[];
    diagLines: string[];
    authDiagLines: string[];
  }

  const resolveYtStreamDirect = async (
    url: string,
    options: {
      includeCookiesOnly?: boolean;
      forceCookiesOnly?: boolean;
      preferredStrategyId?: string;
      excludeStrategyIds?: string[];
      shouldAbort?: () => boolean;
      onStepLog?: (msg: string, level?: 'info' | 'error' | 'success') => void;
    } = {}
  ): Promise<YtDirectResolveResult> => {
    const hasCookies = hasValidYtCookies();
    const excludeSet = new Set<string>(options.excludeStrategyIds || []);
    const cookiesOnly = Boolean(options.includeCookiesOnly || options.forceCookiesOnly);

    const noCookiePool = cookiesOnly ? [] : sortStrategiesByScore(YT_NO_COOKIE_STRATEGIES, options.preferredStrategyId, excludeSet);
    const cookiePool = hasCookies ? sortStrategiesByScore(YT_COOKIE_STRATEGIES, options.preferredStrategyId, excludeSet) : [];

    let bestDiagLines: string[] = [];
    let bestAuthDiagLines: string[] = [];
    let detectedAgeRestricted = cookiesOnly;
    const triedIds: YtStrategyId[] = [];

    const runStrategyList = async (
      list: YtExtractionStrategy[],
      phaseName: string,
      stopOnAdultPrompt: boolean
    ): Promise<YtDirectResolveResult | null> => {
      for (let idx = 0; idx < list.length; idx++) {
        if (options.shouldAbort?.()) break;
        const strat = list[idx];
        triedIds.push(strat.id);

        const buildArgsForStrat = (forceNodeRuntime: boolean) => [
          ...buildYtDlpBaseCliArgs(strat.includeCookies, strat.needsJsChallenge, forceNodeRuntime),
          ...strat.extraArgs,
          '-f', 'bestaudio*/bestaudio/best/b',
          '-J',
          '--no-playlist',
          '-v',
          url
        ];

        const stepStartMs = Date.now();
        const stepLabel = `[${idx + 1}/${list.length} ${phaseName}] ${strat.label}`;
        console.log(`[YouTube] Direct extraction ${stepLabel}: ${YT_DLP_BIN} ... ${url}`);
        options.onStepLog?.(`Trying ${stepLabel}...`, 'info');

        let res = await runYtDlpExec(buildArgsForStrat(false), 25000);
        if (options.shouldAbort?.()) break;

        let diag = extractYtDlpDiagLines(res.stderr);
        // Automatic JS runtime fallback (Node.js <-> Deno) if the primary JS runtime fails on challenge solving
        const jsRuntimeFailed = /Error running (?:deno|node) process|No supported JavaScript runtime/i.test(res.stderr);
        if (!res.ok && jsRuntimeFailed && strat.needsJsChallenge && ytDlpCapabilities.nodeFallbackArg && ytPreferAltJsRuntimeUntil <= Date.now()) {
          ytPreferAltJsRuntimeUntil = Date.now() + 30 * 60 * 1000;
          options.onStepLog?.(`Primary JS runtime failed — switching to ${ytDlpCapabilities.nodeFallbackArg} and retrying ${strat.label}...`, 'info');
          res = await runYtDlpExec(buildArgsForStrat(true), 25000);
          if (options.shouldAbort?.()) break;
          diag = extractYtDlpDiagLines(res.stderr);
        }

        const stepElapsedMs = Date.now() - stepStartMs;
        const stepElapsedSec = (stepElapsedMs / 1000).toFixed(2);
        const joinedDiag = diag.join(' ');

        if (diag.length > 0) {
          bestDiagLines = diag;
          if (strat.includeCookies) {
            bestAuthDiagLines = diag;
          }
        }

        if (res.ok && res.stdout.trim()) {
          try {
            const info = JSON.parse(res.stdout);
            const selectedFmt: any = info?.url
              ? info
              : info?.requested_formats?.find((f: any) => f?.url && f?.acodec !== 'none') ||
                info?.requested_formats?.[0];
            const streamUrl: string | undefined = selectedFmt?.url;
            if (streamUrl) {
              const mergedHeaders: Record<string, string> = {
                ...(info?.http_headers && typeof info.http_headers === 'object' ? info.http_headers : {}),
                ...(selectedFmt?.http_headers && typeof selectedFmt.http_headers === 'object' ? selectedFmt.http_headers : {}),
              };
              const hasHeaders = Object.keys(mergedHeaders).length > 0;
              options.onStepLog?.(`Strategy ${stepLabel} resolved stream in ${stepElapsedSec}s.`, 'success');
              return {
                ok: true,
                streamUrl,
                title: info?.title,
                userAgent: mergedHeaders['User-Agent'] || mergedHeaders['user-agent'],
                httpHeaders: hasHeaders ? mergedHeaders : undefined,
                strategyId: strat.id,
                clientUsed: strat.label,
                usedCookies: strat.includeCookies,
                detectedAgeRestricted,
                triedStrategyIds: [...excludeSet, ...triedIds] as YtStrategyId[],
                diagLines: diag,
                authDiagLines: bestAuthDiagLines
              };
            }
          } catch {}
        }

        const hitAdultPrompt = isAgeRestrictedDiag(joinedDiag);
        if (hitAdultPrompt) {
          detectedAgeRestricted = true;
        }

        const errorLine =
          diag.find((l) => /ERROR:/i.test(l)) ||
          diag.find((l) => /playability status:|WARNING:/i.test(l)) ||
          res.errorMsg ||
          'no stream URL returned';
        const shortReason = errorLine.length > 160 ? `${errorLine.slice(0, 157)}...` : errorLine;
        options.onStepLog?.(`Strategy ${stepLabel} failed in ${stepElapsedSec}s (${shortReason})`, 'error');

        if (stopOnAdultPrompt && hitAdultPrompt) {
          // Do not penalize no-cookie strategy when a video simply requires age verification
          if (hasCookies) {
            options.onStepLog?.(`Age-restricted (18+) video detected — switching immediately to cookies strategies...`, 'info');
          } else {
            options.onStepLog?.(`Age-restricted (18+) video detected, but no YouTube cookies.txt are configured.`, 'error');
          }
          break;
        }

        const needsCooldown = /403|needs to be reloaded|Sign in|not a bot|Error running deno|Requested format is not available/i.test(joinedDiag);
        recordYtStrategyFailure(strat.id, needsCooldown ? 20 * 60 * 1000 : 0);
      }
      return null;
    };

    const nowMs = Date.now();
    const isCooled = (s: YtExtractionStrategy) => Boolean(ytStrategyStats[s.id] && ytStrategyStats[s.id].cooldownUntil > nowMs);
    const activeNoCookiePool = noCookiePool.filter((s) => !isCooled(s));
    const cooledNoCookiePool = noCookiePool.filter(isCooled);
    const activeCookiePool = cookiePool.filter((s) => !isCooled(s));
    const cooledCookiePool = cookiePool.filter(isCooled);

    // 1) Try healthy (non-cooled) no-cookie strategies first — fast & avoids cookie rotation
    if (activeNoCookiePool.length > 0) {
      const noCookieHit = await runStrategyList(activeNoCookiePool, 'no-cookies', true);
      if (noCookieHit) return noCookieHit;
    } else if (cooledNoCookiePool.length > 0 && activeCookiePool.length > 0) {
      options.onStepLog?.(`All no-cookie strategies are on cooldown — jumping straight to healthy cookie strategies...`, 'info');
    }

    // 2) Try healthy (non-cooled) cookie strategies before wasting ~15-30s on cooled strategies
    if (!options.shouldAbort?.() && activeCookiePool.length > 0) {
      const cookieHit = await runStrategyList(activeCookiePool, 'cookies', false);
      if (cookieHit) return cookieHit;
    }

    // 3) Last resort: retry cooled no-cookie strategies (unless video is known 18+)
    if (!options.shouldAbort?.() && !detectedAgeRestricted && cooledNoCookiePool.length > 0) {
      const cooledNoCookieHit = await runStrategyList(cooledNoCookiePool, 'no-cookies retry', true);
      if (cooledNoCookieHit) return cooledNoCookieHit;
    }

    // 4) Last resort: retry cooled cookie strategies
    if (!options.shouldAbort?.() && cooledCookiePool.length > 0) {
      const cooledCookieHit = await runStrategyList(cooledCookiePool, 'cookies retry', false);
      if (cooledCookieHit) return cooledCookieHit;
    }

    return {
      ok: false,
      detectedAgeRestricted,
      triedStrategyIds: [...excludeSet, ...triedIds] as YtStrategyId[],
      diagLines: bestDiagLines,
      authDiagLines: bestAuthDiagLines
    };
  };

  const verifyDirectStreamUrl = async (
    streamUrl: string,
    userAgent?: string,
    httpHeaders?: Record<string, string>
  ): Promise<{ ok: boolean; status?: number }> => {
    try {
      const headers: Record<string, string> = { Range: 'bytes=0-0' };
      if (userAgent) headers['User-Agent'] = userAgent;
      if (httpHeaders) {
        for (const [k, v] of Object.entries(httpHeaders)) {
          const lower = k.toLowerCase();
          if (v && (lower === 'referer' || lower === 'origin')) {
            headers[k] = String(v).replace(/[\r\n]+/g, ' ');
          }
        }
      }
      const resp = await axios.get(streamUrl, {
        headers,
        timeout: 4500,
        responseType: 'arraybuffer',
        maxRedirects: 3,
        validateStatus: () => true,
      });
      if (resp.status === 401 || resp.status === 403 || resp.status === 410) {
        return { ok: false, status: resp.status };
      }
      return { ok: resp.status >= 200 && resp.status < 400, status: resp.status };
    } catch {
      // Network hiccup during probe: allow mpv to attempt playback normally
      return { ok: true };
    }
  };

  interface YtPrefetchEntry {
    videoId: string;
    streamUrl: string;
    userAgent?: string;
    httpHeaders?: Record<string, string>;
    strategyId?: YtStrategyId;
    clientUsed?: string;
    usedCookies?: boolean;
    detectedAgeRestricted?: boolean;
    triedStrategyIds: YtStrategyId[];
    fetchedAt: number;
  }
  const ytPrefetchCache = new Map<string, YtPrefetchEntry>();
  const ytPrefetchInFlight = new Set<string>();
  const YT_PREFETCH_TTL_MS = 4 * 60 * 1000;
  // Short-term cache of proven-playable stream URLs (populated on FIRST AUDIO, evicted on mpv failure)
  const ytRecentStreamCache = new Map<string, YtPrefetchEntry>();
  const YT_RECENT_STREAM_TTL_MS = 10 * 60 * 1000;

  const getNextAutoPlayYtItem = () => {
    if (ytStatus.isShuffle || ytStatus.repeatState === 2 || ytQueue.length === 0 || ytCurrentIndex < 0) {
      return null;
    }
    if (ytCurrentIndex + 1 < ytQueue.length) {
      return ytQueue[ytCurrentIndex + 1];
    }
    if (ytStatus.repeatState === 1 && ytQueue.length > 1) {
      return ytQueue[0];
    }
    return null;
  };

  const maybePrefetchNextYtItem = () => {
    const nextItem = getNextAutoPlayYtItem();
    if (!nextItem?.id) return;
    if (ytQueue[ytCurrentIndex]?.id === nextItem.id) return;
    const existing = ytPrefetchCache.get(nextItem.id);
    if (existing && Date.now() - existing.fetchedAt < YT_PREFETCH_TTL_MS) return;
    if (ytPrefetchInFlight.has(nextItem.id)) return;

    ytPrefetchInFlight.add(nextItem.id);
    const targetVideoId = nextItem.id;
    const nextUrl = `https://www.youtube.com/watch?v=${targetVideoId}`;
    const favMeta = loadYtLibrary().find((i: any) => i.id === targetVideoId);
    console.log(`[YouTube] Pre-fetching stream for next queue item: "${nextItem.title}"`);
    (async () => {
      try {
        const excludeIds: string[] = [];
        for (let attempt = 0; attempt < 3; attempt++) {
          const startedAt = Date.now();
          const res = await resolveYtStreamDirect(nextUrl, {
            forceCookiesOnly: Boolean(favMeta?.isAgeRestricted),
            preferredStrategyId: favMeta?.preferredStrategy,
            excludeStrategyIds: excludeIds,
          });
          if (!res.ok || !res.streamUrl) break;

          const probe = await verifyDirectStreamUrl(res.streamUrl, res.userAgent, res.httpHeaders);
          if (!probe.ok) {
            console.warn(`[YouTube] Pre-fetch rejected dead URL (${probe.status}) from ${res.clientUsed} for "${nextItem.title}"`);
            recordYtStrategyFailure(res.strategyId, 20 * 60 * 1000);
            if (res.strategyId) excludeIds.push(res.strategyId);
            continue;
          }

          recordYtStrategySuccess(res.strategyId, Date.now() - startedAt);
          ytPrefetchCache.set(targetVideoId, {
            videoId: targetVideoId,
            streamUrl: res.streamUrl,
            userAgent: res.userAgent,
            httpHeaders: res.httpHeaders,
            strategyId: res.strategyId,
            clientUsed: res.clientUsed,
            usedCookies: res.usedCookies,
            detectedAgeRestricted: res.detectedAgeRestricted,
            triedStrategyIds: res.triedStrategyIds,
            fetchedAt: Date.now(),
          });
          console.log(`[YouTube] Pre-fetched "${nextItem.title}" (${res.clientUsed}).`);
          break;
        }
      } catch {
      } finally {
        ytPrefetchInFlight.delete(targetVideoId);
      }
    })();
  };

  function playYtQueueItem(index: number, startAt?: number) {
    if (ytStatus.isActive && ytCurrentIndex >= 0) {
      recordCurrentYtProgress(true);
    }

    if (index < 0 || index >= ytQueue.length) {
      stopYt();
      return;
    }

    ytPlayToken += 1;
    const myPlayToken = ytPlayToken;
    ytCurrentIndex = index;
    const item = ytQueue[index];

    const normalizedStartAt = typeof startAt === 'number' && Number.isFinite(startAt) && startAt > 0
      ? Math.floor(startAt)
      : 0;
    if (startAt === 0 && item?.id) {
      removeYtProgress(item.id);
    }

    ytStatus.isActive = true;
    ytStatus.title = item.title;
    ytStatus.channel = item.channel;
    ytStatus.duration = item.duration;
    ytStatus.position = normalizedStartAt;
    ytStatus.isPlaying = true;
    ytStatus.lastError = "";
    ytLastTrackStartMs = Date.now();
    updateYtStatusFromLibrary();
    ensureYtMprisRegistered();

    stopNoise();
    execFile("mpc", ["pause"], () => {});
    execFile("playerctl", ["-p", "spotifyd", "pause"], { env: getAudioEnv() }, () => {});

    const trackClickTimeMs = Date.now();
    const ytTimingLog = (msg: string, level: 'info' | 'error' | 'success' = 'info') => {
      const elapsedSec = ((Date.now() - trackClickTimeMs) / 1000).toFixed(2);
      const formatted = `[YouTube] [+${elapsedSec}s] ${msg}`;
      if (level === 'error') {
        console.error(formatted);
      } else {
        console.log(formatted);
      }
      pushBtEvent(formatted, level);
    };

    const url = `https://www.youtube.com/watch?v=${item.id}`;
    const cookiePreview = getYtCookiesInspection();
    const favoriteMeta = item?.id ? loadYtLibrary().find((libItem: any) => libItem.id === item.id) : undefined;
    let knownAgeRestricted = Boolean(favoriteMeta?.isAgeRestricted);
    const favoritePreferredStrategy: string | undefined =
      typeof favoriteMeta?.preferredStrategy === 'string' && ALL_YT_STRATEGIES.some(s => s.id === favoriteMeta.preferredStrategy)
        ? favoriteMeta.preferredStrategy
        : undefined;

    ytTimingLog(
      `Start "${item.title}" | fav18+=${knownAgeRestricted}${favoritePreferredStrategy ? ` (pref=${favoritePreferredStrategy})` : ''} | cookies=${Boolean(cookiePreview)} (auth=${Boolean(cookiePreview?.hasAuthCookies)}) | deno=${ytDlpCapabilities.hasDeno} | jsRuntime=${ytDlpJsRuntimeArg || 'default'}`,
      'info'
    );
    let preservedAuthDiagLines: string[] = [];

    const reportYtExtractionFailure = (diagCandidates: string[], exitLabel?: string) => {
      const bestDiag = preservedAuthDiagLines.length > 0 ? preservedAuthDiagLines : diagCandidates;
      const diagTail = bestDiag.join(' | ');
      const cookieCheck = getYtCookiesInspection();
      let errDetail = diagTail
        ? `yt-dlp v${ytDlpCapabilities.version}${exitLabel ? ` / mpv code ${exitLabel}` : ''}: ${diagTail}`
        : `Playback failed (ytdl=${YT_DLP_BIN} v${ytDlpCapabilities.version})`;

      const looksAdult = knownAgeRestricted || isAgeRestrictedDiag(diagTail);
      const looksBot = isBotCheckDiag(diagTail);

      if (looksAdult) {
        if (!cookieCheck) {
          errDetail = `Video is age-restricted (18+). Upload YouTube cookies.txt in Settings → Player & Audio. (${diagTail})`;
          ytStatus.cookieAlertReason = 'missing';
        } else if (!cookieCheck.hasAuthCookies) {
          errDetail = `Video is age-restricted (18+), but uploaded cookies.txt lacks active YouTube login cookies. Upload fresh cookies in Settings → Player & Audio. (${diagTail})`;
          ytStatus.cookieAlertReason = 'missing_auth';
        } else {
          errDetail = `Video is age-restricted (18+) and YouTube rejected the uploaded cookies (likely expired or rotated). Export fresh cookies from an incognito window in Settings → Player & Audio. yt-dlp v${ytDlpCapabilities.version}: ${diagTail}`;
          ytStatus.cookieAlertReason = 'expired';
        }
        ytStatus.cookieAlertVideoTitle = item.title;
        ytStatus.cookieAlertAt = Date.now();
        ytStatus.cookieAlertId += 1;
      } else if (looksBot) {
        errDetail = `YouTube requires sign-in (bot check). Refresh cookies.txt in Settings → Player & Audio. (${diagTail})`;
        ytStatus.cookieAlertReason = !cookieCheck ? 'missing' : !cookieCheck.hasAuthCookies ? 'missing_auth' : 'expired';
        ytStatus.cookieAlertVideoTitle = item.title;
        ytStatus.cookieAlertAt = Date.now();
        ytStatus.cookieAlertId += 1;
      }

      ytStatus.isPlaying = false;
      ytStatus.isActive = false;
      ytStatus.lastError = errDetail;
      ytStatus.errorId += 1;
      releaseYtMprisRegistration();
      ytTimingLog(`All extraction strategies failed (${item.title})`, 'error');
    };

    const spawnMpvAttempt = (
      targetUrl: string,
      opts: {
        usedDirectFallback: boolean;
        useCookies?: boolean;
        triedNoCookieYtdl?: boolean;
        strategyId?: YtStrategyId;
        triedStrategyIds?: YtStrategyId[];
        userAgent?: string;
        httpHeaders?: Record<string, string>;
        clientUsed?: string;
      }
    ) => {
      if (ytPlayToken !== myPlayToken) return;

      // Stop existing mpv & IPC cleanly
      if (ytProcess) {
        try { ytProcess.kill('SIGKILL'); } catch {}
        ytProcess = null;
      }
      cleanupYtIpc();
      try {
        if (fs.existsSync(MPV_IPC_SOCKET)) {
          fs.unlinkSync(MPV_IPC_SOCKET);
        }
      } catch {}

      const mpvArgs = [
        "--no-video",
        "--ao=pulse",
        "--volume=100",
        "--msg-level=ytdl_hook=v,ao=v",
        `--input-ipc-server=${MPV_IPC_SOCKET}`,
      ];

      if (normalizedStartAt > 0) {
        mpvArgs.push(`--start=${normalizedStartAt}`);
      }

      const attemptModeLabel = opts.usedDirectFallback
        ? `direct stream (${opts.clientUsed || 'yt-dlp'})`
        : `ytdl_hook (${(opts.useCookies !== undefined ? opts.useCookies : hasValidYtCookies()) ? 'with cookies' : 'no cookies'})`;

      if (opts.usedDirectFallback) {
        // Disable ytdl_hook on already-extracted googlevideo URLs so mpv doesn't re-run yt-dlp or mask HTTP errors
        mpvArgs.push("--no-ytdl");
        if (opts.userAgent) {
          mpvArgs.push(`--user-agent=${opts.userAgent}`);
        }
        if (opts.httpHeaders) {
          for (const [k, v] of Object.entries(opts.httpHeaders)) {
            const lower = k.toLowerCase();
            if (
              v &&
              (lower === 'referer' ||
                lower === 'origin' ||
                lower === 'accept' ||
                lower === 'accept-language' ||
                lower === 'sec-fetch-mode' ||
                lower === 'cookie')
            ) {
              mpvArgs.push(`--http-header-fields-append=${k}: ${String(v).replace(/[\r\n]+/g, ' ')}`);
            }
          }
        }
        ytTimingLog(`Starting mpv [${attemptModeLabel}]${normalizedStartAt > 0 ? ` from ${normalizedStartAt}s` : ''}...`, 'info');
      } else {
        const useCookiesInHook = opts.useCookies !== undefined ? opts.useCookies : hasValidYtCookies();
        mpvArgs.push("--ytdl-format=bestaudio*/bestaudio/best/b");
        mpvArgs.push(`--script-opts=ytdl_hook-ytdl_path=${YT_DLP_BIN}`);
        const ytdlRawOptions: string[] = [];
        if (useCookiesInHook && hasValidYtCookies()) {
          ytdlRawOptions.push(`cookies=${YT_COOKIES_FILE}`);
        }
        if (ytDlpJsRuntimeArg) {
          ytdlRawOptions.push(`js-runtimes=${ytDlpJsRuntimeArg}`);
        }
        if (ytDlpCapabilities.supportsRemoteComponents) {
          ytdlRawOptions.push('remote-components=ejs:github');
        }
        if (ytdlRawOptions.length > 0) {
          mpvArgs.push(`--ytdl-raw-options=${ytdlRawOptions.join(',')}`);
        }
        ytTimingLog(`Starting mpv [${attemptModeLabel}]${normalizedStartAt > 0 ? ` from ${normalizedStartAt}s` : ''} (yt-dlp v${ytDlpCapabilities.version})...`, 'info');
      }

      mpvArgs.push(targetUrl);
      const currentProcess = spawn("mpv", mpvArgs, { env: getAudioEnv() });
      ytProcess = currentProcess;
      const attemptSpawnTime = Date.now();
      let hasReachedStartAt = normalizedStartAt <= 0;
      let loggedYtdlStarted = false;
      let loggedYtdlResolved = false;
      let loggedAoOpened = false;

      const mpvOutputLines: string[] = [];
      const pushMpvLine = (source: 'stdout' | 'stderr', chunk: any) => {
        const lines = chunk.toString()
          .split(/[\r\n]+/)
          .map((l: string) => l.trim())
          .filter((l: string) => l && !l.startsWith('A:') && !l.startsWith('AV:') && !l.startsWith('(Paused)'));
        for (const line of lines) {
          mpvOutputLines.push(line);
          if (mpvOutputLines.length > 25) mpvOutputLines.shift();
          const mpvSec = ((Date.now() - attemptSpawnTime) / 1000).toFixed(2);
          if (source === 'stderr') {
            console.error(`[YouTube/mpv stderr +${mpvSec}s] ${line}`);
          } else {
            console.log(`[YouTube/mpv stdout +${mpvSec}s] ${line}`);
          }

          if (!loggedYtdlStarted && /\[ytdl_hook\] Running|ytdl_hook.*script/i.test(line)) {
            loggedYtdlStarted = true;
            ytTimingLog(`mpv [${attemptModeLabel}] invoked ytdl_hook (+${mpvSec}s)`, 'info');
          } else if (!loggedYtdlResolved && /\[ytdl_hook\] (Playing|playlist|Got URL|stream)/i.test(line)) {
            loggedYtdlResolved = true;
            ytTimingLog(`mpv [${attemptModeLabel}] ytdl_hook returned stream (+${mpvSec}s)`, 'info');
          } else if (!loggedAoOpened && /^(AO:\s*\[|\[ao\/pulse\].*(using|device|format|opened|Audio))/i.test(line)) {
            loggedAoOpened = true;
            ytTimingLog(`mpv [${attemptModeLabel}] initialized audio output: ${line.slice(0, 100)} (+${mpvSec}s)`, 'info');
          }
        }
      };

      let hasPlayedAudio = false;

      currentProcess.stdout?.on('data', (chunk) => pushMpvLine('stdout', chunk));
      currentProcess.stderr?.on('data', (chunk) => pushMpvLine('stderr', chunk));

      currentProcess.on('error', (err: any) => {
        if (ytProcess !== currentProcess || ytPlayToken !== myPlayToken) return;
        ytTimingLog(`Failed to spawn mpv: ${err.message}`, 'error');
        ytProcess = null;
        cleanupYtIpc();
        ytStatus.isPlaying = false;
        ytStatus.isActive = false;
        ytStatus.lastError = `Failed to start mpv: ${err.message}`;
        ytStatus.errorId += 1;
        releaseYtMprisRegistration();
      });

      currentProcess.on('exit', async (code, signal) => {
        if (ytProcess !== currentProcess || ytPlayToken !== myPlayToken) return;
        const attemptDurSec = ((Date.now() - attemptSpawnTime) / 1000).toFixed(2);
        console.log(`[YouTube] mpv exited with code ${code} (signal: ${signal}, runtime: ${attemptDurSec}s)`);
        ytProcess = null;
        cleanupYtIpc();

        if (code !== 0) {
          if (signal !== 'SIGKILL' && !hasPlayedAudio) {
            const mpvRawTail = mpvOutputLines.join(' | ');
            const shortMpvErr = mpvOutputLines.find((l) => /ERROR:|HTTP error|403|Failed/i.test(l)) || mpvOutputLines.slice(-1)[0] || `code ${code}`;
            ytTimingLog(
              `mpv [${attemptModeLabel}] exited without audio after ${attemptDurSec}s (code ${code ?? signal ?? '?'}: ${shortMpvErr.slice(0, 140)})`,
              'error'
            );
            const looksAgeRestricted = /Sign in to confirm your age|age-restricted|LOGIN_REQUIRED/i.test(mpvRawTail);

            // 1) If ytdl_hook failed with cookies on a public video (or 403), retry ytdl_hook without cookies first
            if (!opts.usedDirectFallback && !opts.triedNoCookieYtdl && hasValidYtCookies() && !looksAgeRestricted) {
              ytTimingLog(`Retrying ytdl_hook without cookies...`, 'info');
              spawnMpvAttempt(url, {
                usedDirectFallback: false,
                useCookies: false,
                triedNoCookieYtdl: true
              });
              return;
            }

            // 2) Evict any cached stream URL and record mpv playback failure (e.g. HTTP 403 Forbidden) with cooldown
            if (item?.id) {
              ytRecentStreamCache.delete(item.id);
            }
            if (opts.strategyId) {
              recordYtStrategyFailure(opts.strategyId, 20 * 60 * 1000);
            }
            if (!opts.usedDirectFallback) {
              ytTimingLog(`ytdl_hook failed; falling back to adaptive direct yt-dlp extraction...`, 'info');
            } else {
              ytTimingLog(`Direct stream (${opts.clientUsed}) failed in mpv (marked cooldown); trying next strategy...`, 'info');
            }

            const fallback = await resolveYtStreamDirect(url, {
              forceCookiesOnly: knownAgeRestricted,
              preferredStrategyId: favoritePreferredStrategy,
              excludeStrategyIds: opts.triedStrategyIds || (opts.strategyId ? [opts.strategyId] : []),
              shouldAbort: () => ytPlayToken !== myPlayToken,
              onStepLog: (stepMsg, stepLevel) => {
                if (ytPlayToken === myPlayToken) {
                  ytTimingLog(stepMsg, stepLevel || 'info');
                }
              }
            });
            if (ytPlayToken !== myPlayToken) return;
            if (fallback.detectedAgeRestricted) {
              knownAgeRestricted = true;
            }
            if (fallback.authDiagLines.length > 0) {
              preservedAuthDiagLines = fallback.authDiagLines;
            }

            if (fallback.ok && fallback.streamUrl) {
              spawnMpvAttempt(fallback.streamUrl, {
                usedDirectFallback: true,
                useCookies: fallback.usedCookies,
                strategyId: fallback.strategyId,
                triedStrategyIds: fallback.triedStrategyIds,
                userAgent: fallback.userAgent,
                httpHeaders: fallback.httpHeaders,
                clientUsed: fallback.clientUsed
              });
              return;
            }

            reportYtExtractionFailure(
              fallback.diagLines.length > 0 ? fallback.diagLines : mpvOutputLines.slice(-6),
              String(code ?? signal ?? '?')
            );
            return;
          }

          ytStatus.isPlaying = false;
          const tail = mpvOutputLines.slice(-6).join(' | ');
          ytStatus.isActive = false;
          ytStatus.lastError = tail
            ? `mpv code ${code ?? signal ?? '?'}: ${tail}`
            : `mpv exited with code ${code ?? signal ?? 'unknown'}`;
          ytStatus.errorId += 1;
          releaseYtMprisRegistration();
          console.error(`[YouTube] Playback failed (${item.title}): ${ytStatus.lastError}`);
          return;
        }

        ytStatus.isPlaying = false;

        if (!hasPlayedAudio && ytStatus.position <= 0) {
          console.warn(`[YouTube] mpv finished without audio for "${item.title}"`);
        } else {
          // Track finished cleanly -> remove from watch-resume history
          removeYtProgress(item.id);
        }
        ytStatus.isActive = false;

        const configData = readAppConfigSync();
        const disappearingQueue = configData.musicDisappearingQueue || false;

        if (disappearingQueue && ytStatus.repeatState !== 2) {
          ytQueue.splice(ytCurrentIndex, 1);
          if (ytStatus.isShuffle && ytQueue.length > 0) {
            playYtQueueItem(Math.floor(Math.random() * ytQueue.length));
          } else if (ytCurrentIndex < ytQueue.length) {
            playYtQueueItem(ytCurrentIndex);
          } else if (ytStatus.repeatState === 1 && ytQueue.length > 0) {
            playYtQueueItem(0);
          } else {
            ytStatus.isActive = false;
            ytCurrentIndex = -1;
            releaseYtMprisRegistration();
          }
        } else {
          // Auto-play next
          if (ytStatus.repeatState === 2) {
            playYtQueueItem(ytCurrentIndex);
          } else if (ytStatus.isShuffle && ytQueue.length > 0) {
            playYtQueueItem(Math.floor(Math.random() * ytQueue.length));
          } else if (ytCurrentIndex + 1 < ytQueue.length) {
            playYtQueueItem(ytCurrentIndex + 1);
          } else if (ytStatus.repeatState === 1 && ytQueue.length > 0) {
            playYtQueueItem(0);
          } else {
            ytStatus.isActive = false;
            releaseYtMprisRegistration();
          }
        }
      });

      // Connect to IPC with retry loop until mpv creates the socket
      const connectIpc = (attempt = 0) => {
        if (ytProcess !== currentProcess || ytPlayToken !== myPlayToken) return;
        if (!fs.existsSync(MPV_IPC_SOCKET)) {
          if (attempt < 30) {
            ytIpcRetryTimer = setTimeout(() => connectIpc(attempt + 1), 250);
          } else {
            ytTimingLog(`mpv IPC socket did not appear within 7.5s`, 'error');
          }
          return;
        }

        try {
          const socket = net.createConnection(MPV_IPC_SOCKET);
          ytIpcSocket = socket;

        socket.on('connect', () => {
          if (ytProcess !== currentProcess) {
            socket.destroy();
            return;
          }
          const mpvSec = ((Date.now() - attemptSpawnTime) / 1000).toFixed(2);
          ytTimingLog(`mpv IPC socket connected (attempt ${attempt + 1}, +${mpvSec}s)`, 'info');
          socket.write(JSON.stringify({ "command": ["observe_property", 1, "time-pos"] }) + '\n');
          socket.write(JSON.stringify({ "command": ["observe_property", 2, "pause"] }) + '\n');
          if (!ytStatus.isPlaying) {
            socket.write(JSON.stringify({ "command": ["set_property", "pause", true] }) + '\n');
          }
        });
        
        let buffer = '';
        socket.on('data', (data) => {
          buffer += data.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const msg = JSON.parse(line);
              if (msg.event === 'property-change') {
                if (msg.name === 'time-pos') {
                  const pos = typeof msg.data === 'number' ? msg.data : 0;
                  if (!hasReachedStartAt) {
                    if (pos >= Math.max(1, normalizedStartAt - 5) || Date.now() - attemptSpawnTime > 4000) {
                      hasReachedStartAt = true;
                    }
                  }
                  if (hasReachedStartAt) {
                    ytStatus.position = pos;
                    if (pos > 0) {
                      if (!hasPlayedAudio) {
                        hasPlayedAudio = true;
                        const mpvSec = ((Date.now() - attemptSpawnTime) / 1000).toFixed(2);
                        ytTimingLog(`FIRST AUDIO active (${attemptModeLabel}, +${mpvSec}s)`, 'success');
                        if (opts.strategyId) {
                          recordYtStrategySuccess(opts.strategyId, Date.now() - trackClickTimeMs);
                          const effectiveAgeRestricted = knownAgeRestricted || Boolean(opts.useCookies);
                          if (item?.id) {
                            ytLastTrackOutcome.set(item.id, {
                              isAgeRestricted: effectiveAgeRestricted,
                              preferredStrategy: opts.strategyId,
                            });
                            updateYtFavoriteMetadata(item.id, {
                              isAgeRestricted: effectiveAgeRestricted,
                              preferredStrategy: opts.strategyId,
                            });
                            if (opts.usedDirectFallback && /^https?:\/\//i.test(targetUrl)) {
                              ytRecentStreamCache.delete(item.id);
                              ytRecentStreamCache.set(item.id, {
                                videoId: item.id,
                                streamUrl: targetUrl,
                                userAgent: opts.userAgent,
                                httpHeaders: opts.httpHeaders,
                                strategyId: opts.strategyId,
                                clientUsed: opts.clientUsed,
                                usedCookies: opts.useCookies,
                                detectedAgeRestricted: effectiveAgeRestricted,
                                triedStrategyIds: opts.triedStrategyIds || [opts.strategyId],
                                fetchedAt: Date.now(),
                              });
                              while (ytRecentStreamCache.size > 20) {
                                const oldestKey = ytRecentStreamCache.keys().next().value;
                                if (!oldestKey) break;
                                ytRecentStreamCache.delete(oldestKey);
                              }
                            }
                          }
                        }
                      }
                      recordCurrentYtProgress(false);
                      const effectiveDur = ytStatus.duration || item.duration || 0;
                      if (effectiveDur > 35 && pos >= 5 && effectiveDur - pos <= 28) {
                        maybePrefetchNextYtItem();
                      }
                    }
                  }
                } else if (msg.name === 'pause' && typeof msg.data === 'boolean') {
                  ytStatus.isPlaying = !msg.data;
                  if (msg.data) {
                    recordCurrentYtProgress(true);
                  }
                  syncYtMprisProperties();
                }
              }
            } catch {}
          }
        });
        
        socket.on('error', (err) => {
          if (ytIpcSocket === socket) ytIpcSocket = null;
          if (ytProcess === currentProcess && attempt < 30) {
            ytIpcRetryTimer = setTimeout(() => connectIpc(attempt + 1), 250);
          } else {
            console.error(`[YouTube] mpv IPC socket error:`, err.message);
          }
        });

        socket.on('close', () => {
          if (ytIpcSocket === socket) ytIpcSocket = null;
        });
      } catch {
        if (ytProcess === currentProcess && attempt < 30) {
          ytIpcRetryTimer = setTimeout(() => connectIpc(attempt + 1), 250);
        }
      }
    };

      ytIpcRetryTimer = setTimeout(() => connectIpc(0), 250);
    };

    // Stop any previous mpv process right away before resolving the next stream
    if (ytProcess) {
      try { ytProcess.kill('SIGKILL'); } catch {}
      ytProcess = null;
    }
    cleanupYtIpc();

    // Check pre-fetched next-item stream (or recently verified stream URL) first for instant start
    const prefetched = item?.id ? ytPrefetchCache.get(item.id) : undefined;
    const recentCached = item?.id ? ytRecentStreamCache.get(item.id) : undefined;
    const cachedHit =
      prefetched && Date.now() - prefetched.fetchedAt < YT_PREFETCH_TTL_MS
        ? { entry: prefetched, source: 'pre-fetched' as const }
        : recentCached && Date.now() - recentCached.fetchedAt < YT_RECENT_STREAM_TTL_MS
        ? { entry: recentCached, source: 'cached' as const }
        : null;
    if (cachedHit) {
      if (cachedHit.source === 'pre-fetched' && item?.id) {
        ytPrefetchCache.delete(item.id);
      }
      if (cachedHit.entry.detectedAgeRestricted) {
        knownAgeRestricted = true;
      }
      ytTimingLog(`Using ${cachedHit.source} stream (${cachedHit.entry.clientUsed || 'yt-dlp'}) — instant start!`, 'success');
      spawnMpvAttempt(cachedHit.entry.streamUrl, {
        usedDirectFallback: true,
        useCookies: cachedHit.entry.usedCookies,
        strategyId: cachedHit.entry.strategyId,
        triedStrategyIds: cachedHit.entry.triedStrategyIds,
        userAgent: cachedHit.entry.userAgent,
        httpHeaders: cachedHit.entry.httpHeaders,
        clientUsed: cachedHit.entry.clientUsed,
      });
      return;
    }

    // Start with adaptive no-cookies-first extraction (or cookie strategies directly for known 18+ favorites)
    (async () => {
      const initial = await resolveYtStreamDirect(url, {
        forceCookiesOnly: knownAgeRestricted,
        preferredStrategyId: favoritePreferredStrategy,
        shouldAbort: () => ytPlayToken !== myPlayToken,
        onStepLog: (stepMsg, stepLevel) => {
          if (ytPlayToken === myPlayToken) {
            ytTimingLog(stepMsg, stepLevel || 'info');
          }
        }
      });
      if (ytPlayToken !== myPlayToken) return;
      if (initial.detectedAgeRestricted) {
        knownAgeRestricted = true;
      }
      if (initial.authDiagLines.length > 0) {
        preservedAuthDiagLines = initial.authDiagLines;
      }

      if (initial.ok && initial.streamUrl) {
        spawnMpvAttempt(initial.streamUrl, {
          usedDirectFallback: true,
          useCookies: initial.usedCookies,
          strategyId: initial.strategyId,
          triedStrategyIds: initial.triedStrategyIds,
          userAgent: initial.userAgent,
          httpHeaders: initial.httpHeaders,
          clientUsed: initial.clientUsed
        });
        return;
      }

      reportYtExtractionFailure(initial.diagLines);
    })();
  }

  function stopYt() {
    if (ytStatus.isActive && ytCurrentIndex >= 0) {
      recordCurrentYtProgress(true);
    }
    ytPlayToken += 1;
    if (ytProcess) {
      try { ytProcess.kill('SIGKILL'); } catch {}
      ytProcess = null;
    }
    cleanupYtIpc();
    ytStatus.isActive = false;
    ytStatus.isPlaying = false;
    releaseYtMprisRegistration();
  }

  function sendMpvCommand(command: any[]) {
    if (ytIpcSocket && !ytIpcSocket.destroyed) {
      ytIpcSocket.write(JSON.stringify({ command }) + '\n');
    } else {
      console.log(`[YouTube] Cannot send mpv command (IPC socket disconnected):`, command);
    }
  }

  app.get("/api/youtube/search", async (req, res) => {
    const query = String(req.query.q || "").trim();
    if (!query) return res.json({ results: [] });

    console.log(`[YouTube] Searching: "${query}"`);

    try {
      const args = [
        `ytsearch15:${query}`,
        "--dump-json",
        "--flat-playlist",
        "--extractor-args",
        "youtube:player_client=android",
      ];
      const commandLabel = `${YT_DLP_BIN} ${args.join(" ")}`;

      execFile(YT_DLP_BIN, args, { env: getAudioEnv(), maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
        if (error) {
          console.error(`[YouTube] Search error:`, error);
          return res.status(500).json({ 
            error: "YouTube search failed", 
            details: error.message,
            command: commandLabel,
            rawOutput: stdout,
            rawError: stderr
          });
        }
        
        const lines = stdout.split('\n').filter(line => line.trim() !== '');
        const videos = lines.map(line => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        }).filter(v => v !== null);

        const lib = loadYtLibrary();
        const results = videos
          .filter(v => v.id && v.title)
          .map(v => ({
            id: v.id,
            title: v.title,
            channel: v.uploader || v.channel || 'Unknown',
            duration: v.duration || 0,
            isSaved: lib.some((item: any) => item.id === v.id)
          }));
        
        console.log(`[YouTube] Found ${results.length} results for "${query}"`);
        res.json({ 
          results,
          command: commandLabel,
          rawOutput: stdout,
          rawError: stderr
        });
      });
    } catch (err: any) {
      console.error(`[YouTube] Search error:`, err);
      res.status(500).json({ error: "YouTube search failed", details: err.message });
    }
  });

  app.get("/api/youtube/status", (_req, res) => {
    res.json({
      status: ytStatus,
      queue: ytQueue,
      currentIndex: ytCurrentIndex
    });
  });

  app.get("/api/youtube/cookies/status", (_req, res) => {
    try {
      if (!hasValidYtCookies()) {
        return res.json({ configured: false });
      }
      const stats = fs.statSync(YT_COOKIES_FILE);
      const inspection = getYtCookiesInspection();
      res.json({
        configured: true,
        size: stats.size,
        updatedAt: stats.mtime.toISOString(),
        lineCount: inspection?.lineCount ?? 0,
        hasAuthCookies: inspection?.hasAuthCookies ?? false,
        activeAuthNames: inspection?.activeAuthNames ?? [],
        expiredAuthNames: inspection?.expiredAuthNames ?? [],
        hasYoutubeDomain: inspection?.hasYoutubeDomain ?? false
      });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to read cookies status", details: err.message });
    }
  });

  app.post("/api/youtube/cookies", (req, res) => {
    try {
      const { content } = req.body || {};
      if (!content || typeof content !== 'string' || !content.trim()) {
        return res.status(400).json({ error: "Cookies content is empty." });
      }

      const normalized = content.replace(/\r\n/g, '\n').trim() + '\n';
      const inspection = inspectYtCookiesContent(normalized);
      if (!inspection.hasValidNetscapeLine) {
        return res.status(400).json({
          error: "Invalid cookies.txt format. Must be Netscape HTTP Cookie File format (e.g. via Get cookies.txt LOCALLY)."
        });
      }

      if (!fs.existsSync(USER_DATA_DIR)) {
        fs.mkdirSync(USER_DATA_DIR, { recursive: true, mode: 0o700 });
      }
      fs.writeFileSync(YT_COOKIES_FILE, normalized, { encoding: 'utf-8', mode: 0o600 });
      resetYtCookieStrategyCooldowns();
      const stats = fs.statSync(YT_COOKIES_FILE);
      console.log(`[YouTube] Saved cookies.txt (${inspection.lineCount} entries, auth=${inspection.hasAuthCookies}, active=${inspection.activeAuthNames.join(',') || 'none'})`);
      res.json({
        success: true,
        configured: true,
        size: stats.size,
        updatedAt: stats.mtime.toISOString(),
        lineCount: inspection.lineCount,
        hasAuthCookies: inspection.hasAuthCookies,
        activeAuthNames: inspection.activeAuthNames,
        expiredAuthNames: inspection.expiredAuthNames,
        hasYoutubeDomain: inspection.hasYoutubeDomain
      });
    } catch (err: any) {
      console.error("[YouTube] Failed to save cookies.txt:", err);
      res.status(500).json({ error: "Failed to save cookies.txt", details: err.message });
    }
  });

  app.delete("/api/youtube/cookies", (_req, res) => {
    try {
      if (fs.existsSync(YT_COOKIES_FILE)) {
        fs.unlinkSync(YT_COOKIES_FILE);
        console.log("[YouTube] Deleted cookies.txt");
      }
      res.json({ success: true, configured: false });
    } catch (err: any) {
      res.status(500).json({ error: "Failed to delete cookies.txt", details: err.message });
    }
  });

  app.post("/api/youtube/cookies/test", async (req, res) => {
    try {
      if (!hasValidYtCookies()) {
        return res.status(400).json({ error: "cookies.txt is not uploaded." });
      }
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const targetUrl = rawUrl || 'https://www.youtube.com/feed/history';
      const isVideoTest = Boolean(rawUrl);
      const inspection = getYtCookiesInspection();
      const jsRuntimeLabel = ytDlpJsRuntimeArg || (ytDlpCapabilities.hasDeno ? 'deno' : `none (node v${process.versions.node})`);

      if (isVideoTest) {
        const result = await resolveYtStreamDirect(targetUrl, { includeCookiesOnly: true });
        return res.json({
          ok: result.ok,
          targetUrl,
          isVideoTest: true,
          ytDlpVersion: ytDlpCapabilities.version,
          ytDlpBin: YT_DLP_BIN,
          nodeVersion: process.versions.node,
          jsRuntime: jsRuntimeLabel,
          remoteComponents: ytDlpCapabilities.supportsRemoteComponents,
          hasAuthCookies: inspection?.hasAuthCookies ?? false,
          clientUsed: result.clientUsed || null,
          title: result.title || null,
          diagTail: result.diagLines.join('\n'),
          errorMsg: result.ok ? null : 'Stream extraction failed'
        });
      }

      const args = [
        ...buildYtDlpBaseCliArgs(true),
        '--flat-playlist',
        '--playlist-items', '1',
        '--simulate',
        '--print', '%(id)s|||%(title)s',
        '-v',
        targetUrl
      ];

      const execRes = await runYtDlpExec(args, 25000);
      const diagLines = extractYtDlpDiagLines(execRes.stderr);

      const stdoutTrim = execRes.stdout.trim();
      const firstLine = stdoutTrim.split('\n')[0] || '';
      const parsedTitle = firstLine.includes('|||') ? firstLine.split('|||')[1] : firstLine;

      res.json({
        ok: execRes.ok,
        targetUrl,
        isVideoTest: false,
        ytDlpVersion: ytDlpCapabilities.version,
        ytDlpBin: YT_DLP_BIN,
        nodeVersion: process.versions.node,
        jsRuntime: jsRuntimeLabel,
        remoteComponents: ytDlpCapabilities.supportsRemoteComponents,
        hasAuthCookies: inspection?.hasAuthCookies ?? false,
        title: parsedTitle || null,
        diagTail: diagLines.join('\n'),
        errorMsg: execRes.errorMsg || null
      });
    } catch (err: any) {
      res.status(500).json({ error: "Cookies test failed", details: err.message });
    }
  });

  app.get("/api/youtube/library", (_req, res) => {
    const library = loadYtLibrary();
    const store = loadYtPlaylistsStore();
    res.json({
      library,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.post("/api/youtube/library", (req, res) => {
    const { playlistId, ...item } = req.body || {};
    const lib = ensureYtLibraryItem(item);
    const store = loadYtPlaylistsStore();
    let targetPlaylist =
      store.playlists.find((p) => p.id === playlistId) ||
      store.playlists.find((p) => p.id === store.lastUsedPlaylistId) ||
      store.playlists[0];
    if (targetPlaylist && item?.id) {
      if (!targetPlaylist.videoIds.includes(item.id)) {
        targetPlaylist.videoIds.push(item.id);
      }
      store.lastUsedPlaylistId = targetPlaylist.id;
      saveYtPlaylistsStore(store);
    }
    updateYtStatusFromLibrary();
    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
      savedPlaylistId: targetPlaylist?.id,
    });
  });

  app.delete("/api/youtube/library/:id", (req, res) => {
    const id = req.params.id;
    let lib = loadYtLibrary();
    lib = lib.filter((i: any) => i.id !== id);
    saveYtLibrary(lib);
    const store = loadYtPlaylistsStore();
    for (const p of store.playlists) {
      p.videoIds = p.videoIds.filter((vid) => vid !== id);
    }
    saveYtPlaylistsStore(store);
    updateYtStatusFromLibrary();
    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  // Strict YouTube ID/URL parsers to prevent SSRF and option injection when calling yt-dlp
  const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const YT_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{10,64}$/;
  const ALLOWED_YT_HOSTS = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com',
    'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com',
  ]);

  function extractYtVideoIdFromUrl(raw: string): string | null {
    const trimmed = raw.trim().replace(/[),.;:!?'"<>\]}]+$/g, '').replace(/^[('"<{[]+/g, '');
    if (!trimmed) return null;
    if (YT_VIDEO_ID_RE.test(trimmed)) return trimmed;
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_YT_HOSTS.has(host)) return null;
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      const seg = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return YT_VIDEO_ID_RE.test(seg) ? seg : null;
    }
    const vParam = parsed.searchParams.get('v') || '';
    if (YT_VIDEO_ID_RE.test(vParam)) return vParam;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed' || parts[0] === 'v')) {
      return YT_VIDEO_ID_RE.test(parts[1]) ? parts[1] : null;
    }
    return null;
  }

  function extractYtVideoIdsFromText(rawText: string, maxCount = 100): string[] {
    const seen = new Set<string>();
    const ids: string[] = [];
    const tokens = rawText.split(/[\s,;|"'<>()[\]{}]+/).filter(Boolean);
    for (const token of tokens) {
      const id = extractYtVideoIdFromUrl(token);
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
        if (ids.length >= maxCount) break;
      }
    }
    return ids;
  }

  function extractYtPlaylistIdFromUrl(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (YT_PLAYLIST_ID_RE.test(trimmed) && !trimmed.includes('/') && !trimmed.includes('.')) {
      return trimmed;
    }
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!ALLOWED_YT_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const listParam = parsed.searchParams.get('list') || '';
    return YT_PLAYLIST_ID_RE.test(listParam) ? listParam : null;
  }

  async function fetchYtOEmbedMetadata(videoId: string): Promise<{ id: string; title: string; channel: string; duration: number } | null> {
    if (!YT_VIDEO_ID_RE.test(videoId)) return null;
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(oembedUrl, {
        signal: controller.signal,
        headers: { 'Accept': 'application/json' },
      });
      if (!res.ok) {
        return null;
      }
      const data: any = await res.json();
      const title = typeof data?.title === 'string' ? data.title.trim() : '';
      if (!title) return null;
      return {
        id: videoId,
        title,
        channel: typeof data?.author_name === 'string' && data.author_name.trim() ? data.author_name.trim() : 'Unknown',
        duration: 0,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchYtVideoMetadataById(
    videoId: string
  ): Promise<{ meta: { id: string; title: string; channel: string; duration: number } | null; error?: string }> {
    if (!YT_VIDEO_ID_RE.test(videoId)) {
      return { meta: null, error: 'Invalid video ID' };
    }

    // 1. Fast path: public YouTube oEmbed API (no JS challenge, no PO token, ~150ms per video)
    const oembedMeta = await fetchYtOEmbedMetadata(videoId);
    if (oembedMeta) {
      return { meta: oembedMeta };
    }

    // 2. Fallback: yt-dlp with --ignore-no-formats-error so metadata succeeds even when streams fail
    const safeUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const args: string[] = [
      '--dump-json',
      '--no-playlist',
      '--skip-download',
      '--ignore-no-formats-error',
      '--no-warnings',
    ];
    if (ytDlpCapabilities.supportsJsRuntimes && ytDlpJsRuntimeArg) {
      args.push('--js-runtimes', ytDlpJsRuntimeArg);
    }
    args.push('--', safeUrl);

    return new Promise((resolve) => {
      execFile(YT_DLP_BIN, args, { env: getAudioEnv(), timeout: 20000, maxBuffer: 1024 * 1024 * 4 }, (error, stdout, stderr) => {
        if (stdout) {
          try {
            const line = stdout.split('\n').find((l) => l.trim().startsWith('{'));
            if (line) {
              const v = JSON.parse(line);
              if (v?.id && v?.title) {
                return resolve({
                  meta: {
                    id: YT_VIDEO_ID_RE.test(String(v.id)) ? String(v.id) : videoId,
                    title: String(v.title).trim(),
                    channel: String(v.uploader || v.channel || 'Unknown').trim(),
                    duration: Number.isFinite(Number(v.duration)) ? Math.max(0, Math.round(Number(v.duration))) : 0,
                  },
                });
              }
            }
          } catch {}
        }
        const detail = String(stderr || error?.message || 'Unknown error').trim().split('\n')[0].slice(0, 200);
        console.warn(`[YouTube] Import metadata failed for ${videoId}: ${detail}`);
        resolve({ meta: null, error: detail });
      });
    });
  }

  app.post("/api/youtube/playlists", (req, res) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const name = rawName.slice(0, 60);
    if (!name) {
      return res.status(400).json({ error: "Playlist name is required" });
    }
    const color = sanitizeYtPlaylistColor(req.body?.color);
    const emoji = sanitizeYtPlaylistEmoji(req.body?.emoji);
    const store = loadYtPlaylistsStore();
    const newPlaylist: YtFavoritePlaylist = {
      id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      videoIds: [],
      createdAt: Date.now(),
      ...(color ? { color } : {}),
      ...(emoji ? { emoji } : {}),
    };
    store.playlists.push(newPlaylist);
    if (req.body?.setLastUsed !== false) {
      store.lastUsedPlaylistId = newPlaylist.id;
    }
    saveYtPlaylistsStore(store);
    res.json({
      success: true,
      playlist: newPlaylist,
      library: loadYtLibrary(),
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.put("/api/youtube/playlists/reorder", (req, res) => {
    const rawIds = Array.isArray(req.body?.playlistIds) ? req.body.playlistIds : null;
    if (!rawIds) {
      return res.status(400).json({ error: "playlistIds array is required" });
    }
    const store = loadYtPlaylistsStore();
    const map = new Map(store.playlists.map((p) => [p.id, p]));
    const reordered: YtFavoritePlaylist[] = [];
    const seen = new Set<string>();
    for (const id of rawIds) {
      if (typeof id === 'string' && map.has(id) && !seen.has(id)) {
        seen.add(id);
        reordered.push(map.get(id)!);
      }
    }
    for (const p of store.playlists) {
      if (!seen.has(p.id)) {
        reordered.push(p);
      }
    }
    store.playlists = reordered;
    saveYtPlaylistsStore(store);
    res.json({
      success: true,
      library: loadYtLibrary(),
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.post("/api/youtube/playlists/import-url", (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const listId = extractYtPlaylistIdFromUrl(rawUrl);
    if (!listId) {
      return res.status(400).json({ error: "Invalid YouTube playlist URL" });
    }
    const safePlaylistUrl = `https://www.youtube.com/playlist?list=${listId}`;
    const args = [
      '--flat-playlist',
      '--dump-single-json',
      '--no-warnings',
      '--playlist-end',
      '200',
      '--',
      safePlaylistUrl,
    ];
    execFile(YT_DLP_BIN, args, { env: getAudioEnv(), timeout: 45000, maxBuffer: 1024 * 1024 * 16 }, (error, stdout, stderr) => {
      if (error || !stdout) {
        console.error('[YouTube] Playlist URL import failed:', error?.message || stderr);
        return res.status(502).json({
          error: "Failed to load YouTube playlist",
          details: (stderr || error?.message || '').toString().slice(0, 400),
        });
      }
      try {
        const parsed = JSON.parse(stdout);
        const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
        const fetchedTitle = typeof parsed?.title === 'string' && parsed.title.trim() ? parsed.title.trim().slice(0, 60) : 'Imported Playlist';
        const validItems: Array<{ id: string; title: string; channel: string; duration: number }> = [];
        const seenIds = new Set<string>();
        for (const entry of entries) {
          const eid = typeof entry?.id === 'string' ? entry.id.trim() : '';
          if (!YT_VIDEO_ID_RE.test(eid) || seenIds.has(eid)) continue;
          const etitle = typeof entry?.title === 'string' ? entry.title.trim() : '';
          if (!etitle || etitle === '[Deleted video]' || etitle === '[Private video]') continue;
          seenIds.add(eid);
          validItems.push({
            id: eid,
            title: etitle,
            channel: String(entry?.uploader || entry?.channel || parsed?.uploader || 'Unknown').trim(),
            duration: Number.isFinite(Number(entry?.duration)) ? Math.max(0, Math.round(Number(entry.duration))) : 0,
          });
        }
        if (validItems.length === 0) {
          return res.status(404).json({ error: "No playable videos found in playlist" });
        }

        const store = loadYtPlaylistsStore();
        let target: YtFavoritePlaylist | undefined;
        if (req.body?.createNew) {
          const customName = typeof req.body?.newName === 'string' ? req.body.newName.trim().slice(0, 60) : '';
          target = {
            id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            name: customName || fetchedTitle,
            videoIds: [],
            createdAt: Date.now(),
          };
          store.playlists.push(target);
        } else {
          target =
            store.playlists.find((p) => p.id === req.body?.playlistId) ||
            store.playlists.find((p) => p.id === store.lastUsedPlaylistId) ||
            store.playlists[0];
        }

        let addedCount = 0;
        let skippedCount = 0;
        for (const item of validItems) {
          ensureYtLibraryItem(item);
          if (!target.videoIds.includes(item.id)) {
            target.videoIds.push(item.id);
            addedCount++;
          } else {
            skippedCount++;
          }
        }
        store.lastUsedPlaylistId = target.id;
        saveYtPlaylistsStore(store);
        updateYtStatusFromLibrary();

        res.json({
          success: true,
          addedCount,
          skippedCount,
          failedCount: 0,
          totalFound: validItems.length,
          playlistTitle: fetchedTitle,
          targetPlaylistId: target.id,
          targetPlaylistName: target.name,
          library: loadYtLibrary(),
          playlists: store.playlists,
          lastUsedPlaylistId: store.lastUsedPlaylistId,
        });
      } catch (parseErr: any) {
        console.error('[YouTube] Failed to parse playlist JSON:', parseErr?.message);
        res.status(502).json({ error: "Failed to parse YouTube playlist response" });
      }
    });
  });

  app.post("/api/youtube/playlists/import-links", async (req, res) => {
    try {
      let videoIds: string[] = [];
      if (typeof req.body?.text === 'string') {
        videoIds = extractYtVideoIdsFromText(req.body.text, 100);
      } else if (Array.isArray(req.body?.videoIds)) {
        const seen = new Set<string>();
        for (const rawId of req.body.videoIds) {
          if (typeof rawId !== 'string') continue;
          const id = extractYtVideoIdFromUrl(rawId);
          if (id && !seen.has(id)) {
            seen.add(id);
            videoIds.push(id);
            if (videoIds.length >= 100) break;
          }
        }
      }

      if (videoIds.length === 0) {
        return res.status(400).json({ error: "No valid YouTube video links found" });
      }

      const libMap = new Map(loadYtLibrary().map((i: any) => [i.id, i]));
      const resolvedItems: Array<{ id: string; title: string; channel: string; duration: number }> = [];
      const toFetch: string[] = [];
      for (const id of videoIds) {
        const existing = libMap.get(id);
        if (existing) {
          resolvedItems.push(existing);
        } else {
          toFetch.push(id);
        }
      }

      const failedIds: string[] = [];
      let sampleError = '';
      const concurrency = 6;
      const fetchedById = new Map<string, { id: string; title: string; channel: string; duration: number }>();
      console.log(`[YouTube] Importing ${videoIds.length} link(s) (${toFetch.length} to resolve, ${resolvedItems.length} already in library)`);
      for (let i = 0; i < toFetch.length; i += concurrency) {
        const batch = toFetch.slice(i, i + concurrency);
        const results = await Promise.all(batch.map((id) => fetchYtVideoMetadataById(id)));
        results.forEach((result, idx) => {
          const vid = batch[idx];
          if (result.meta) {
            fetchedById.set(vid, result.meta);
          } else {
            failedIds.push(vid);
            if (!sampleError && result.error) sampleError = result.error;
          }
        });
      }

      // Preserve original user link order
      const orderedItems: Array<{ id: string; title: string; channel: string; duration: number }> = [];
      for (const id of videoIds) {
        const item = libMap.get(id) || fetchedById.get(id);
        if (item) orderedItems.push(item);
      }

      if (orderedItems.length === 0) {
        console.error(`[YouTube] Links import failed for all ${videoIds.length} video(s). Sample error: ${sampleError || 'none'}`);
        return res.status(502).json({
          error: sampleError
            ? `Could not resolve any of the provided YouTube links (${sampleError})`
            : "Could not resolve any of the provided YouTube links",
          details: sampleError || undefined,
          failedCount: failedIds.length,
        });
      }

      const store = loadYtPlaylistsStore();
      let target: YtFavoritePlaylist | undefined;
      if (req.body?.createNew) {
        const customName = typeof req.body?.newName === 'string' ? req.body.newName.trim().slice(0, 60) : '';
        target = {
          id: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: customName || 'Imported Videos',
          videoIds: [],
          createdAt: Date.now(),
        };
        store.playlists.push(target);
      } else {
        target =
          store.playlists.find((p) => p.id === req.body?.playlistId) ||
          store.playlists.find((p) => p.id === store.lastUsedPlaylistId) ||
          store.playlists[0];
      }

      let addedCount = 0;
      let skippedCount = 0;
      for (const item of orderedItems) {
        ensureYtLibraryItem(item);
        if (!target.videoIds.includes(item.id)) {
          target.videoIds.push(item.id);
          addedCount++;
        } else {
          skippedCount++;
        }
      }
      store.lastUsedPlaylistId = target.id;
      saveYtPlaylistsStore(store);
      updateYtStatusFromLibrary();

      res.json({
        success: true,
        addedCount,
        skippedCount,
        failedCount: failedIds.length,
        failedIds,
        totalFound: videoIds.length,
        targetPlaylistId: target.id,
        targetPlaylistName: target.name,
        library: loadYtLibrary(),
        playlists: store.playlists,
        lastUsedPlaylistId: store.lastUsedPlaylistId,
      });
    } catch (err: any) {
      console.error('[YouTube] Links import failed:', err?.message);
      res.status(500).json({ error: "Failed to import YouTube links", details: err?.message });
    }
  });

  app.put("/api/youtube/library/:id/playlists", (req, res) => {
    const videoId = req.params.id;
    if (!videoId) {
      return res.status(400).json({ error: "Missing video ID" });
    }
    const rawPlaylistIds = Array.isArray(req.body?.playlistIds) ? req.body.playlistIds : null;
    if (!rawPlaylistIds) {
      return res.status(400).json({ error: "playlistIds array is required" });
    }
    const item = req.body?.item;
    const selectedSet = new Set(rawPlaylistIds.filter((id: any): id is string => typeof id === 'string'));
    const store = loadYtPlaylistsStore();

    if (selectedSet.size > 0) {
      if (item?.id === videoId) {
        ensureYtLibraryItem(item);
      } else if (!loadYtLibrary().some((i: any) => i.id === videoId)) {
        return res.status(400).json({ error: "Video item metadata required to add to favorites" });
      }
    }

    let firstAddedId: string | null = null;
    let firstSelectedId: string | null = null;
    for (const p of store.playlists) {
      const had = p.videoIds.includes(videoId);
      const want = selectedSet.has(p.id);
      if (want) {
        if (!firstSelectedId) firstSelectedId = p.id;
        if (!had) {
          p.videoIds.push(videoId);
          if (!firstAddedId) firstAddedId = p.id;
        }
      } else if (had) {
        p.videoIds = p.videoIds.filter((vid) => vid !== videoId);
      }
    }

    if (firstAddedId) {
      store.lastUsedPlaylistId = firstAddedId;
    } else if (firstSelectedId) {
      store.lastUsedPlaylistId = firstSelectedId;
    }

    const lib = pruneOrphanYtLibraryItems(store);
    saveYtPlaylistsStore(store);
    updateYtStatusFromLibrary();

    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
      isSaved: lib.some((i: any) => i.id === videoId),
    });
  });

  app.patch("/api/youtube/playlists/:id", (req, res) => {
    const store = loadYtPlaylistsStore();
    const target = store.playlists.find((p) => p.id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: "Playlist not found" });
    }
    let updated = false;
    if (typeof req.body?.name === 'string') {
      const trimmed = req.body.name.trim().slice(0, 60);
      if (!trimmed) {
        return res.status(400).json({ error: "Playlist name cannot be empty" });
      }
      target.name = trimmed;
      updated = true;
    }
    if ('color' in (req.body || {})) {
      const nextColor = sanitizeYtPlaylistColor(req.body.color);
      if (nextColor) {
        target.color = nextColor;
      } else {
        delete target.color;
      }
      updated = true;
    }
    if ('emoji' in (req.body || {})) {
      const nextEmoji = sanitizeYtPlaylistEmoji(req.body.emoji);
      if (nextEmoji) {
        target.emoji = nextEmoji;
      } else {
        delete target.emoji;
      }
      updated = true;
    }
    if (!updated) {
      return res.status(400).json({ error: "No valid fields to update" });
    }
    saveYtPlaylistsStore(store);
    res.json({
      success: true,
      playlist: target,
      library: loadYtLibrary(),
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.put("/api/youtube/playlists/:id/items/reorder", (req, res) => {
    const rawIds = Array.isArray(req.body?.videoIds) ? req.body.videoIds : null;
    if (!rawIds) {
      return res.status(400).json({ error: "videoIds array is required" });
    }
    const store = loadYtPlaylistsStore();
    const target = store.playlists.find((p) => p.id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: "Playlist not found" });
    }
    const existing = new Set(target.videoIds);
    const reordered: string[] = [];
    const seen = new Set<string>();
    for (const id of rawIds) {
      if (typeof id === 'string' && existing.has(id) && !seen.has(id)) {
        seen.add(id);
        reordered.push(id);
      }
    }
    for (const id of target.videoIds) {
      if (!seen.has(id)) {
        reordered.push(id);
      }
    }
    target.videoIds = reordered;
    saveYtPlaylistsStore(store);
    res.json({
      success: true,
      library: loadYtLibrary(),
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.delete("/api/youtube/playlists/:id", (req, res) => {
    const store = loadYtPlaylistsStore();
    if (store.playlists.length <= 1) {
      return res.status(400).json({ error: "Cannot delete the last playlist" });
    }
    const idx = store.playlists.findIndex((p) => p.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: "Playlist not found" });
    }
    store.playlists.splice(idx, 1);
    if (store.lastUsedPlaylistId === req.params.id) {
      store.lastUsedPlaylistId = store.playlists[Math.max(0, idx - 1)].id;
    }
    const lib = pruneOrphanYtLibraryItems(store);
    saveYtPlaylistsStore(store);
    updateYtStatusFromLibrary();
    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.post("/api/youtube/playlists/:id/items", (req, res) => {
    const { item, moveFromPlaylistId } = req.body || {};
    if (!item?.id) {
      return res.status(400).json({ error: "Missing video item" });
    }
    const store = loadYtPlaylistsStore();
    const target = store.playlists.find((p) => p.id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: "Playlist not found" });
    }
    const lib = ensureYtLibraryItem(item);
    if (moveFromPlaylistId && moveFromPlaylistId !== target.id) {
      const source = store.playlists.find((p) => p.id === moveFromPlaylistId);
      if (source) {
        source.videoIds = source.videoIds.filter((vid) => vid !== item.id);
      }
    }
    if (!target.videoIds.includes(item.id)) {
      target.videoIds.push(item.id);
    }
    store.lastUsedPlaylistId = target.id;
    saveYtPlaylistsStore(store);
    updateYtStatusFromLibrary();
    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
      savedPlaylistId: target.id,
    });
  });

  app.delete("/api/youtube/playlists/:id/items/:videoId", (req, res) => {
    const store = loadYtPlaylistsStore();
    const target = store.playlists.find((p) => p.id === req.params.id);
    if (!target) {
      return res.status(404).json({ error: "Playlist not found" });
    }
    target.videoIds = target.videoIds.filter((vid) => vid !== req.params.videoId);
    const lib = pruneOrphanYtLibraryItems(store);
    saveYtPlaylistsStore(store);
    updateYtStatusFromLibrary();
    res.json({
      success: true,
      library: lib,
      playlists: store.playlists,
      lastUsedPlaylistId: store.lastUsedPlaylistId,
    });
  });

  app.get("/api/youtube/progress", (_req, res) => {
    const items = Object.values(ytProgressMap).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    res.json({
      count: items.length,
      items,
      progressMap: ytProgressMap
    });
  });

  app.delete("/api/youtube/progress", (_req, res) => {
    clearAllYtProgress();
    console.log("[YouTube] Cleared video resume history.");
    res.json({ success: true, count: 0 });
  });

  app.delete("/api/youtube/progress/:id", (req, res) => {
    removeYtProgress(req.params.id);
    res.json({ success: true, count: Object.keys(ytProgressMap).length });
  });

  app.post("/api/youtube/queue", (req, res) => {
    const { startAt, ...item } = req.body || {};
    ytQueue.push(item);
    if (!ytStatus.isActive) {
      playYtQueueItem(ytQueue.length - 1, typeof startAt === 'number' ? startAt : undefined);
    } else if (getNextAutoPlayYtItem()?.id === item?.id) {
      maybePrefetchNextYtItem();
    }
    res.json({ success: true, queue: ytQueue });
  });

  app.delete("/api/youtube/queue/:index", (req, res) => {
    const index = parseInt(req.params.index);
    if (index >= 0 && index < ytQueue.length) {
      ytQueue.splice(index, 1);
      if (index === ytCurrentIndex) {
        playYtQueueItem(ytCurrentIndex);
      } else if (index < ytCurrentIndex) {
        ytCurrentIndex--;
      } else if (ytStatus.isActive && index === ytCurrentIndex + 1) {
        maybePrefetchNextYtItem();
      }
    }
    res.json({ success: true, queue: ytQueue });
  });

  app.post("/api/youtube/action", (req, res) => {
    const { action, payload, startAt } = req.body;
    const parsedStartAt = typeof startAt === 'number' ? startAt : undefined;
    
    switch (action) {
      case "play":
        if (!ytStatus.isActive && ytQueue.length > 0) {
          playYtQueueItem(0, parsedStartAt);
        } else {
          sendMpvCommand(["set_property", "pause", false]);
          ytStatus.isPlaying = true;
          syncYtMprisProperties();
        }
        lastYtActiveAt = Date.now();
        lastActiveMediaSource = 'youtube';
        break;
      case "pause":
        recordCurrentYtProgress(true);
        sendMpvCommand(["set_property", "pause", true]);
        ytStatus.isPlaying = false;
        syncYtMprisProperties();
        lastYtActiveAt = Date.now();
        lastActiveMediaSource = 'youtube';
        break;
      case "play-pause":
        if (!ytStatus.isActive && ytQueue.length > 0) {
          playYtQueueItem(0, parsedStartAt);
        } else {
          ytStatus.isPlaying = !ytStatus.isPlaying;
          if (!ytStatus.isPlaying) {
            recordCurrentYtProgress(true);
          }
          sendMpvCommand(["set_property", "pause", ytStatus.isPlaying ? false : true]);
          syncYtMprisProperties();
        }
        lastYtActiveAt = Date.now();
        lastActiveMediaSource = 'youtube';
        break;
      case "next":
        ytNextTrack();
        lastYtActiveAt = Date.now();
        lastActiveMediaSource = 'youtube';
        break;
      case "previous":
        ytPreviousTrack();
        lastYtActiveAt = Date.now();
        lastActiveMediaSource = 'youtube';
        break;
      case "seek": {
        const parsedPos = Number(payload);
        if (Number.isFinite(parsedPos)) {
          const safePos = Math.max(0, parsedPos);
          ytStatus.position = safePos;
          recordCurrentYtProgress(true);
          sendMpvCommand(["seek", safePos, "absolute"]);
        }
        break;
      }
      case "shuffle":
        ytStatus.isShuffle = !ytStatus.isShuffle;
        syncYtMprisProperties();
        break;
      case "repeat":
        ytStatus.repeatState = (ytStatus.repeatState + 1) % 3;
        syncYtMprisProperties();
        break;
      case "clear_queue":
        stopYt();
        ytQueue = [];
        ytCurrentIndex = -1;
        ytStatus.position = 0;
        ytStatus.duration = 0;
        ytStatus.title = "";
        ytStatus.channel = "";
        ytStatus.lastError = "";
        break;
      case "play-index":
        if (typeof payload === 'number' && payload >= 0 && payload < ytQueue.length) {
          playYtQueueItem(payload, parsedStartAt);
        }
        break;
      case "play-now":
        if (payload && payload.id) {
          const existingIdx = ytQueue.findIndex((i: any) => i.id === payload.id);
          if (existingIdx !== -1) {
            playYtQueueItem(existingIdx, parsedStartAt);
          } else {
            const insertIdx = ytCurrentIndex >= 0 && ytCurrentIndex < ytQueue.length ? ytCurrentIndex + 1 : ytQueue.length;
            ytQueue.splice(insertIdx, 0, payload);
            playYtQueueItem(insertIdx, parsedStartAt);
          }
        }
        break;
      case "play-replace":
        if (payload) {
          ytQueue = Array.isArray(payload) ? payload : [payload];
          playYtQueueItem(0, parsedStartAt);
        }
        break;
      case "enqueue-many":
        if (Array.isArray(payload) && payload.length > 0) {
          const validItems = payload.filter((i: any) => i && i.id);
          if (validItems.length > 0) {
            const wasEmpty = ytQueue.length === 0;
            const prevNextId = getNextAutoPlayYtItem()?.id;
            ytQueue.push(...validItems);
            if (!ytStatus.isActive) {
              playYtQueueItem(wasEmpty ? 0 : ytQueue.length - validItems.length, parsedStartAt);
            } else if (!prevNextId && getNextAutoPlayYtItem()?.id) {
              maybePrefetchNextYtItem();
            }
          }
        }
        break;
      case "volume":
        sendMpvCommand(["set_property", "volume", payload]);
        break;
      default:
        return res.status(400).json({ error: "Unknown action" });
    }
    
    res.json({ success: true, queue: ytQueue });
  });

  // =========================================================================
  // Global 10-Band PipeWire DSP Equalizer
  // =========================================================================
  const loadEqSettings = (): EqSettings => {
    const defaultFlat = [...EQ_PRESETS[0].bands];
    if (fs.existsSync(EQ_SETTINGS_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(EQ_SETTINGS_FILE, 'utf-8'));
        const preset = typeof parsed?.preset === 'string' ? parsed.preset : 'flat';
        const bands = normalizeEqBands(parsed?.bands);
        const customBands = Array.isArray(parsed?.customBands)
          ? normalizeEqBands(parsed.customBands)
          : (preset === 'custom' ? [...bands] : [...defaultFlat]);
        return {
          enabled: Boolean(parsed?.enabled),
          preset,
          bands,
          customBands,
        };
      } catch {}
    }
    return { enabled: false, preset: 'flat', bands: defaultFlat, customBands: [...defaultFlat] };
  };

  let eqSettings: EqSettings = loadEqSettings();
  let eqProcess: ChildProcess | null = null;
  let eqApplyChain: Promise<void> = Promise.resolve();
  let eqRuntimeStatus: EqRuntimeStatus = {
    active: false,
    backend: 'pipewire',
    targetSink: null,
    liveControl: false,
    error: null,
  };

  const saveEqSettingsNow = (next: EqSettings) => {
    const payload = JSON.stringify(next, null, 2);
    (async () => {
      try {
        if (!fs.existsSync(USER_DATA_DIR)) {
          await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        await fs.promises.writeFile(EQ_SETTINGS_FILE, payload);
      } catch (e: any) {
        console.warn('[Equalizer] Failed to save settings:', e?.message || e);
      }
    })();
  };

  const getSinkNodeName = (sinkId: string): Promise<string | null> => {
    return new Promise((resolve) => {
      execFile('wpctl', ['inspect', sinkId], { env: getAudioEnv(), timeout: 3000 }, (err, stdout) => {
        if (err || !stdout) return resolve(null);
        const match = stdout.match(/node\.name\s*=\s*"([^"]+)"/);
        resolve(match ? match[1] : null);
      });
    });
  };

  const resolvePhysicalTargetSink = async (): Promise<{ id: string; name: string; nodeName: string | null } | null> => {
    const rawSinks = await getRawAudioSinks();
    const physicalSinks = rawSinks.filter((s) => !s.isEq);
    if (physicalSinks.length === 0) return null;

    let chosen = physicalSinks.find((s) => s.isDefault && s.name !== 'Dummy Output');
    if (!chosen && eqLastPhysicalSinkId) {
      chosen = physicalSinks.find((s) => s.id === eqLastPhysicalSinkId && s.name !== 'Dummy Output');
    }
    if (!chosen && eqLastPhysicalSinkName && eqLastPhysicalSinkName !== 'Dummy Output') {
      chosen = physicalSinks.find((s) => s.name === eqLastPhysicalSinkName);
    }
    if (!chosen) {
      chosen = physicalSinks.find((s) => s.name !== 'Dummy Output') || physicalSinks[0];
    }
    if (!chosen) return null;

    eqLastPhysicalSinkId = chosen.id;
    eqLastPhysicalSinkName = chosen.name;
    const nodeName = await getSinkNodeName(chosen.id);
    return { id: chosen.id, name: chosen.name, nodeName };
  };

  const writePipewireEqConf = async (targetNodeName: string | null, bands: number[]) => {
    const nodesBlock = EQ_BANDS.map((band, idx) => {
      const gain = (bands[idx] ?? 0).toFixed(1);
      return `          {
            type   = builtin
            name   = eq_band_${idx + 1}
            label  = ${band.filterType}
            control = { "Freq" = ${band.freq.toFixed(1)} "Q" = ${band.q} "Gain" = ${gain} }
          }`;
    }).join('\n');

    const linksBlock = EQ_BANDS.slice(0, -1)
      .map((_, idx) => `          { output = "eq_band_${idx + 1}:Out" input = "eq_band_${idx + 2}:In" }`)
      .join('\n');

    const safeTarget = targetNodeName ? targetNodeName.replace(/"/g, '\\"') : null;
    const targetPropLine = safeTarget ? `\n        target.object    = "${safeTarget}"` : '';

    const confContent = `context.properties = {
    core.daemon  = false
    support.dbus = false
    log.level    = 2
}

context.spa-libs = {
    audio.convert.* = audioconvert/libspa-audioconvert
    support.*       = support/libspa-support
}

context.modules = [
    { name = libpipewire-module-protocol-native }
    { name = libpipewire-module-client-node }
    { name = libpipewire-module-adapter }
    { name = libpipewire-module-filter-chain
      args = {
        node.description = "${EQ_SINK_DESC}"
        media.name       = "${EQ_SINK_DESC}"
        filter.graph = {
          nodes = [
${nodesBlock}
          ]
          links = [
${linksBlock}
          ]
        }
        audio.channels = 2
        audio.position = [ FL FR ]
        capture.props = {
          node.name        = "${EQ_SINK_NODE_NAME}"
          node.description = "${EQ_SINK_DESC}"
          media.class      = "Audio/Sink"
          audio.channels   = 2
          audio.position   = [ FL FR ]
        }
        playback.props = {
          node.name        = "${EQ_OUTPUT_NODE_NAME}"
          node.passive     = true
          audio.channels   = 2
          audio.position   = [ FL FR ]${targetPropLine}
        }
      }
    }
]
`;
    if (!fs.existsSync(USER_DATA_DIR)) {
      await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
    }
    await fs.promises.writeFile(EQ_CONF_FILE, confContent, 'utf-8');
  };

  const moveActiveStreamsToSink = async (targetSinkName: string) => {
    await new Promise<void>((resolve) => {
      execFile('pactl', ['list', 'short', 'sink-inputs'], { env: getAudioEnv(), timeout: 2500 }, (err, stdout) => {
        if (err || !stdout) return resolve();
        const ids = stdout
          .split('\n')
          .map((l) => l.trim().split(/\s+/)[0])
          .filter((id) => /^\d+$/.test(id));
        if (ids.length === 0) return resolve();
        Promise.all(
          ids.map(
            (id) =>
              new Promise<void>((res) =>
                execFile('pactl', ['move-sink-input', id, targetSinkName], { env: getAudioEnv(), timeout: 2000 }, () => res())
              )
          )
        ).then(() => resolve());
      });
    });
  };

  const inspectEqNodesFromPwDump = (): Promise<{ sinkId: number | null; controlNodeIds: number[] }> => {
    return new Promise((resolve) => {
      execFile('pw-dump', [], { env: getAudioEnv(), timeout: 3000, maxBuffer: 1024 * 1024 * 8 }, (err, stdout) => {
        if (err || !stdout) return resolve({ sinkId: null, controlNodeIds: [] });
        try {
          const objs = JSON.parse(stdout);
          if (!Array.isArray(objs)) return resolve({ sinkId: null, controlNodeIds: [] });
          let sinkId: number | null = null;
          const scored: Array<{ id: number; score: number }> = [];

          for (const obj of objs) {
            if (obj?.type !== 'PipeWire:Interface:Node' || typeof obj.id !== 'number') continue;
            const nodeName = obj?.info?.props?.['node.name'];
            const nodeDesc = obj?.info?.props?.['node.description'];
            const isCaptureSink = nodeName === EQ_SINK_NODE_NAME || nodeDesc === EQ_SINK_DESC;
            const isOutputNode = nodeName === EQ_OUTPUT_NODE_NAME;
            if (!isCaptureSink && !isOutputNode) continue;

            if (isCaptureSink && sinkId === null) {
              sinkId = obj.id;
            }

            const paramsSerialized = JSON.stringify(obj?.info?.params || {});
            const hasEqParams = paramsSerialized.includes('eq_band_');
            const score = (hasEqParams ? 10 : 0) + (isCaptureSink ? 5 : 1);
            scored.push({ id: obj.id, score });
          }

          scored.sort((a, b) => b.score - a.score);
          resolve({ sinkId, controlNodeIds: scored.map((s) => s.id) });
        } catch {
          resolve({ sinkId: null, controlNodeIds: [] });
        }
      });
    });
  };

  const tryLiveUpdateEqGains = async (bands: number[], preferredNodeIds?: number[]): Promise<boolean> => {
    const nodeIds = preferredNodeIds && preferredNodeIds.length > 0
      ? preferredNodeIds
      : (await inspectEqNodesFromPwDump()).controlNodeIds;
    if (nodeIds.length === 0) return false;
    const paramsPairs = bands
      .map((gain, idx) => `"eq_band_${idx + 1}:Gain" ${(gain ?? 0).toFixed(1)}`)
      .join(' ');
    const payload = `{ params = [ ${paramsPairs} ] }`;

    for (const nodeId of nodeIds) {
      const ok = await new Promise<boolean>((resolve) => {
        execFile('pw-cli', ['set-param', String(nodeId), 'Props', payload], { env: getAudioEnv(), timeout: 2500 }, (err, stdout, stderr) => {
          const out = `${stdout || ''} ${stderr || ''}`;
          if (err || /\b(error|failed|not supported|invalid)\b/i.test(out)) {
            if (out.trim()) console.warn(`[Equalizer] pw-cli set-param (${nodeId}) response:`, out.trim());
            return resolve(false);
          }
          resolve(true);
        });
      });
      if (ok) return true;
    }
    return false;
  };

  const stopEqProcessAndRestoreSink = async () => {
    const physical = await resolvePhysicalTargetSink();
    let preservedVol: number | null = null;
    if (physical && physical.name !== 'Dummy Output') {
      preservedVol = await getSinkVolumeFraction(physical.id);
    }
    if (preservedVol === null) {
      preservedVol = lastKnownPhysicalVol;
    }

    if (eqProcess) {
      try { eqProcess.kill('SIGTERM'); } catch {}
      eqProcess = null;
    }
    if (physical) {
      await new Promise<void>((resolve) => {
        execFile('wpctl', ['set-default', physical.id], { env: getAudioEnv(), timeout: 2500 }, () => resolve());
      });
      if (physical.nodeName) {
        await moveActiveStreamsToSink(physical.nodeName);
      }
      if (physical.name !== 'Dummy Output' && preservedVol !== null) {
        const targetId = physical.id;
        const targetVol = preservedVol;
        await setSinkVolumeFraction(targetId, targetVol);
        setTimeout(async () => {
          if (eqSettings.enabled) return;
          const afterVol = await getSinkVolumeFraction(targetId);
          if (afterVol !== null && Math.abs(afterVol - targetVol) > 0.015) {
            await setSinkVolumeFraction(targetId, targetVol);
          }
        }, 250);
      }
    }
    eqRuntimeStatus = {
      active: false,
      backend: 'pipewire',
      targetSink: physical?.name && physical.name !== 'Dummy Output' ? physical.name : null,
      liveControl: false,
      error: null,
    };
  };

  const applyEqualizerNow = async (opts: { forceRestart?: boolean } = {}) => {
    if (!eqSettings.enabled) {
      await stopEqProcessAndRestoreSink();
      return;
    }

    const physical = await resolvePhysicalTargetSink();
    const targetSinkLabel = physical?.name && physical.name !== 'Dummy Output' ? physical.name : null;
    const targetNodeName = physical?.name && physical.name !== 'Dummy Output' ? physical.nodeName : null;

    // Preserve the real physical sink volume BEFORE touching PipeWire EQ
    let preservedPhysicalVol: number | null = null;
    if (physical && physical.name !== 'Dummy Output') {
      const measured = await getSinkVolumeFraction(physical.id);
      if (measured !== null) {
        preservedPhysicalVol = measured;
        lastKnownPhysicalVol = measured;
      } else if (lastKnownPhysicalVol !== null) {
        preservedPhysicalVol = lastKnownPhysicalVol;
      }
    } else if (lastKnownPhysicalVol !== null) {
      preservedPhysicalVol = lastKnownPhysicalVol;
    }

    await writePipewireEqConf(targetNodeName, eqSettings.bands);

    const [rawSinksNow, defaultMetaNow, dumpInfoNow] = await Promise.all([
      getRawAudioSinks(),
      inspectDefaultAudioSink(),
      inspectEqNodesFromPwDump(),
    ]);
    const existingEqSink =
      rawSinksNow.find((s) => s.isEq) ||
      (dumpInfoNow.sinkId
        ? {
            id: String(dumpInfoNow.sinkId),
            name: EQ_SINK_DESC,
            isDefault: Boolean(defaultMetaNow?.isEq && (!defaultMetaNow.id || defaultMetaNow.id === String(dumpInfoNow.sinkId))),
            isEq: true,
          }
        : undefined);
    const sameTarget = eqRuntimeStatus.targetSink === targetSinkLabel;

    // Fast path: filter-chain is already alive and physical output didn't change -> live pw-cli gain update
    if (!opts.forceRestart && eqProcess && existingEqSink && sameTarget) {
      const liveOk = await tryLiveUpdateEqGains(eqSettings.bands, dumpInfoNow.controlNodeIds);
      if (liveOk) {
        const isAlreadyDefault = Boolean(existingEqSink.isDefault || defaultMetaNow?.isEq);
        if (!isAlreadyDefault) {
          await new Promise<void>((res) =>
            execFile('wpctl', ['set-default', existingEqSink.id], { env: getAudioEnv(), timeout: 2000 }, () => res())
          );
          await moveActiveStreamsToSink(EQ_SINK_NODE_NAME);
          if (physical && physical.name !== 'Dummy Output' && preservedPhysicalVol !== null) {
            await setSinkVolumeFraction(physical.id, preservedPhysicalVol);
          }
        }
        eqRuntimeStatus = {
          active: true,
          backend: 'pipewire',
          targetSink: targetSinkLabel,
          liveControl: true,
          error: null,
        };
        return;
      }
      console.warn('[Equalizer] Live pw-cli update failed; restarting filter-chain while preserving volume.');
    }

    // Spawn or restart filter-chain process
    if (eqProcess) {
      try { eqProcess.kill('SIGTERM'); } catch {}
      eqProcess = null;
      await new Promise((r) => setTimeout(r, 120));
    }

    let spawnErrorMsg: string | null = null;
    const eqDiagLines: string[] = [];
    try {
      const audioEnv = getAudioEnv();
      const proc = spawn('pipewire', ['-c', EQ_CONF_FILE], { env: audioEnv });
      eqProcess = proc;

      const collectEqOutput = (chunk: any) => {
        const lines = chunk.toString().split(/[\r\n]+/).map((l: string) => l.trim()).filter(Boolean);
        for (const line of lines) {
          if (/RTKit|mod\.rt/i.test(line)) continue;
          eqDiagLines.push(line);
          if (eqDiagLines.length > 10) eqDiagLines.shift();
          console.warn(`[Equalizer/PipeWire] ${line}`);
        }
      };

      proc.stdout?.on('data', collectEqOutput);
      proc.stderr?.on('data', collectEqOutput);

      proc.on('error', (err: any) => {
        if (eqProcess === proc) eqProcess = null;
        spawnErrorMsg = `Unable to start PipeWire equalizer (${err?.code || err?.message}).`;
        eqRuntimeStatus = {
          active: false,
          backend: 'unavailable',
          targetSink: targetSinkLabel,
          liveControl: false,
          error: spawnErrorMsg,
        };
      });

      proc.on('exit', (code, signal) => {
        if (eqProcess === proc) {
          eqProcess = null;
          if (eqSettings.enabled && !spawnErrorMsg && code !== null && code !== 0) {
            const tail = eqDiagLines.slice(-3).join(' | ');
            eqRuntimeStatus = {
              active: false,
              backend: 'unavailable',
              targetSink: targetSinkLabel,
              liveControl: false,
              error: `PipeWire filter-chain exited (code ${code}${signal ? ` / ${signal}` : ''})${tail ? `: ${tail}` : '.'}`,
            };
          }
        }
      });
    } catch (e: any) {
      eqRuntimeStatus = {
        active: false,
        backend: 'unavailable',
        targetSink: targetSinkLabel,
        liveControl: false,
        error: `Failed to start PipeWire equalizer: ${e?.message || e}`,
      };
      return;
    }

    // Wait up to 3.6s for virtual EQ sink to appear (checking wpctl status + pw-dump fallback)
    let eqSink: { id: string; name: string; isDefault: boolean; isEq: boolean } | undefined;
    for (let i = 0; i < 18; i++) {
      if (!eqProcess || spawnErrorMsg) break;
      await new Promise((r) => setTimeout(r, 200));
      const sinks = await getRawAudioSinks();
      eqSink = sinks.find((s) => s.isEq);
      if (eqSink) break;

      if (i >= 4) {
        const dumpInfo = await inspectEqNodesFromPwDump();
        const fallbackId = dumpInfo.sinkId ?? dumpInfo.controlNodeIds[0] ?? null;
        if (fallbackId !== null) {
          eqSink = { id: String(fallbackId), name: EQ_SINK_DESC, isDefault: false, isEq: true };
          break;
        }
      }
    }

    if (!eqSink) {
      if (!eqRuntimeStatus.error) {
        const tail = eqDiagLines.slice(-4).join(' | ');
        const runtimeEnv = getAudioEnv();
        const sockOk = Boolean(runtimeEnv.XDG_RUNTIME_DIR && fs.existsSync(path.join(runtimeEnv.XDG_RUNTIME_DIR, 'pipewire-0')));
        const detail = tail
          ? ` (${tail})`
          : ` (XDG_RUNTIME_DIR=${runtimeEnv.XDG_RUNTIME_DIR || 'unset'}, pipewire-0=${sockOk ? 'OK' : 'missing'})`;
        const msg = `PipeWire virtual equalizer sink failed to initialize${detail}`;
        eqRuntimeStatus = {
          active: false,
          backend: 'unavailable',
          targetSink: targetSinkLabel,
          liveControl: false,
          error: msg,
        };
        pushBtEvent(`[Equalizer] ${msg}`, 'error');
      } else {
        pushBtEvent(`[Equalizer] ${eqRuntimeStatus.error}`, 'error');
      }
      return;
    }

    if (physical && physical.name !== 'Dummy Output') {
      // Keep virtual EQ sink at unity (1.00) so the physical Bluetooth/audio sink carries 1:1 user volume
      await setSinkVolumeFraction(eqSink.id, 1.0);
    } else if (preservedPhysicalVol !== null) {
      // Fallback when only Dummy Output exists: preserve user volume on the virtual sink instead of blasting 100%
      await setSinkVolumeFraction(eqSink.id, preservedPhysicalVol);
    }

    await new Promise<void>((res) =>
      execFile('wpctl', ['set-default', eqSink!.id], { env: getAudioEnv(), timeout: 2000 }, () => res())
    );
    await moveActiveStreamsToSink(EQ_SINK_NODE_NAME);

    if (physical && physical.name !== 'Dummy Output' && preservedPhysicalVol !== null) {
      const targetId = physical.id;
      const targetVol = preservedPhysicalVol;
      await setSinkVolumeFraction(targetId, targetVol);
      setTimeout(async () => {
        if (!eqSettings.enabled) return;
        const afterVol = await getSinkVolumeFraction(targetId);
        if (afterVol !== null && Math.abs(afterVol - targetVol) > 0.015) {
          await setSinkVolumeFraction(targetId, targetVol);
        }
      }, 300);
    }

    eqRuntimeStatus = {
      active: true,
      backend: 'pipewire',
      targetSink: targetSinkLabel,
      liveControl: true,
      error: null,
    };
    console.log(`[Equalizer] Active (preset=${eqSettings.preset}, target=${targetSinkLabel || 'default'})`);
    pushBtEvent(`[Equalizer] Active (preset: ${eqSettings.preset}${targetSinkLabel ? `, output: ${targetSinkLabel}` : ''}).`, 'success');
  };

  const scheduleApplyEqualizer = (opts: { forceRestart?: boolean } = {}): Promise<void> => {
    eqApplyChain = eqApplyChain
      .then(() => applyEqualizerNow(opts))
      .catch((e: any) => {
        console.warn('[Equalizer] Failed to apply EQ:', e?.message || e);
      });
    return eqApplyChain;
  };

  app.get("/api/audio/equalizer", (_req, res) => {
    res.json({
      settings: eqSettings,
      presets: EQ_PRESETS,
      bandsMeta: EQ_BANDS,
      status: eqRuntimeStatus,
    });
  });

  app.post("/api/audio/equalizer", async (req, res) => {
    try {
      const body = req.body || {};
      const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : eqSettings.enabled;
      const requestedPreset = typeof body.preset === 'string' ? body.preset : eqSettings.preset;

      let nextPreset = requestedPreset;
      let nextBands = Array.isArray(body.bands) ? normalizeEqBands(body.bands) : [...eqSettings.bands];
      let nextCustomBands = [...eqSettings.customBands];

      const matchedPreset = EQ_PRESETS.find((p) => p.id === nextPreset);
      if (nextPreset === 'custom') {
        if (Array.isArray(body.bands)) {
          nextCustomBands = [...nextBands];
        } else {
          nextBands = [...nextCustomBands];
        }
      } else if (matchedPreset) {
        if (!Array.isArray(body.bands)) {
          nextBands = [...matchedPreset.bands];
        } else {
          const differsFromPreset = nextBands.some((v, idx) => Math.abs(v - matchedPreset.bands[idx]) > 0.01);
          if (differsFromPreset) {
            nextPreset = 'custom';
            nextCustomBands = [...nextBands];
          }
        }
      } else {
        nextPreset = 'custom';
        nextCustomBands = [...nextBands];
      }

      const wasEnabled = eqSettings.enabled;
      eqSettings = {
        enabled: nextEnabled,
        preset: nextPreset,
        bands: nextBands,
        customBands: nextCustomBands,
      };
      saveEqSettingsNow(eqSettings);

      await scheduleApplyEqualizer({ forceRestart: nextEnabled && !wasEnabled });

      res.json({
        success: true,
        settings: eqSettings,
        status: eqRuntimeStatus,
      });
    } catch (e: any) {
      res.status(500).json({ error: "Failed to save equalizer settings", details: e?.message || String(e) });
    }
  });

  // Apply persisted EQ right after startup (if enabled)
  if (eqSettings.enabled) {
    setTimeout(() => {
      scheduleApplyEqualizer({ forceRestart: true });
    }, 1200);
  }

  // =========================================================================
  // Bluetooth Audio & Per-Device Profiles
  // =========================================================================
  const BT_MAC_REGEX = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
  const isValidBtMac = (mac: string): boolean => BT_MAC_REGEX.test(mac);

  interface BtDeviceProfile {
    address: string;
    eqEnabled?: boolean;
    eqPreset?: string;
    defaultVolume?: number | null;
    updatedAt?: string;
  }

  const BT_PROFILES_FILE = path.join(USER_DATA_DIR, "bt_profiles.json");
  const loadBtProfiles = (): Record<string, BtDeviceProfile> => {
    if (!fs.existsSync(BT_PROFILES_FILE)) return {};
    try {
      const raw = JSON.parse(fs.readFileSync(BT_PROFILES_FILE, "utf-8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      const cleaned: Record<string, BtDeviceProfile> = {};
      for (const [addr, val] of Object.entries<any>(raw)) {
        const key = String(addr).trim().toUpperCase();
        if (!key || !val || typeof val !== "object") continue;
        cleaned[key] = {
          address: key,
          eqEnabled: typeof val.eqEnabled === "boolean" ? val.eqEnabled : undefined,
          eqPreset: typeof val.eqPreset === "string" ? val.eqPreset : undefined,
          defaultVolume:
            typeof val.defaultVolume === "number" && Number.isFinite(val.defaultVolume)
              ? Math.max(0, Math.min(100, Math.round(val.defaultVolume)))
              : null,
          updatedAt: typeof val.updatedAt === "string" ? val.updatedAt : undefined,
        };
      }
      return cleaned;
    } catch {
      return {};
    }
  };

  let btProfiles: Record<string, BtDeviceProfile> = loadBtProfiles();

  const saveBtProfilesNow = (next: Record<string, BtDeviceProfile>) => {
    const payload = JSON.stringify(next, null, 2);
    (async () => {
      try {
        if (!fs.existsSync(USER_DATA_DIR)) {
          await fs.promises.mkdir(USER_DATA_DIR, { recursive: true, mode: 0o700 });
        }
        await fs.promises.writeFile(BT_PROFILES_FILE, payload);
      } catch (e: any) {
        console.warn("[BT Profile] Failed to save Bluetooth device profiles:", e?.message || e);
      }
    })();
  };

  const applyBtDeviceProfile = async (
    profile: BtDeviceProfile,
    deviceName: string
  ): Promise<{ appliedEq: boolean }> => {
    let appliedEq = false;
    if (typeof profile.eqEnabled === "boolean" || typeof profile.eqPreset === "string") {
      const nextEnabled = typeof profile.eqEnabled === "boolean" ? profile.eqEnabled : eqSettings.enabled;
      const requestedPreset = typeof profile.eqPreset === "string" ? profile.eqPreset : eqSettings.preset;
      let nextPreset = requestedPreset;
      let nextBands = [...eqSettings.bands];
      const matched = EQ_PRESETS.find((p) => p.id === nextPreset);
      if (nextPreset === "custom") {
        nextBands = [...eqSettings.customBands];
      } else if (matched) {
        nextBands = [...matched.bands];
      } else {
        nextPreset = eqSettings.preset;
      }

      eqSettings = {
        enabled: nextEnabled,
        preset: nextPreset,
        bands: nextBands,
        customBands: [...eqSettings.customBands],
      };
      saveEqSettingsNow(eqSettings);
      scheduleApplyEqualizer({ forceRestart: true });
      appliedEq = true;
      pushBtEvent(
        `[BT Profile] Applying EQ for "${deviceName}": ${nextEnabled ? (matched?.name || nextPreset) : "off"}.`,
        "info"
      );
    }

    if (typeof profile.defaultVolume === "number" && Number.isFinite(profile.defaultVolume)) {
      const volPct = Math.max(0, Math.min(100, Math.round(profile.defaultVolume)));
      const volFraction = volPct / 100;
      lastKnownPhysicalVol = volFraction;
      setTimeout(async () => {
        const target = await getVolumeSinkTarget();
        await setSinkVolumeFraction(target, volFraction);
        setTimeout(async () => {
          const reTarget = await getVolumeSinkTarget();
          await setSinkVolumeFraction(reTarget, volFraction);
        }, 650);
      }, 450);
      pushBtEvent(`[BT Profile] Setting default volume ${volPct}% for "${deviceName}".`, "info");
    }

    return { appliedEq };
  };

  app.get("/api/bluetooth/profiles", (_req, res) => {
    res.json({ profiles: btProfiles });
  });

  app.put("/api/bluetooth/profiles/:address", async (req, res) => {
    const rawAddr = String(req.params.address || "").trim().toUpperCase();
    if (!isValidBtMac(rawAddr)) return res.status(400).json({ error: "Invalid or missing device MAC address" });

    const body = req.body || {};
    const hasEqEnabled = typeof body.eqEnabled === "boolean";
    const hasEqPreset = typeof body.eqPreset === "string" && body.eqPreset.trim() !== "";
    const hasVol = typeof body.defaultVolume === "number" && Number.isFinite(body.defaultVolume);

    if (!hasEqEnabled && !hasEqPreset && !hasVol && body.reset !== true) {
      delete btProfiles[rawAddr];
      saveBtProfilesNow(btProfiles);
      return res.json({ success: true, profile: null, profiles: btProfiles });
    }

    if (body.reset === true) {
      delete btProfiles[rawAddr];
      saveBtProfilesNow(btProfiles);
      return res.json({ success: true, profile: null, profiles: btProfiles });
    }

    const nextProfile: BtDeviceProfile = {
      address: rawAddr,
      eqEnabled: hasEqEnabled ? body.eqEnabled : undefined,
      eqPreset: hasEqPreset ? body.eqPreset : undefined,
      defaultVolume: hasVol ? Math.max(0, Math.min(100, Math.round(body.defaultVolume))) : null,
      updatedAt: new Date().toISOString(),
    };

    btProfiles[rawAddr] = nextProfile;
    saveBtProfilesNow(btProfiles);

    if (body.applyNow === true) {
      await applyBtDeviceProfile(nextProfile, body.deviceName || rawAddr);
    }

    res.json({ success: true, profile: nextProfile, profiles: btProfiles });
  });

  let isScanning = false;

  const getAudioSinks = async (): Promise<{id: string, name: string}[]> => {
    const rawSinks = await getRawAudioSinks();
    return rawSinks.filter((s) => !s.isEq).map(({ id, name }) => ({ id, name }));
  };

  const getDeviceAlias = (mac: string): Promise<string | null> => {
    if (!isValidBtMac(mac)) return Promise.resolve(null);
    return new Promise((resolve) => {
      execFile('bluetoothctl', ['info', mac], { timeout: 3000 }, (error, stdout) => {
        if (error || !stdout) return resolve(null);
        const aliasMatch = stdout.match(/Alias:\s+(.+)/);
        if (aliasMatch) {
          resolve(aliasMatch[1].trim());
        } else {
          const nameMatch = stdout.match(/Name:\s+(.+)/);
          if (nameMatch) resolve(nameMatch[1].trim());
          else resolve(null);
        }
      });
    });
  };

  const getActiveSink = async (): Promise<{id: string, name: string} | null> => {
    const physical = await resolvePhysicalTargetSink();
    if (!physical) return null;
    return { id: physical.id, name: physical.name };
  };

  const btAliasCache = new Map<string, string>();
  const btDeviceInfoCache = new Map<string, { info: any; sinkName: string; fetchedAt: number }>();
  const BT_INFO_CACHE_TTL_MS = 15000;

  const fetchActiveDeviceData = async (cachedConfig?: any) => {
    try {
      const activeSink = await getActiveSink();
      if (!activeSink || activeSink.name === "Dummy Output") return { name: "Dummy Output", connected: true, isSystem: true };

      const config = cachedConfig || await readAppConfig();
      const savedDevices = config.bluetoothDevices || [];

      let btDevice = savedDevices.find((d: any) => {
        const cachedAlias = btAliasCache.get(d.address);
        return d.name === activeSink.name || (cachedAlias && cachedAlias === activeSink.name);
      });

      if (!btDevice) {
        const devicesWithAliases = await Promise.all(savedDevices.map(async (d: any) => {
          const alias = await getDeviceAlias(d.address);
          if (alias) btAliasCache.set(d.address, alias);
          return { ...d, alias };
        }));

        btDevice = devicesWithAliases.find((d: any) =>
          d.name === activeSink.name || d.alias === activeSink.name
        );
      }

      if (btDevice && isValidBtMac(String(btDevice.address || ""))) {
        const cachedEntry = btDeviceInfoCache.get(btDevice.address);
        if (cachedEntry && cachedEntry.sinkName === activeSink.name && Date.now() - cachedEntry.fetchedAt < BT_INFO_CACHE_TTL_MS) {
          return cachedEntry.info;
        }
        return await new Promise<any>((resolve) => {
          execFile('bluetoothctl', ['info', btDevice.address], { timeout: 3000 }, (_err, stdout = "") => {
            const info: any = {
              name: btAliasCache.get(btDevice.address) || btDevice.alias || btDevice.name,
              address: btDevice.address,
              connected: stdout.includes("Connected: yes"),
              isSystem: false
            };

            const batteryMatch = stdout.match(/Battery Percentage:.*?\((\d+)\)/) || stdout.match(/Battery Percentage:\s+(\d+)/);
            if (batteryMatch) {
              info.battery = batteryMatch[1];
            }
            btDeviceInfoCache.set(btDevice.address, { info, sinkName: activeSink.name, fetchedAt: Date.now() });
            resolve(info);
          });
        });
      } else {
        return { name: activeSink.name, connected: true, isSystem: true };
      }
    } catch (error) {
      console.error("Active device error:", error);
      return { name: "Dummy Output", connected: true, isSystem: true };
    }
  };

  app.get("/api/bluetooth/active-device", async (_req, res) => {
    const device = await fetchActiveDeviceData();
    if (device.name === "Dummy Output") {
      res.json({ device: null });
    } else {
      res.json({ device });
    }
  });

  app.get("/api/bluetooth/devices", async (_req, res) => {
    try {
      const config = await readAppConfig();
      const savedDevices = config.bluetoothDevices || [];

      // Get connected devices to check status
      const connectedAddresses = new Set<string>();
      try {
        const connStdout = await new Promise<string>((resolve, reject) => {
          execFile('bluetoothctl', ['devices', 'Connected'], { timeout: 3000 }, (err, stdout) => err ? reject(err) : resolve(stdout));
        });
        const connectedLines = connStdout.split('\n').filter(l => l.startsWith('Device '));
        connectedLines.forEach(line => {
          const address = line.split(' ')[1];
          connectedAddresses.add(address);
        });
      } catch (e) {
        console.error("Failed to get connected devices", e);
      }

      // Get audio sinks
      const sinks = await getAudioSinks();

      const devices = await Promise.all(savedDevices.map(async (dev: any) => {
        const alias = await getDeviceAlias(dev.address);
        const displayName = alias || dev.name;

        // Check if this device is an audio sink
        const sink = sinks.find(s => s.name === displayName || s.name === dev.name);

        return {
          ...dev,
          name: displayName,
          paired: true,
          connected: connectedAddresses.has(dev.address),
          isAudioSink: !!sink,
          sinkId: sink ? sink.id : null,
          profile: btProfiles[String(dev.address || "").toUpperCase()] || null,
        };
      }));

      res.json({ devices });
    } catch {
      res.status(500).json({ error: "Bluetooth error" });
    }
  });

  app.post("/api/bluetooth/scan", async (_req, res) => {
    if (isScanning) return res.status(429).json({ error: "Scan already in progress" });

    try {
      isScanning = true;
      // Start scan for 10 seconds then return results
      execFile('bluetoothctl', ['--timeout', '10', 'scan', 'on'], { timeout: 13000 }, async () => {
        isScanning = false;

        const config = await readAppConfig();
        const savedAddresses = (config.bluetoothDevices || []).map((d: any) => d.address);

        // Even if timeout error happens, list discovered devices
        execFile('bluetoothctl', ['devices'], { timeout: 3000 }, (err, stdout) => {
          if (err) return res.status(500).json({ error: "Failed to scan Bluetooth devices" });

          const lines = stdout.split('\n').filter(l => l.startsWith('Device '));
          const devices = lines.map(line => {
            const parts = line.split(' ');
            const address = parts[1];
            const name = parts.slice(2).join(' ');
            return { address, name, paired: false, connected: false };
          });

          const filteredDevices = devices.map(d => ({
            ...d,
            paired: savedAddresses.includes(d.address)
          }));

          res.json({ devices: filteredDevices });
        });
      });
    } catch {
      isScanning = false;
      res.status(500).json({ error: "Bluetooth scan error" });
    }
  });

  app.post("/api/bluetooth/set-audio-output", async (req, res) => {
    const rawSinkId = req.body?.sinkId;
    const sinkId = rawSinkId !== undefined && rawSinkId !== null ? String(rawSinkId).trim() : '';
    if (!sinkId || !/^\d+$/.test(sinkId)) {
      return res.status(400).json({ error: "Invalid or missing audio sink ID" });
    }

    btDeviceInfoCache.clear();
    const rawSinks = await getRawAudioSinks();
    const chosen = rawSinks.find((s) => s.id === sinkId);
    if (chosen && !chosen.isEq) {
      eqLastPhysicalSinkId = chosen.id;
      eqLastPhysicalSinkName = chosen.name;
    }

    if (eqSettings.enabled) {
      await scheduleApplyEqualizer({ forceRestart: true });
      return res.json({ success: true, output: `Output routed through equalizer to ${chosen?.name || sinkId}` });
    }

    execFile('wpctl', ['set-default', sinkId], { env: getAudioEnv(), timeout: 3000 }, (error, stdout, stderr) => {
      if (error) {
        return res.status(500).json({ error: "Failed to set audio output", details: stderr || stdout });
      }
      res.json({ success: true, output: stdout });
    });
  });

  const runBluetoothCtl = (args: string[], timeoutMs = 15000): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile('bluetoothctl', args, { timeout: timeoutMs }, (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || stdout || err.message || 'bluetoothctl failed').trim()));
        else resolve(stdout);
      });
    });

  app.post("/api/bluetooth/:action", async (req, res) => {
    const { action } = req.params;
    const address = String(req.body?.address || "").trim();
    const rawName = typeof req.body?.name === 'string' ? req.body.name : '';
    if (!address || !isValidBtMac(address)) {
      return res.status(400).json({ error: "Invalid or missing Bluetooth device address" });
    }

    btDeviceInfoCache.delete(address);

    if (action === 'rename') {
      const safeAlias = rawName.replace(/[\r\n"\\]/g, ' ').trim().slice(0, 64) || 'Unknown device';
      try {
        await new Promise<void>((resolve, reject) => {
          const proc = spawn('bluetoothctl');
          let errOut = '';
          proc.stderr?.on('data', (d) => { errOut += d.toString(); });
          proc.on('error', reject);
          proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(errOut || `bluetoothctl exited with code ${code}`));
          });
          proc.stdin.write(`alias ${address} "${safeAlias}"\nquit\n`);
          proc.stdin.end();
        });

        btAliasCache.delete(address);
        const config = await readAppConfig();
        const devices = [...(config.bluetoothDevices || [])];
        const devIndex = devices.findIndex((d: any) => d.address === address);
        if (devIndex !== -1) {
          devices[devIndex] = { ...devices[devIndex], name: safeAlias };
          await writeAppConfig({ ...config, bluetoothDevices: devices });
        }
        return res.json({ success: true, output: `Device renamed to ${safeAlias}` });
      } catch (err) {
        console.error("Error updating config for bluetooth rename:", err);
        return res.status(500).json({ error: "Failed to rename device" });
      }
    }

    try {
      let stdout = '';
      switch (action) {
        case 'pair':
          await runBluetoothCtl(['pair', address], 20000);
          await runBluetoothCtl(['trust', address], 10000);
          stdout = await runBluetoothCtl(['connect', address], 15000);
          break;
        case 'connect':
          stdout = await runBluetoothCtl(['connect', address], 15000);
          break;
        case 'disconnect':
          stdout = await runBluetoothCtl(['disconnect', address], 10000);
          break;
        case 'remove':
          stdout = await runBluetoothCtl(['remove', address], 10000);
          break;
        default:
          return res.status(400).json({ error: "Invalid action" });
      }

      try {
        const config = await readAppConfig();
        let devices = [...(config.bluetoothDevices || [])];
        const safeName = rawName.trim() || 'Unknown device';

        if (action === 'pair') {
          if (!devices.some((d: any) => d.address === address)) {
            devices.push({ address, name: safeName });
          }
        } else if (action === 'remove') {
          devices = devices.filter((d: any) => d.address !== address);
        }

        await writeAppConfig({ ...config, bluetoothDevices: devices });
      } catch (err) {
        console.error("Error updating config for bluetooth devices:", err);
      }

      res.json({ success: true, output: stdout });
    } catch (error: any) {
      const msg = error?.message || String(error);
      console.error(`BT Action ${action} failed:`, msg);
      return res.status(500).json({ error: `Action ${action} failed: ${msg}` });
    }
  });

  app.get("/api/bluetooth/events", (_req, res) => {
    res.json({ events: btEvents });
  });

  // Never let unmatched /api/* requests fall through to the SPA HTML fallback
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found" });
  });

  const httpServer = http.createServer(app);

  // Vite middleware for development
  const isHmrDisabled = process.env.DISABLE_HMR === "true";
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      plugins: isHmrDisabled
        ? [
            {
              name: "nasberry-disable-vite-client-ws",
              enforce: "post",
              transform(code, id) {
                if (id.includes("vite/dist/client/client.mjs")) {
                  return code.replace(
                    /let wsTransport = createWebSocketModuleRunnerTransport\([\s\S]*?pingInterval:\s*hmrTimeout\s*\}\);/,
                    "let wsTransport = { async connect() {}, async disconnect() {}, send() {} }; /* DISABLE_HMR=true */"
                  );
                }
              },
            },
          ]
        : [],
      server: {
        middlewareMode: true,
        ws: isHmrDisabled ? false : undefined,
        hmr: isHmrDisabled
          ? false
          : { server: httpServer, path: "/vite-hmr" },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // =========================================================================
  // WebSocket Server for Real-Time State Sync & Sleep Timer (/ws)
  // Uses noServer + explicit upgrade routing so it never aborts Vite HMR (/vite-hmr)
  // =========================================================================
  const wss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    try {
      const pathname = new URL(
        req.url || "/",
        `http://${req.headers.host || "localhost"}`
      ).pathname;
      if (pathname === "/ws") {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req);
        });
      } else if (process.env.NODE_ENV === "production" || isHmrDisabled) {
        socket.destroy();
      }
      // Otherwise let Vite's hmrServerWsListener handle /vite-hmr
    } catch {
      socket.destroy();
    }
  });

  let lastFullStateStr = "";
  let lastSentFields: Record<string, string> = {};
  let idleStartTime: number | null = null;
  let idleTimerLoggedActive = false;
  let prevActiveDeviceName = "Dummy Output";
  let prevActiveBtAddress: string | null = null;
  let isBroadcasting = false;
  let lastIdleBackgroundPollAt = 0;
  let lastEqHealthCheckAt = 0;
  let lastSpotifyStatus = "Stopped";

  const pollSpotifyState = async () => {
    const fallback = { isActive: false, isPlaying: false, title: "", artist: "", album: "", artUrl: "", position: 0, duration: 0, isShuffle: false, repeatState: 0 };
    const now = Date.now();
    if (now < spotifyInactiveUntil) {
      return fallback;
    }
    try {
      const audioEnv = getAudioEnv();
      const spotifyStatusStdout = await new Promise<string>((resolve, reject) => {
        execFile('playerctl', ['-p', 'spotifyd', 'status'], { env: audioEnv, timeout: 2000 }, (err, stdout) => {
          if (err) reject(err);
          else resolve(stdout || "");
        });
      });

      const status = spotifyStatusStdout.trim();
      if (status === "Stopped" || status === "") {
        lastSpotifyStatus = "Stopped";
        spotifyInactiveUntil = now + 3000;
        spotifyStaticCache.dirty = true;
        return fallback;
      }

      const posStdout = await new Promise<string>((resolve) => {
        execFile('playerctl', ['-p', 'spotifyd', 'position'], { env: audioEnv, timeout: 2000 }, (_err, stdout) => resolve(stdout || ""));
      });
      const position = posStdout ? (parseFloat(posStdout.trim()) || 0) : 0;

      const needsStaticRefresh =
        spotifyStaticCache.dirty ||
        status !== lastSpotifyStatus ||
        now - spotifyStaticCache.fetchedAt >= 5000;

      lastSpotifyStatus = status;

      if (needsStaticRefresh) {
        const formatStr = "{{title}}|||{{artist}}|||{{album}}|||{{mpris:artUrl}}|||{{mpris:length}}";
        const [metaStdout, shuffleStdout, loopStdout] = await Promise.all([
          new Promise<string>((resolve) => execFile('playerctl', ['-p', 'spotifyd', 'metadata', '-f', formatStr], { env: audioEnv, timeout: 2000 }, (_e, out) => resolve(out || ""))),
          new Promise<string>((resolve) => execFile('playerctl', ['-p', 'spotifyd', 'shuffle'], { env: audioEnv, timeout: 2000 }, (_e, out) => resolve(out || ""))),
          new Promise<string>((resolve) => execFile('playerctl', ['-p', 'spotifyd', 'loop'], { env: audioEnv, timeout: 2000 }, (_e, out) => resolve(out || "")))
        ]);
        const parts = metaStdout.trim().split("|||");
        const [title, artist, album, artUrl, lengthStr] = parts;
        const duration = lengthStr ? (parseInt(lengthStr, 10) / 1000000) : 0;
        const isShuffle = shuffleStdout.trim().toLowerCase() === "on";
        const loopStatus = loopStdout.trim().toLowerCase();
        const repeatState = loopStatus === "track" ? 2 : loopStatus === "playlist" ? 1 : 0;

        spotifyStaticCache = {
          title: title || "",
          artist: artist || "",
          album: album || "",
          artUrl: artUrl || "",
          duration: Number.isFinite(duration) ? duration : 0,
          isShuffle,
          repeatState,
          fetchedAt: now,
          dirty: false,
        };
      }

      return {
        isActive: true,
        isPlaying: status === "Playing",
        title: spotifyStaticCache.title,
        artist: spotifyStaticCache.artist,
        album: spotifyStaticCache.album,
        artUrl: spotifyStaticCache.artUrl,
        position,
        duration: spotifyStaticCache.duration,
        isShuffle: spotifyStaticCache.isShuffle,
        repeatState: spotifyStaticCache.repeatState,
      };
    } catch {
      lastSpotifyStatus = "Stopped";
      spotifyInactiveUntil = now + 3000;
      return fallback;
    }
  };

  const broadcastState = async (forceClientCheck = false) => {
    if (isBroadcasting) return;

    const hasClients = wss.clients.size > 0;
    const now = Date.now();
    // When no browser tab is open, poll system audio/sleep timer every 5s instead of 1s
    if (!hasClients && !forceClientCheck && now - lastIdleBackgroundPollAt < 5000) {
      return;
    }
    if (!hasClients) {
      lastIdleBackgroundPollAt = now;
    }

    isBroadcasting = true;
    try {
      const config = await readAppConfig();

      // Fetch MPC status
      const mpcStatus = await new Promise<string>((resolve) => {
        execFile('mpc', ['status'], { timeout: 2000 }, (_err, stdout) => resolve(stdout || ""));
      });

      // Fetch MPC playlist only when dirty, track/queue header changed, or 15s elapsed (and skip when no clients connected)
      let mpcPlaylist = cachedMpcPlaylist;
      if (hasClients) {
        const trackKey = mpcStatus.split('\n').slice(0, 2).join('\n');
        const playlistExpired = now - lastMpcPlaylistFetchAt >= 15000;
        if (mpcPlaylistDirty || trackKey !== cachedMpcTrackKey || playlistExpired) {
          mpcPlaylist = await new Promise<string>((resolve) => {
            execFile('mpc', ['playlist'], { timeout: 3000 }, (_err, stdout) => resolve(stdout || ""));
          });
          cachedMpcPlaylist = mpcPlaylist;
          cachedMpcTrackKey = trackKey;
          lastMpcPlaylistFetchAt = now;
          mpcPlaylistDirty = false;
        }
      }

      // Fetch Noise status
      const noiseStatus = { isPlaying: !!noiseProcess, color: currentNoiseColor, modulation: isNoiseModulated };

      // Fetch Active BT Device (uses cached bluetoothctl info)
      const activeDevice = await fetchActiveDeviceData(config);

      // Reset idle timer & rescan AVRCP / re-route PipeWire EQ whenever active output changes
      if (prevActiveDeviceName !== activeDevice.name) {
        idleStartTime = null;
        idleTimerLoggedActive = false;
        setTimeout(() => scanAvrcpInputDevices(), 600);
      }

      // Detect BT device connection / change and apply per-device profile
      const currBtAddress =
        activeDevice?.connected && !activeDevice?.isSystem && activeDevice?.address
          ? String(activeDevice.address).toUpperCase()
          : null;
      let profileAppliedEq = false;
      if (currBtAddress && currBtAddress !== prevActiveBtAddress) {
        const matchedProfile = btProfiles[currBtAddress];
        if (matchedProfile) {
          const applied = await applyBtDeviceProfile(matchedProfile, activeDevice.name || currBtAddress);
          profileAppliedEq = applied.appliedEq;
        }
      }

      // Pause playback if Bluetooth device disconnected
      if (prevActiveDeviceName !== "Dummy Output" && activeDevice.name === "Dummy Output") {
        console.log(`[Bluetooth] Device "${prevActiveDeviceName}" disconnected (output switched to Dummy Output). Pausing playback.`);
        pushBtEvent(`[Bluetooth] Device "${prevActiveDeviceName}" disconnected – pausing playback.`, 'info');
        execFile('mpc', ['pause'], () => {});
        execFile('playerctl', ['-p', 'spotifyd', 'pause'], { env: getAudioEnv() }, () => {});
        if (ytStatus.isPlaying || ytProcess) {
          recordCurrentYtProgress(true);
          sendMpvCommand(["set_property", "pause", true]);
          ytStatus.isPlaying = false;
          syncYtMprisProperties();
        }
        stopNoise();
        if (eqSettings.enabled) {
          eqLastPhysicalSinkId = null;
          eqLastPhysicalSinkName = null;
          scheduleApplyEqualizer({ forceRestart: true });
        }
      } else if (prevActiveDeviceName === "Dummy Output" && activeDevice.name !== "Dummy Output") {
        console.log(`[Bluetooth] Audio device connected: ${activeDevice.name}`);
        pushBtEvent(`[Bluetooth] Audio device connected: ${activeDevice.name}`, 'success');
        if (eqSettings.enabled && !profileAppliedEq) {
          scheduleApplyEqualizer({ forceRestart: true });
        }
      } else if (eqSettings.enabled && eqRuntimeStatus.backend === 'pipewire' && eqProcess && now - lastEqHealthCheckAt >= 10000) {
        lastEqHealthCheckAt = now;
        const [rawSinksCheck, defaultMetaCheck] = await Promise.all([
          getRawAudioSinks(),
          inspectDefaultAudioSink(),
        ]);
        const eqSinkEntry = rawSinksCheck.find((s) => s.isEq);
        const eqIsDefault = Boolean(eqSinkEntry?.isDefault || defaultMetaCheck?.isEq);
        if (!eqIsDefault && Date.now() - lastEqDefaultRepairAt > 5000) {
          lastEqDefaultRepairAt = Date.now();
          scheduleApplyEqualizer({ forceRestart: false });
        }
      }
      prevActiveDeviceName = activeDevice.name;
      prevActiveBtAddress = currBtAddress;

      // Check Spotify playback (needed both for UI and background sleep timer)
      const isBtSpeakerConnected = Boolean(activeDevice?.connected && !activeDevice.isSystem && activeDevice.address);
      const sleepTimerMinutes = config.musicSleepTimer || 0;
      let spotifyStatus = { isActive: false, isPlaying: false, title: "", artist: "", album: "", artUrl: "", position: 0, duration: 0, isShuffle: false, repeatState: 0 };
      if (hasClients || (isBtSpeakerConnected && sleepTimerMinutes > 0)) {
        spotifyStatus = await pollSpotifyState();
      }

      // Idle Timer & Mini-Player Activity Logic
      const isMpcPlaying = mpcStatus.includes("[playing]");
      const mpcHasTrack = isMpcPlaying || mpcStatus.includes("[paused]");
      const isNoisePlaying = noiseStatus.isPlaying;
      const isSpotifyPlaying = spotifyStatus.isPlaying;
      const isYtPlaying = ytStatus.isPlaying;

      if (!mpcHasTrack) {
        lastMpcActiveAt = 0;
        if (lastActiveMediaSource === 'mpc') lastActiveMediaSource = null;
      } else if (isMpcPlaying) {
        lastMpcActiveAt = now;
        lastActiveMediaSource = 'mpc';
      }

      if (!ytStatus.isActive) {
        lastYtActiveAt = 0;
        if (lastActiveMediaSource === 'youtube') lastActiveMediaSource = null;
      } else if (isYtPlaying) {
        lastYtActiveAt = now;
        lastActiveMediaSource = 'youtube';
      }

      if (!spotifyStatus.isActive) {
        lastSpotifyActiveAt = 0;
        if (lastActiveMediaSource === 'spotify') lastActiveMediaSource = null;
      } else if (isSpotifyPlaying) {
        lastSpotifyActiveAt = now;
        lastActiveMediaSource = 'spotify';
      }

      if (isNoisePlaying) {
        lastActiveMediaSource = 'noise';
      }

      const rawTimeoutMinutes = Number(config.miniPlayerTimeoutMinutes);
      const timeoutMinutes = Number.isFinite(rawTimeoutMinutes) && rawTimeoutMinutes >= 0
        ? rawTimeoutMinutes
        : DEFAULT_MINIPLAYER_PAUSED_MINUTES;
      const miniPlayerTtlMs = timeoutMinutes === 0 ? Infinity : timeoutMinutes * 60 * 1000;

      const miniPlayerActivity = {
        lastSource: lastActiveMediaSource,
        mpcPausedFresh: mpcHasTrack && lastMpcActiveAt > 0 && now - lastMpcActiveAt < miniPlayerTtlMs,
        ytPausedFresh: ytStatus.isActive && lastYtActiveAt > 0 && now - lastYtActiveAt < miniPlayerTtlMs,
        spotifyPausedFresh: spotifyStatus.isActive && lastSpotifyActiveAt > 0 && now - lastSpotifyActiveAt < miniPlayerTtlMs,
      };

      const activeSource = isMpcPlaying
        ? 'MPC'
        : isNoisePlaying
        ? 'Noise'
        : isSpotifyPlaying
        ? 'Spotify'
        : isYtPlaying
        ? 'YouTube'
        : null;

      if (activeSource || !isBtSpeakerConnected || sleepTimerMinutes <= 0) {
        if (idleTimerLoggedActive && activeSource) {
          console.log(`[SleepTimer] Countdown cancelled – active playback (${activeSource})`);
          pushBtEvent(`[SleepTimer] Countdown cancelled – playing ${activeSource}.`, 'info');
        }
        idleStartTime = null;
        idleTimerLoggedActive = false;
      } else {
        if (idleStartTime === null) {
          idleStartTime = Date.now();
          idleTimerLoggedActive = true;
          console.log(`[SleepTimer] Starting idle countdown (${sleepTimerMinutes} min) for ${activeDevice.name}`);
          pushBtEvent(`[SleepTimer] Starting sleep countdown (${sleepTimerMinutes} min) for ${activeDevice.name}.`, 'info');
        } else {
          const idleDurationSeconds = (Date.now() - idleStartTime) / 1000;
          if (idleDurationSeconds >= sleepTimerMinutes * 60) {
            console.log(`[SleepTimer] Auto-sleep: Disconnecting Bluetooth device ${activeDevice.name} after ${sleepTimerMinutes} min idle`);
            pushBtEvent(`[Bluetooth] Auto-sleep: disconnecting ${activeDevice.name} after ${sleepTimerMinutes} min idle.`, 'info');
            if (activeDevice.address && isValidBtMac(activeDevice.address)) {
              execFile('bluetoothctl', ['disconnect', activeDevice.address], () => {});
            }
            idleStartTime = null; // Reset to prevent continuous disconnect attempts
            idleTimerLoggedActive = false;
          }
        }
      }

      // Record MPC long-audio progress before broadcasting
      await recordCurrentMpcProgress(mpcStatus, false, false);

      // Skip volume & WS serialization when no browser client is connected
      if (!hasClients) {
        return;
      }

      // Fetch System Volume (from physical sink even if virtual EQ sink is active)
      let systemVolume = 50;
      const volTarget = await getVolumeSinkTarget();
      const volFraction = await getSinkVolumeFraction(volTarget);
      if (volFraction !== null) {
        lastKnownPhysicalVol = volFraction;
        systemVolume = Math.round(volFraction * 100);
      }

      const fullState: Record<string, any> = {
        mpcStatus,
        mpcPlaylist,
        mpcProgress: mpcProgressMap,
        noiseStatus,
        activeDevice,
        systemVolume,
        spotifyStatus,
        ytStatus,
        ytQueue,
        ytCurrentIndex,
        ytProgress: ytProgressMap,
        miniPlayerActivity,
        lastBtEvent,
        btEvents
      };

      const deltaState: Record<string, any> = { type: 'state_update' };
      let hasAnyChange = false;

      for (const [key, value] of Object.entries(fullState)) {
        const serialized = JSON.stringify(value);
        if (lastSentFields[key] !== serialized) {
          lastSentFields[key] = serialized;
          deltaState[key] = value;
          hasAnyChange = true;
        }
      }

      if (hasAnyChange) {
        lastFullStateStr = JSON.stringify({ type: 'state_update', ...fullState });
        const deltaStr = JSON.stringify(deltaState);
        wss.clients.forEach((client) => {
          if (client.readyState === 1) { // WebSocket.OPEN
            client.send(deltaStr);
          }
        });
      }
    } catch (e) {
      console.error("WebSocket broadcast error:", e);
    } finally {
      isBroadcasting = false;
    }
  };

  // Poll state every 1 second when active (5s throttle when no WS clients connected)
  setInterval(() => { broadcastState(false); }, 1000);

  wss.on('connection', (ws) => {
    // Send initial full state snapshot immediately upon connection
    if (lastFullStateStr) {
      ws.send(lastFullStateStr);
    } else {
      broadcastState(true);
    }
  });

  const handleGracefulShutdown = () => {
    recordCurrentYtProgress(true, true);
    if (lastMpcTrackedState && !isMpcTrackFinished(lastMpcTrackedState.position, lastMpcTrackedState.duration) && lastMpcTrackedState.position >= MPC_PROGRESS_MIN_POS) {
      const prev = mpcProgressMap[lastMpcTrackedState.file];
      mpcProgressMap[lastMpcTrackedState.file] = {
        path: lastMpcTrackedState.file,
        title: prev?.title || lastMpcCurrentInfo?.title || path.basename(lastMpcTrackedState.file),
        position: lastMpcTrackedState.position,
        duration: lastMpcTrackedState.duration,
        updatedAt: new Date().toISOString(),
      };
      writeMpcProgressMapNow(true);
    }
    if (eqProcess) {
      try { eqProcess.kill('SIGTERM'); } catch {}
      eqProcess = null;
    }
    if (eqLastPhysicalSinkId && /^\d+$/.test(String(eqLastPhysicalSinkId))) {
      try {
        execFileSync('wpctl', ['set-default', String(eqLastPhysicalSinkId)], { env: getAudioEnv(), stdio: 'ignore' });
      } catch {}
    }
    for (const stream of avrcpInputStreams.values()) {
      try { stream.destroy(); } catch {}
    }
    avrcpInputStreams.clear();
    process.exit(0);
  };
  process.once('SIGINT', handleGracefulShutdown);
  process.once('SIGTERM', handleGracefulShutdown);
}

startServer();
