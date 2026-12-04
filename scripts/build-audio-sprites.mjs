#!/usr/bin/env node
/**
 * Offline British English (en-GB) Pronunciation Generator & FFmpeg Audio Sprite Packer
 * for Signal-Breaker SG4 (Multi-Pack M3: Bridge + P0 + P1 + P2).
 *
 * Pipeline:
 *   1. Reads all vocabulary packs dynamically from `public/data/manifest.json`
 *      (`p0-bridge` -> `bridge-01..02`, `p0-core` -> `p0-01..05`,
 *       `p1-distinction` -> `p1-01..06`, `p2-polish` -> `p2-01..04`).
 *   2. Synthesizes missing/changed headwords with Microsoft Neural British English
 *      (`en-GB-SoniaNeural` by default via Python `edge-tts`) — strictly en-GB only,
 *      with bounded concurrency, exponential backoff retry, and content-addressed raw cache.
 *   3. Trims leading/trailing silence without clipping plosive closures/tails,
 *      normalizes loudness consistently (-16.0 dB mean, -1.5 dB peak ceiling),
 *      and caches normalized 24 kHz mono PCM WAV clips in `.cache/audio-clips/<id>.wav`.
 *   4. Packs up to 100 clips per sprite into 48 kbps CBR 24 kHz mono MP3 sprites with exact
 *      0.15 s silence gaps at `public/assets/audio/sprites/<prefix>-XX.mp3`, reusing
 *      existing valid sprites (e.g., `p0-01..05.mp3`) byte-for-byte when unchanged.
 *   5. Writes `public/data/audio-manifest.json` and runs full ffprobe verification.
 *
 * Usage:
 *   node scripts/build-audio-sprites.mjs
 *   node scripts/build-audio-sprites.mjs --verify-only
 *   node scripts/build-audio-sprites.mjs --force
 *   node scripts/build-audio-sprites.mjs --voice en-GB-SoniaNeural --concurrency 7
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DATA_MANIFEST_PATH = path.join(ROOT, 'public', 'data', 'manifest.json');
const AUDIO_MANIFEST_PATH = path.join(ROOT, 'public', 'data', 'audio-manifest.json');
const SPRITES_DIR = path.join(ROOT, 'public', 'assets', 'audio', 'sprites');
const CACHE_DIR = path.join(ROOT, '.cache', 'audio-clips');
const RAW_DIR = path.join(CACHE_DIR, 'raw');
const CACHE_META_PATH = path.join(CACHE_DIR, 'cache-meta.json');

const PIPELINE_VERSION = 1;
const SAMPLE_RATE = 24000;
const CHANNELS = 1;
const MP3_BITRATE = '48k';
const WORDS_PER_SPRITE = 100;
const LEAD_SILENCE_SEC = 0.05; // 1200 samples
const GAP_SILENCE_SEC = 0.15; // 3600 samples
const DUR_PAD_SEC = 0.04; // padded inside the 0.15 s silence gap
const MIN_CLIP_DUR_SEC = 0.25;
const WARN_TOTAL_BYTES = 15 * 1024 * 1024;
const MAX_BYTES_PER_ITEM = 8 * 1024; // ~8 KiB/word hard safety ceiling (~17 MiB for 2,150 words)
const MIN_HARD_TOTAL_BYTES = 16 * 1024 * 1024;
const DEFAULT_VOICE = 'en-GB-SoniaNeural';
const DEFAULT_CONCURRENCY = 7;

const PACK_PREFIX_BY_ID = {
  'p0-bridge': 'bridge',
  'p0-core': 'p0',
  'p1-distinction': 'p1',
  'p2-polish': 'p2',
};

const PACK_PREFIX_BY_TIER = {
  Bridge: 'bridge',
  P0: 'p0',
  P1: 'p1',
  P2: 'p2',
};

function parseArgs(argv) {
  const opts = {
    voice: DEFAULT_VOICE,
    concurrency: DEFAULT_CONCURRENCY,
    force: false,
    verifyOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--verify-only') {
      opts.verifyOnly = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--voice' && argv[i + 1]) {
      opts.voice = argv[++i];
    } else if (arg === '--concurrency' && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n >= 1 && n <= 16) opts.concurrency = n;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/build-audio-sprites.mjs [--verify-only] [--force] [--voice en-GB-SoniaNeural] [--concurrency 7]',
      );
      process.exit(0);
    }
  }
  if (!/^en-GB-/i.test(opts.voice)) {
    throw new Error(
      `Refusing non-British voice "${opts.voice}". Voice MUST be en-GB-* (never US English).`,
    );
  }
  return opts;
}

function round3(n) {
  return Number(n.toFixed(3));
}

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function hash8(str) {
  return crypto.createHash('sha1').update(str).digest('hex').slice(0, 8);
}

function runCommand(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function assertTooling(verifyOnly) {
  try {
    const encoders = runCommand('ffmpeg', ['-hide_banner', '-encoders']);
    if (!encoders.includes('libmp3lame')) {
      throw new Error('FFmpeg is installed but lacks libmp3lame MP3 encoder.');
    }
  } catch (err) {
    throw new Error(`FFmpeg check failed: ${err.message}`);
  }

  try {
    runCommand('ffprobe', ['-version']);
  } catch (err) {
    throw new Error(`ffprobe check failed: ${err.message}`);
  }

  if (!verifyOnly) {
    try {
      runCommand('python', ['-c', 'import edge_tts; print(edge_tts.__version__)']);
    } catch (err) {
      throw new Error(
        `Python edge-tts check failed (install via: python -m pip install --user edge-tts): ${err.message}`,
      );
    }
  }
}

function resolvePackFile(fileRef) {
  const cleaned = String(fileRef).replace(/^\.\//, '');
  const fromPublic = path.join(ROOT, 'public', cleaned);
  if (fs.existsSync(fromPublic)) return fromPublic;
  const fromData = path.join(ROOT, 'public', 'data', cleaned);
  if (fs.existsSync(fromData)) return fromData;
  return fromPublic;
}

function getSpritePrefix(pack) {
  if (PACK_PREFIX_BY_ID[pack.id]) return PACK_PREFIX_BY_ID[pack.id];
  if (PACK_PREFIX_BY_TIER[pack.tier]) return PACK_PREFIX_BY_TIER[pack.tier];
  return String(pack.id || pack.tier)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Load all vocabulary packs listed in `public/data/manifest.json` in order.
 */
function loadPacksFromManifest() {
  if (!fs.existsSync(DATA_MANIFEST_PATH)) {
    throw new Error(`Missing data manifest: ${DATA_MANIFEST_PATH}`);
  }
  const dataManifest = JSON.parse(fs.readFileSync(DATA_MANIFEST_PATH, 'utf8'));
  if (!Array.isArray(dataManifest.packs) || dataManifest.packs.length === 0) {
    throw new Error('public/data/manifest.json must contain a non-empty packs array');
  }

  const seenIds = new Set();
  const packs = [];
  const allItems = [];

  for (const packEntry of dataManifest.packs) {
    const filePath = resolvePackFile(packEntry.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing pack file "${packEntry.file}" resolved to ${filePath}`);
    }
    const items = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error(`Pack "${packEntry.id}" (${filePath}) must be a non-empty array`);
    }
    if (Number.isFinite(packEntry.count) && items.length !== packEntry.count) {
      throw new Error(
        `Pack "${packEntry.id}" count mismatch: manifest says ${packEntry.count}, file has ${items.length}`,
      );
    }

    for (const item of items) {
      if (!item || typeof item.id !== 'string' || !item.id.trim()) {
        throw new Error(`Pack "${packEntry.id}" contains an item with missing id`);
      }
      if (seenIds.has(item.id)) {
        throw new Error(`Duplicate item id across packs: "${item.id}" (in pack "${packEntry.id}")`);
      }
      seenIds.add(item.id);
      allItems.push(item);
    }

    packs.push({
      id: packEntry.id,
      tier: packEntry.tier,
      prefix: getSpritePrefix(packEntry),
      file: packEntry.file,
      filePath,
      items,
    });
  }

  return { packs, allItems };
}

function ffprobeJson(filePath) {
  const out = runCommand('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration,bit_rate,size,format_name',
    '-show_entries',
    'stream=codec_name,sample_rate,channels,duration_ts,start_time',
    '-of',
    'json',
    filePath,
  ]);
  return JSON.parse(out);
}

function probeWavSamples(wavPath) {
  const info = ffprobeJson(wavPath);
  const stream = info.streams?.[0];
  if (!stream) throw new Error(`No audio stream in ${wavPath}`);
  const sr = Number(stream.sample_rate);
  const ch = Number(stream.channels);
  const dur = Number(info.format?.duration);
  if (sr !== SAMPLE_RATE || ch !== CHANNELS || !Number.isFinite(dur) || dur <= 0) {
    throw new Error(`Invalid WAV format in ${wavPath}: sr=${sr}, ch=${ch}, dur=${dur}`);
  }
  const ts = Number(stream.duration_ts);
  const samples = Number.isFinite(ts) && ts > 0 ? ts : Math.round(dur * SAMPLE_RATE);
  return { samples, duration: samples / SAMPLE_RATE };
}

function sanitizeSpokenText(headword) {
  // Keep headword authentic; only strip trailing parenthetical POS hints if ever present
  return String(headword)
    .replace(/\s*\((?:v|n|adj|adv|phr|pv|conj)\.?\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeFileId(id) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`Unsafe item ID for cache filename: "${id}"`);
  }
  return id;
}

function loadJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function loadCacheMeta() {
  const raw = loadJsonIfExists(CACHE_META_PATH);
  return raw && typeof raw === 'object' ? raw : {};
}

function saveCacheMeta(meta) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmpPath = `${CACHE_META_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, CACHE_META_PATH);
}

function ensureSilenceWav(filePath, durationSec) {
  const expectedSamples = Math.round(durationSec * SAMPLE_RATE);
  if (fs.existsSync(filePath)) {
    try {
      const probed = probeWavSamples(filePath);
      if (probed.samples === expectedSamples) return probed.samples;
    } catch {
      // regenerate below
    }
  }
  const tmpPath = filePath.replace(/\.wav$/i, '.tmp.wav');
  runCommand('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=${SAMPLE_RATE}:cl=mono`,
    '-t',
    durationSec.toFixed(6),
    '-ac',
    String(CHANNELS),
    '-ar',
    String(SAMPLE_RATE),
    '-c:a',
    'pcm_s16le',
    tmpPath,
  ]);
  fs.renameSync(tmpPath, filePath);
  const probed = probeWavSamples(filePath);
  if (probed.samples !== expectedSamples) {
    throw new Error(
      `Silence WAV sample mismatch for ${filePath}: got ${probed.samples}, expected ${expectedSamples}`,
    );
  }
  return probed.samples;
}

/**
 * Synthesize missing raw MP3s in parallel using Python edge-tts (en-GB Neural).
 * Uses bounded concurrency + jittered exponential backoff for transient rate limits.
 */
async function synthesizeBatch(jobs, voice, concurrency) {
  if (jobs.length === 0) return;

  fs.mkdirSync(RAW_DIR, { recursive: true });

  const pyScript = `
import asyncio, json, os, random, sys
import edge_tts

if sys.platform == 'win32':
    try:
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    except Exception:
        pass

payload = json.loads(sys.stdin.read())
jobs = payload['jobs']
voice = payload['voice']
concurrency = int(payload['concurrency'])
total = len(jobs)
done_count = 0

async def synth_one(sem, job):
    global done_count
    item_id = job['id']
    text = job['text']
    out_path = job['outPath']
    tmp_path = out_path + '.tmp'
    max_attempts = 6
    async with sem:
        for attempt in range(1, max_attempts + 1):
            try:
                comm = edge_tts.Communicate(text, voice)
                await comm.save(tmp_path)
                size = os.path.getsize(tmp_path) if os.path.exists(tmp_path) else 0
                if size < 512:
                    raise RuntimeError(f'Empty or truncated TTS output ({size} bytes)')
                os.replace(tmp_path, out_path)
                done_count += 1
                if done_count % 50 == 0 or done_count == total:
                    print(f'[tts] {done_count}/{total} synthesized (latest: {item_id} = "{text}")', flush=True)
                return
            except Exception as exc:
                try:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
                except OSError:
                    pass
                if attempt == max_attempts:
                    raise RuntimeError(f'Failed TTS for {item_id} ("{text}") after {max_attempts} attempts: {exc}')
                msg = str(exc)
                base_wait = 1.6 if ('429' in msg or '503' in msg or 'Timeout' in msg) else 0.7
                delay = min(15.0, base_wait * (1.7 ** (attempt - 1)) + random.uniform(0.1, 0.6))
                await asyncio.sleep(delay)

async def main():
    sem = asyncio.Semaphore(concurrency)
    tasks = [synth_one(sem, job) for job in jobs]
    await asyncio.gather(*tasks)

asyncio.run(main())
`;

  const payload = JSON.stringify({ jobs, voice, concurrency });

  await new Promise((resolve, reject) => {
    const child = spawn('python', ['-u', '-c', pyScript], {
      windowsHide: true,
      stdio: ['pipe', 'inherit', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Python edge-tts worker failed (exit ${code}):\n${stderr}`));
    });
    child.stdin.write(payload);
    child.stdin.end();
  });
}

function spawnCapture(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

async function probeWavSamplesAsync(wavPath) {
  const res = await spawnCapture('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-show_entries',
    'stream=sample_rate,channels,duration_ts',
    '-of',
    'json',
    wavPath,
  ]);
  if (res.status !== 0) {
    throw new Error(`ffprobe failed on ${wavPath}: ${res.stderr}`);
  }
  const info = JSON.parse(res.stdout);
  const stream = info.streams?.[0];
  if (!stream) throw new Error(`No audio stream in ${wavPath}`);
  const sr = Number(stream.sample_rate);
  const ch = Number(stream.channels);
  const dur = Number(info.format?.duration);
  if (sr !== SAMPLE_RATE || ch !== CHANNELS || !Number.isFinite(dur) || dur <= 0) {
    throw new Error(`Invalid WAV format in ${wavPath}: sr=${sr}, ch=${ch}, dur=${dur}`);
  }
  const ts = Number(stream.duration_ts);
  const samples = Number.isFinite(ts) && ts > 0 ? ts : Math.round(dur * SAMPLE_RATE);
  return { samples, duration: samples / SAMPLE_RATE };
}

async function measureTrimmedVolumeAsync(rawMp3Path, trimFilter) {
  const res = await spawnCapture('ffmpeg', [
    '-hide_banner',
    '-i',
    rawMp3Path,
    '-af',
    `${trimFilter},volumedetect`,
    '-f',
    'null',
    '-',
  ]);
  if (res.status !== 0) {
    throw new Error(`ffmpeg volumedetect failed on ${rawMp3Path}: ${res.stderr}`);
  }
  const meanMatch = res.stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const maxMatch = res.stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!meanMatch || !maxMatch) {
    throw new Error(`Could not parse volumedetect stats for ${rawMp3Path}`);
  }
  return {
    meanDb: Number.parseFloat(meanMatch[1]),
    maxDb: Number.parseFloat(maxMatch[1]),
  };
}

/**
 * Trim leading/trailing silence (never touching internal plosive closures or multi-word spaces)
 * and apply peak-safe RMS loudness normalization into a 24 kHz mono PCM WAV.
 */
async function normalizeClipToWavAsync(rawMp3Path, outWavPath) {
  const attempts = [
    // Primary: crisp -50 dB edge trim with 25 ms lead-in & 40 ms tail cushion
    'silenceremove=start_periods=1:start_duration=0:start_threshold=-50dB:start_silence=0.025,areverse,silenceremove=start_periods=1:start_duration=0:start_threshold=-50dB:start_silence=0.04,areverse',
    // Fallback for ultra-quiet/short words: gentler -58 dB trim with wider cushions
    'silenceremove=start_periods=1:start_duration=0:start_threshold=-58dB:start_silence=0.04,areverse,silenceremove=start_periods=1:start_duration=0:start_threshold=-58dB:start_silence=0.06,areverse',
  ];

  const tmpWav = outWavPath.replace(/\.wav$/i, '.tmp.wav');

  for (let i = 0; i < attempts.length; i += 1) {
    const trimFilter = attempts[i];
    const { meanDb, maxDb } = await measureTrimmedVolumeAsync(rawMp3Path, trimFilter);

    // Target consistent -16.0 dB RMS loudness, strictly capped at -1.5 dB peak to avoid MP3 clipping
    const targetMean = -16.0;
    const maxPeak = -1.5;
    let gainDb = Math.min(targetMean - meanDb, maxPeak - maxDb);
    gainDb = Math.max(-6.0, Math.min(12.0, gainDb));

    const res = await spawnCapture('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      rawMp3Path,
      '-af',
      `${trimFilter},volume=${gainDb.toFixed(2)}dB,aresample=${SAMPLE_RATE}`,
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      '-c:a',
      'pcm_s16le',
      tmpWav,
    ]);
    if (res.status !== 0) {
      throw new Error(`ffmpeg normalize failed for ${rawMp3Path}: ${res.stderr}`);
    }

    const probed = await probeWavSamplesAsync(tmpWav);
    if (probed.duration >= MIN_CLIP_DUR_SEC - DUR_PAD_SEC || i === attempts.length - 1) {
      fs.renameSync(tmpWav, outWavPath);
      return probed;
    }
  }
  throw new Error(`Unexpected normalization failure for ${rawMp3Path}`);
}

async function normalizeWithPool(tasks, cacheMeta, voice, poolSize = 8) {
  let nextIdx = 0;
  let completed = 0;
  const results = new Array(tasks.length);

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      const t = tasks[idx];
      const probed = await normalizeClipToWavAsync(t.rawMp3Path, t.wavPath);
      results[idx] = probed;
      cacheMeta[t.id] = {
        headword: t.headword,
        voice,
        pipelineVersion: PIPELINE_VERSION,
        samples: probed.samples,
        duration: round3(probed.duration),
      };
      completed += 1;
      if (completed % 100 === 0) {
        saveCacheMeta(cacheMeta);
      }
      if (completed % 50 === 0 || completed === tasks.length) {
        console.log(`[norm] ${completed}/${tasks.length} clips normalized`);
      }
    }
  }

  const workers = Array.from({ length: Math.min(poolSize, tasks.length) }, () => worker());
  await Promise.all(workers);
  saveCacheMeta(cacheMeta);
  return results;
}

function escapeConcatPath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/'/g, "'\\''");
}

function computeChunkLayout(spriteId, chunkEntries, leadSamples, gapSamples) {
  let cursorSamples = leadSamples;
  const clipOffsets = [];
  for (const entry of chunkEntries) {
    const startSec = round3(cursorSamples / SAMPLE_RATE);
    const rawDurSec = entry.samples / SAMPLE_RATE;
    const durSec = round3(Math.max(MIN_CLIP_DUR_SEC, rawDurSec + DUR_PAD_SEC));
    clipOffsets.push({
      id: entry.id,
      headword: entry.headword,
      sprite: spriteId,
      start: startSec,
      dur: durSec,
      rawDur: round3(rawDurSec),
    });
    cursorSamples += entry.samples + gapSamples;
  }
  return { clipOffsets, expectedDuration: cursorSamples / SAMPLE_RATE };
}

function canReuseExistingSprite(
  spriteId,
  relUrl,
  outMp3Path,
  chunkEntries,
  clipOffsets,
  existingManifest,
  force,
) {
  if (force || !existingManifest || !fs.existsSync(outMp3Path)) return null;
  if (!chunkEntries.every((e) => e.cacheHit)) return null;
  if (existingManifest.sprites?.[spriteId] !== relUrl) return null;

  const prevCount = Object.values(existingManifest.clips || {}).filter(
    (c) => c && c.sprite === spriteId,
  ).length;
  if (prevCount !== clipOffsets.length) return null;

  for (const c of clipOffsets) {
    const prev = existingManifest.clips?.[c.id];
    if (
      !prev ||
      prev.sprite !== spriteId ||
      prev.start !== c.start ||
      prev.dur !== c.dur
    ) {
      return null;
    }
  }

  try {
    const info = ffprobeJson(outMp3Path);
    const stream = info.streams?.[0];
    const duration = Number(info.format?.duration);
    const last = clipOffsets[clipOffsets.length - 1];
    if (
      stream &&
      stream.codec_name === 'mp3' &&
      Number(stream.sample_rate) === SAMPLE_RATE &&
      Number(stream.channels) === CHANNELS &&
      Number.isFinite(duration) &&
      last &&
      last.start + last.dur <= duration
    ) {
      return {
        duration,
        sizeBytes: fs.statSync(outMp3Path).size,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function packSprite(
  spriteId,
  chunkEntries,
  leadWavPath,
  leadSamples,
  gapWavPath,
  gapSamples,
  existingManifest,
  force,
) {
  const relUrl = `./assets/audio/sprites/${spriteId}.mp3`;
  const outMp3Path = path.join(SPRITES_DIR, `${spriteId}.mp3`);
  const { clipOffsets, expectedDuration } = computeChunkLayout(
    spriteId,
    chunkEntries,
    leadSamples,
    gapSamples,
  );

  const reused = canReuseExistingSprite(
    spriteId,
    relUrl,
    outMp3Path,
    chunkEntries,
    clipOffsets,
    existingManifest,
    force,
  );
  if (reused) {
    return {
      spriteId,
      filePath: outMp3Path,
      relUrl,
      duration: reused.duration,
      expectedDuration,
      sizeBytes: reused.sizeBytes,
      clipOffsets,
      reused: true,
    };
  }

  const concatListPath = path.join(CACHE_DIR, `${spriteId}-concat.txt`);
  const tmpMp3Path = path.join(SPRITES_DIR, `${spriteId}.tmp.mp3`);
  const files = [leadWavPath];
  for (const entry of chunkEntries) {
    files.push(entry.wavPath);
    files.push(gapWavPath);
  }

  const concatText = files.map((f) => `file '${escapeConcatPath(f)}'`).join('\n') + '\n';
  fs.writeFileSync(concatListPath, concatText, 'utf8');

  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatListPath,
      '-ac',
      String(CHANNELS),
      '-ar',
      String(SAMPLE_RATE),
      '-c:a',
      'libmp3lame',
      '-b:a',
      MP3_BITRATE,
      tmpMp3Path,
    ],
    { encoding: 'utf8', windowsHide: true },
  );
  if (res.status !== 0) {
    throw new Error(`FFmpeg sprite encode failed for ${spriteId}: ${res.stderr}`);
  }
  fs.renameSync(tmpMp3Path, outMp3Path);

  const info = ffprobeJson(outMp3Path);
  const spriteDuration = Number(info.format?.duration);
  const sizeBytes = fs.statSync(outMp3Path).size;

  return {
    spriteId,
    filePath: outMp3Path,
    relUrl,
    duration: spriteDuration,
    expectedDuration,
    sizeBytes,
    clipOffsets,
    reused: false,
  };
}

function verifyBuild(packs, allItems) {
  console.log('\n[verify] Verifying audio-manifest.json and all MP3 sprites via ffprobe...');
  if (!fs.existsSync(AUDIO_MANIFEST_PATH)) {
    throw new Error(`Missing manifest: ${AUDIO_MANIFEST_PATH}`);
  }

  const rawManifestText = fs.readFileSync(AUDIO_MANIFEST_PATH, 'utf8');
  if (/https?:\/\/|\/\//i.test(rawManifestText)) {
    throw new Error('audio-manifest.json contains an external URL or protocol-relative link!');
  }

  const manifest = JSON.parse(rawManifestText);
  if (manifest.version !== 1) {
    throw new Error(`audio-manifest.json: expected version 1, got ${manifest.version}`);
  }
  if (!manifest.sprites || typeof manifest.sprites !== 'object') {
    throw new Error('audio-manifest.json: missing sprites object');
  }
  if (!manifest.clips || typeof manifest.clips !== 'object') {
    throw new Error('audio-manifest.json: missing clips object');
  }

  const expectedSpriteIds = [];
  for (const pack of packs) {
    const count = Math.ceil(pack.items.length / WORDS_PER_SPRITE);
    for (let i = 0; i < count; i += 1) {
      expectedSpriteIds.push(`${pack.prefix}-${String(i + 1).padStart(2, '0')}`);
    }
  }

  const spriteIds = Object.keys(manifest.sprites);
  const expectedSet = new Set(expectedSpriteIds);
  const actualSet = new Set(spriteIds);

  if (
    spriteIds.length !== expectedSpriteIds.length ||
    expectedSpriteIds.some((id) => !actualSet.has(id))
  ) {
    throw new Error(
      `Sprite ID mismatch: expected [${expectedSpriteIds.join(', ')}], got [${spriteIds.join(', ')}]`,
    );
  }

  const spriteStats = {};
  let totalBytes = 0;

  for (const spriteId of expectedSpriteIds) {
    const relUrl = manifest.sprites[spriteId];
    if (!relUrl.startsWith('./assets/audio/sprites/') || !relUrl.endsWith('.mp3')) {
      throw new Error(`Unexpected sprite URL for ${spriteId}: ${relUrl}`);
    }
    const absPath = path.join(ROOT, 'public', relUrl.replace(/^\.\//, ''));
    if (!fs.existsSync(absPath)) {
      throw new Error(`Sprite file missing: ${absPath}`);
    }
    const stat = fs.statSync(absPath);
    totalBytes += stat.size;

    const info = ffprobeJson(absPath);
    const stream = info.streams?.[0];
    const duration = Number(info.format?.duration);
    const bitRate = Number(info.format?.bit_rate);

    if (!stream || stream.codec_name !== 'mp3') {
      throw new Error(`${spriteId}: expected codec mp3, got ${stream?.codec_name}`);
    }
    if (Number(stream.sample_rate) !== SAMPLE_RATE) {
      throw new Error(`${spriteId}: expected ${SAMPLE_RATE} Hz, got ${stream.sample_rate}`);
    }
    if (Number(stream.channels) !== CHANNELS) {
      throw new Error(`${spriteId}: expected mono (1 ch), got ${stream.channels}`);
    }
    if (!Number.isFinite(duration) || duration <= 1) {
      throw new Error(`${spriteId}: invalid duration ${duration}`);
    }

    spriteStats[spriteId] = {
      path: absPath,
      sizeBytes: stat.size,
      duration,
      bitRate,
      clips: [],
    };
  }

  const maxTotalBytes = Math.max(MIN_HARD_TOTAL_BYTES, allItems.length * MAX_BYTES_PER_ITEM);
  if (totalBytes >= maxTotalBytes) {
    throw new Error(
      `Total sprite size ${formatBytes(totalBytes)} exceeds ${formatBytes(maxTotalBytes)} hard limit!`,
    );
  }
  if (totalBytes >= WARN_TOTAL_BYTES) {
    console.warn(
      `[warn] Total sprite size ${formatBytes(totalBytes)} is above soft target ${formatBytes(WARN_TOTAL_BYTES)}.`,
    );
  }

  // Verify exact 1:1 coverage across all manifest packs
  const allIdSet = new Set(allItems.map((it) => it.id));
  const manifestClipIds = Object.keys(manifest.clips);
  const missingIds = allItems.filter((it) => !manifest.clips[it.id]).map((it) => it.id);
  const extraIds = manifestClipIds.filter((id) => !allIdSet.has(id));

  if (missingIds.length > 0) {
    throw new Error(
      `Missing ${missingIds.length} item(s) in audio-manifest.json: ${missingIds.slice(0, 5).join(', ')}`,
    );
  }
  if (extraIds.length > 0) {
    throw new Error(
      `Found ${extraIds.length} orphan clip ID(s) in audio-manifest.json: ${extraIds.slice(0, 5).join(', ')}`,
    );
  }

  let minDur = Infinity;
  let maxDur = 0;

  for (const item of allItems) {
    const clip = manifest.clips[item.id];
    const sp = spriteStats[clip.sprite];
    if (!sp) {
      throw new Error(`Clip "${item.id}" references unknown sprite "${clip.sprite}"`);
    }
    if (typeof clip.start !== 'number' || typeof clip.dur !== 'number') {
      throw new Error(`Clip "${item.id}" has non-numeric start/dur`);
    }
    if (clip.start < 0) {
      throw new Error(`Clip "${item.id}" has negative start=${clip.start}`);
    }
    if (clip.dur < MIN_CLIP_DUR_SEC) {
      throw new Error(
        `Clip "${item.id}" dur=${clip.dur}s is below minimum ${MIN_CLIP_DUR_SEC}s`,
      );
    }
    if (clip.start + clip.dur > sp.duration) {
      throw new Error(
        `Clip "${item.id}" out of bounds: start(${clip.start}) + dur(${clip.dur}) = ${(clip.start + clip.dur).toFixed(3)}s > sprite ${clip.sprite} duration ${sp.duration.toFixed(3)}s`,
      );
    }
    minDur = Math.min(minDur, clip.dur);
    maxDur = Math.max(maxDur, clip.dur);
    sp.clips.push({ id: item.id, start: clip.start, dur: clip.dur });
  }

  // Verify non-overlapping chronological clips within every sprite
  for (const [spriteId, sp] of Object.entries(spriteStats)) {
    sp.clips.sort((a, b) => a.start - b.start);
    for (let i = 1; i < sp.clips.length; i += 1) {
      const prev = sp.clips[i - 1];
      const curr = sp.clips[i];
      if (prev.start + prev.dur > curr.start + 0.001) {
        throw new Error(
          `Clip overlap in ${spriteId}: "${prev.id}" ends at ${(prev.start + prev.dur).toFixed(3)}s > "${curr.id}" starts at ${curr.start.toFixed(3)}s`,
        );
      }
    }
  }

  console.log('\n[PASS] Offline en-GB Audio Sprite Verification Summary:');
  for (const spriteId of expectedSpriteIds) {
    const sp = spriteStats[spriteId];
    console.log(
      `  ${(spriteId + '.mp3').padEnd(13)} | ${String(sp.clips.length).padStart(3)} clips | ${sp.duration.toFixed(2).padStart(6)}s | ${formatBytes(sp.sizeBytes).padStart(10)} | ${(sp.bitRate / 1000).toFixed(1)} kbps mono 24 kHz`,
    );
  }
  console.log(
    `  TOTAL: ${expectedSpriteIds.length} sprite(s), ${manifestClipIds.length}/${allItems.length} clips mapped, ${formatBytes(totalBytes)} (${totalBytes.toLocaleString('en-US')} B), clip dur ${minDur.toFixed(3)}s..${maxDur.toFixed(3)}s, 0 external URLs.\n`,
  );

  return { spriteStats, totalBytes, mappedCount: manifestClipIds.length, minDur, maxDur };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const t0 = Date.now();

  assertTooling(opts.verifyOnly);

  const { packs, allItems } = loadPacksFromManifest();

  if (opts.verifyOnly) {
    verifyBuild(packs, allItems);
    return;
  }

  const packDesc = packs.map((p) => `${p.id}:${p.items.length} (${p.prefix}-*)`).join(', ');
  console.log(
    `[audio-builder] Loaded ${allItems.length} items across ${packs.length} pack(s) [${packDesc}] (voice=${opts.voice}, concurrency=${opts.concurrency})`,
  );

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(SPRITES_DIR, { recursive: true });

  const cacheMeta = loadCacheMeta();
  const existingManifest = loadJsonIfExists(AUDIO_MANIFEST_PATH);
  const synthJobs = [];
  const normJobs = [];
  const packClipEntries = new Map();

  for (const pack of packs) {
    const entries = [];
    for (const item of pack.items) {
      const id = safeFileId(item.id);
      const spokenText = sanitizeSpokenText(item.headword);
      if (!spokenText) {
        throw new Error(`Empty headword for item "${id}" in pack "${pack.id}"`);
      }
      const wavPath = path.join(CACHE_DIR, `${id}.wav`);
      const contentHash = hash8(`${opts.voice}|${spokenText}`);
      const hashedRawPath = path.join(RAW_DIR, `${id}.${contentHash}.mp3`);
      const legacyRawPath = path.join(RAW_DIR, `${id}.mp3`);
      const cached = cacheMeta[id];

      const wavCacheValid =
        !opts.force &&
        cached &&
        cached.pipelineVersion === PIPELINE_VERSION &&
        cached.voice === opts.voice &&
        cached.headword === spokenText &&
        Number.isInteger(cached.samples) &&
        cached.samples > 0 &&
        fs.existsSync(wavPath) &&
        fs.statSync(wavPath).size > 1024;

      if (wavCacheValid) {
        entries.push({
          id,
          headword: spokenText,
          wavPath,
          samples: cached.samples,
          cacheHit: true,
        });
      } else {
        // Content-addressed raw MP3 check makes interrupted TTS runs 100% resumable!
        let rawMp3Path = hashedRawPath;
        const hashedExists =
          !opts.force && fs.existsSync(hashedRawPath) && fs.statSync(hashedRawPath).size >= 512;
        const legacyReusable =
          !opts.force &&
          !hashedExists &&
          cached &&
          cached.voice === opts.voice &&
          cached.headword === spokenText &&
          fs.existsSync(legacyRawPath) &&
          fs.statSync(legacyRawPath).size >= 512;

        if (legacyReusable) {
          rawMp3Path = legacyRawPath;
        } else if (!hashedExists) {
          synthJobs.push({ id, text: spokenText, outPath: hashedRawPath });
        }

        normJobs.push({ id, headword: spokenText, rawMp3Path, wavPath });
        entries.push({
          id,
          headword: spokenText,
          wavPath,
          samples: 0,
          cacheHit: false,
        });
      }
    }
    packClipEntries.set(pack.id, entries);
  }

  const wavCacheHits = allItems.length - normJobs.length;
  const rawCacheHits = normJobs.length - synthJobs.length;
  console.log(
    `[cache] ${wavCacheHits} WAV hit(s), ${rawCacheHits} raw MP3 hit(s), ${synthJobs.length} TTS synthesis job(s), ${normJobs.length} WAV normalization job(s)`,
  );

  if (synthJobs.length > 0) {
    await synthesizeBatch(synthJobs, opts.voice, opts.concurrency);
  }

  if (normJobs.length > 0) {
    const normResults = await normalizeWithPool(normJobs, cacheMeta, opts.voice, 8);
    const byId = new Map();
    for (let i = 0; i < normJobs.length; i += 1) {
      byId.set(normJobs[i].id, normResults[i].samples);
    }
    for (const entries of packClipEntries.values()) {
      for (const entry of entries) {
        if (entry.samples === 0) {
          entry.samples = byId.get(entry.id);
        }
      }
    }
  }

  // Generate exact silence padding WAVs in cache
  const leadWavPath = path.join(CACHE_DIR, '_silence_lead.wav');
  const gapWavPath = path.join(CACHE_DIR, '_silence_gap.wav');
  const leadSamples = ensureSilenceWav(leadWavPath, LEAD_SILENCE_SEC);
  const gapSamples = ensureSilenceWav(gapWavPath, GAP_SILENCE_SEC);

  // Pack sprites per pack (up to 100 clips per sprite)
  const manifest = {
    version: 1,
    sprites: {},
    clips: {},
  };

  const activeSpriteFiles = new Set();

  for (const pack of packs) {
    const entries = packClipEntries.get(pack.id);
    const numSprites = Math.ceil(entries.length / WORDS_PER_SPRITE);
    for (let sIdx = 0; sIdx < numSprites; sIdx += 1) {
      const spriteId = `${pack.prefix}-${String(sIdx + 1).padStart(2, '0')}`;
      const chunk = entries.slice(
        sIdx * WORDS_PER_SPRITE,
        (sIdx + 1) * WORDS_PER_SPRITE,
      );
      const packed = packSprite(
        spriteId,
        chunk,
        leadWavPath,
        leadSamples,
        gapWavPath,
        gapSamples,
        existingManifest,
        opts.force,
      );
      activeSpriteFiles.add(`${spriteId}.mp3`);
      manifest.sprites[spriteId] = packed.relUrl;
      for (const c of packed.clipOffsets) {
        manifest.clips[c.id] = {
          sprite: c.sprite,
          start: c.start,
          dur: c.dur,
        };
      }
      const tag = packed.reused ? 'reuse' : 'pack';
      console.log(
        `[${tag}] ${spriteId}.mp3: ${chunk.length} clips, ${packed.duration.toFixed(2)}s (expected ${packed.expectedDuration.toFixed(2)}s), ${formatBytes(packed.sizeBytes)}`,
      );
    }
  }

  // Remove any stale sprites outside current active set
  for (const file of fs.readdirSync(SPRITES_DIR)) {
    if (/^[a-z0-9-]+-\d{2}\.mp3$/i.test(file) && !activeSpriteFiles.has(file)) {
      fs.unlinkSync(path.join(SPRITES_DIR, file));
      console.log(`[clean] Removed stale sprite ${file}`);
    }
  }

  // Atomic write audio-manifest.json
  const tmpManifest = `${AUDIO_MANIFEST_PATH}.tmp`;
  fs.writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpManifest, AUDIO_MANIFEST_PATH);

  // Full ffprobe verification
  verifyBuild(packs, allItems);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`[done] Audio sprite build completed in ${elapsed}s.`);
}

main().catch((err) => {
  console.error(`\n[ERROR] ${err.message}\n`);
  process.exit(1);
});
