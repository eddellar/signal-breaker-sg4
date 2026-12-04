param(
  [int]$StartPort = 4175,
  [int]$EndPort = 4185,
  [string]$AppDir = '',
  [string]$DataDir = '',
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'

# Resolve default portable layout: <root>\app and <root>\userdata
$ScriptRoot = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($AppDir)) {
  $portableApp = Join-Path $ScriptRoot 'app'
  $repoDist = Join-Path (Split-Path $ScriptRoot -Parent) 'dist'
  if (Test-Path (Join-Path $portableApp 'index.html')) {
    $AppDir = $portableApp
  } elseif (Test-Path (Join-Path $repoDist 'index.html')) {
    $AppDir = $repoDist
  } else {
    $AppDir = $portableApp
  }
}
if ([string]::IsNullOrWhiteSpace($DataDir)) {
  $DataDir = Join-Path $ScriptRoot 'userdata'
}

$AppRoot = [System.IO.Path]::GetFullPath($AppDir)
$DataRoot = [System.IO.Path]::GetFullPath($DataDir)
$SaveFile = Join-Path $DataRoot 'save.json'
$SaveBakFile = Join-Path $DataRoot 'save.bak.json'
$SaveTmpFile = Join-Path $DataRoot 'save.json.tmp'
$MaxSaveBytes = 10 * 1024 * 1024
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

if (-not (Test-Path (Join-Path $AppRoot 'index.html'))) {
  Write-Host "[错误] 未找到程序文件：$AppRoot\index.html" -ForegroundColor Red
  Write-Host "请确保完整解压了便携版压缩包，不要直接在压缩包内双击运行。" -ForegroundColor Yellow
  exit 1
}

if (-not (Test-Path $DataRoot)) {
  New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
}

function Test-ExistingSignalBreaker([int]$Port) {
  try {
    $req = [System.Net.HttpWebRequest]::Create("http://localhost:$Port/api/health")
    $req.Method = 'GET'
    $req.Timeout = 800
    $req.ReadWriteTimeout = 800
    $resp = $req.GetResponse()
    try {
      $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
      $body = $reader.ReadToEnd()
      $reader.Close()
      if ($body -match '"app"\s*:\s*"signal-breaker-sg4"') {
        return $true
      }
    } finally {
      $resp.Close()
    }
  } catch {
    return $false
  }
  return $false
}

# If default port already runs Signal-Breaker SG4, open browser directly instead of spawning duplicate
if (Test-ExistingSignalBreaker -Port $StartPort) {
  $url = "http://localhost:$StartPort/"
  Write-Host "[Signal-Breaker SG4 便携版] 检测到本地服务已在运行：$url" -ForegroundColor Green
  if (-not $NoBrowser) {
    Start-Process $url
  }
  exit 0
}

$MimeTypes = @{
  '.html'  = 'text/html; charset=utf-8'
  '.js'    = 'text/javascript; charset=utf-8'
  '.mjs'   = 'text/javascript; charset=utf-8'
  '.css'   = 'text/css; charset=utf-8'
  '.json'  = 'application/json; charset=utf-8'
  '.mp3'   = 'audio/mpeg'
  '.ogg'   = 'audio/ogg'
  '.wav'   = 'audio/wav'
  '.m4a'   = 'audio/mp4'
  '.woff2' = 'font/woff2'
  '.svg'   = 'image/svg+xml'
  '.png'   = 'image/png'
  '.webp'  = 'image/webp'
  '.ico'   = 'image/x-icon'
  '.txt'   = 'text/plain; charset=utf-8'
  '.md'    = 'text/markdown; charset=utf-8'
}

function Add-CommonHeaders([System.Net.HttpListenerResponse]$Res, [string]$CacheControl) {
  $Res.Headers['Access-Control-Allow-Origin'] = '*'
  $Res.Headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS, HEAD'
  $Res.Headers['Access-Control-Allow-Headers'] = 'Content-Type'
  $Res.Headers['X-Content-Type-Options'] = 'nosniff'
  $Res.Headers['Cache-Control'] = $CacheControl
}

function Send-TextResponse(
  [System.Net.HttpListenerResponse]$Res,
  [int]$StatusCode,
  [string]$ContentType,
  [string]$Body,
  [string]$CacheControl = 'no-store',
  [bool]$HeadOnly = $false
) {
  $bytes = $Utf8NoBom.GetBytes($Body)
  $Res.StatusCode = $StatusCode
  $Res.ContentType = $ContentType
  Add-CommonHeaders -Res $Res -CacheControl $CacheControl
  $Res.ContentLength64 = $bytes.Length
  if (-not $HeadOnly -and $bytes.Length -gt 0) {
    $Res.OutputStream.Write($bytes, 0, $bytes.Length)
  }
  $Res.OutputStream.Close()
}

function Test-ValidJson([string]$JsonText) {
  if ([string]::IsNullOrWhiteSpace($JsonText)) { return $false }
  try {
    $null = $JsonText | ConvertFrom-Json
    return $true
  } catch {
    # PowerShell 5.1 ConvertFrom-Json has a 2 MB JavaScriptSerializer default cap; fallback with 12 MB limit
    try {
      Add-Type -AssemblyName System.Web.Extensions -ErrorAction Stop
      $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
      $ser.MaxJsonLength = 12 * 1024 * 1024
      $null = $ser.DeserializeObject($JsonText)
      return $true
    } catch {
      return $false
    }
  }
}

function Read-BoundedBytes([System.IO.Stream]$Stream, [int]$MaxBytes) {
  $ms = New-Object System.IO.MemoryStream
  try {
    $buf = New-Object byte[] 16384
    $total = 0
    while ($true) {
      $read = $Stream.Read($buf, 0, $buf.Length)
      if ($read -le 0) { break }
      $total += $read
      if ($total -gt $MaxBytes) {
        throw 'PAYLOAD_TOO_LARGE'
      }
      $ms.Write($buf, 0, $read)
    }
    return $ms.ToArray()
  } finally {
    $ms.Dispose()
  }
}

# Bind non-admin HttpListener on localhost (ports 4175..4185)
$Listener = $null
$BoundPort = 0
for ($p = $StartPort; $p -le $EndPort; $p++) {
  $candidate = New-Object System.Net.HttpListener
  $candidate.Prefixes.Add("http://localhost:$p/")
  try {
    $candidate.Start()
    $Listener = $candidate
    $BoundPort = $p
    break
  } catch {
    try { $candidate.Close() } catch {}
  }
}

if (-not $Listener) {
  Write-Host "[错误] 端口 $StartPort-$EndPort 均被占用，无法启动本地服务。" -ForegroundColor Red
  exit 1
}

$BaseUrl = "http://localhost:$BoundPort/"
$AppRootPrefix = if ($AppRoot.EndsWith([System.IO.Path]::DirectorySeparatorChar)) { $AppRoot } else { $AppRoot + [System.IO.Path]::DirectorySeparatorChar }

Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '  Signal-Breaker SG4 便携版（新加坡中四 O-Level 1184 词汇）' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host "  访问地址 : $BaseUrl" -ForegroundColor Green
Write-Host "  本地存档 : $SaveFile" -ForegroundColor Green
Write-Host '  提示     : 学习期间请保持此窗口打开；关闭此窗口即停止服务。' -ForegroundColor Yellow
Write-Host '============================================================' -ForegroundColor Cyan

if (-not $NoBrowser) {
  try {
    Start-Process $BaseUrl
  } catch {
    Write-Host "请手动在浏览器打开：$BaseUrl" -ForegroundColor Yellow
  }
}

try {
  while ($Listener.IsListening) {
    $ctxTask = $Listener.GetContextAsync()
    while (-not $ctxTask.Wait(250)) {
      if (-not $Listener.IsListening) { break }
    }
    if (-not $Listener.IsListening) { break }

    $ctx = $ctxTask.Result
    $req = $ctx.Request
    $res = $ctx.Response

    try {
      $method = $req.HttpMethod.ToUpperInvariant()
      $rawPath = $req.Url.AbsolutePath
      if ([string]::IsNullOrEmpty($rawPath)) { $rawPath = '/' }

      if ($method -eq 'OPTIONS') {
        $res.StatusCode = 204
        Add-CommonHeaders -Res $res -CacheControl 'no-store'
        $res.ContentLength64 = 0
        $res.OutputStream.Close()
        continue
      }

      # ----- API: GET /api/health -----
      if ($rawPath -eq '/api/health' -and ($method -eq 'GET' -or $method -eq 'HEAD')) {
        $json = '{"ok":true,"app":"signal-breaker-sg4","storage":"portable-file","savePath":"userdata/save.json"}'
        Send-TextResponse -Res $res -StatusCode 200 -ContentType 'application/json; charset=utf-8' -Body $json -HeadOnly ($method -eq 'HEAD')
        continue
      }

      # ----- API: GET /api/save -----
      if ($rawPath -eq '/api/save' -and $method -eq 'GET') {
        if (-not (Test-Path $SaveFile)) {
          Send-TextResponse -Res $res -StatusCode 200 -ContentType 'application/json; charset=utf-8' -Body '{"exists":false,"state":null}'
          continue
        }
        $bytes = [System.IO.File]::ReadAllBytes($SaveFile)
        $res.StatusCode = 200
        $res.ContentType = 'application/json; charset=utf-8'
        Add-CommonHeaders -Res $res -CacheControl 'no-store'
        $res.ContentLength64 = $bytes.Length
        if ($bytes.Length -gt 0) {
          $res.OutputStream.Write($bytes, 0, $bytes.Length)
        }
        $res.OutputStream.Close()
        continue
      }

      # ----- API: POST /api/save -----
      if ($rawPath -eq '/api/save' -and $method -eq 'POST') {
        try {
          $bodyBytes = Read-BoundedBytes -Stream $req.InputStream -MaxBytes $MaxSaveBytes
          $bodyStr = [System.Text.Encoding]::UTF8.GetString($bodyBytes)
          if ($bodyStr.Length -gt 0 -and $bodyStr[0] -eq [char]0xFEFF) {
            $bodyStr = $bodyStr.Substring(1)
          }
          if (-not (Test-ValidJson -JsonText $bodyStr)) {
            Send-TextResponse -Res $res -StatusCode 400 -ContentType 'application/json; charset=utf-8' -Body '{"ok":false,"error":"Invalid JSON payload"}'
            continue
          }

          if (-not (Test-Path $DataRoot)) {
            New-Item -ItemType Directory -Path $DataRoot -Force | Out-Null
          }
          [System.IO.File]::WriteAllText($SaveTmpFile, $bodyStr, $Utf8NoBom)
          if (Test-Path $SaveFile) {
            [System.IO.File]::Replace($SaveTmpFile, $SaveFile, $SaveBakFile)
          } else {
            [System.IO.File]::Move($SaveTmpFile, $SaveFile)
          }

          $writtenBytes = $Utf8NoBom.GetByteCount($bodyStr)
          $savedAt = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
          $okJson = "{`"ok`":true,`"bytes`":$writtenBytes,`"savedAt`":`"$savedAt`"}"
          Send-TextResponse -Res $res -StatusCode 200 -ContentType 'application/json; charset=utf-8' -Body $okJson
          continue
        } catch {
          if ($_.Exception.Message -eq 'PAYLOAD_TOO_LARGE') {
            Send-TextResponse -Res $res -StatusCode 413 -ContentType 'application/json; charset=utf-8' -Body '{"ok":false,"error":"Save payload exceeds 10 MiB limit"}'
          } else {
            Send-TextResponse -Res $res -StatusCode 500 -ContentType 'application/json; charset=utf-8' -Body '{"ok":false,"error":"Failed to persist save file"}'
          }
          continue
        }
      }

      if ($rawPath.StartsWith('/api/')) {
        Send-TextResponse -Res $res -StatusCode 404 -ContentType 'application/json; charset=utf-8' -Body '{"ok":false,"error":"API endpoint not found"}'
        continue
      }

      if ($method -ne 'GET' -and $method -ne 'HEAD') {
        Send-TextResponse -Res $res -StatusCode 405 -ContentType 'text/plain; charset=utf-8' -Body 'Method Not Allowed'
        continue
      }

      # ----- Static App Files -----
      $decoded = [System.Uri]::UnescapeDataString($rawPath)
      $rel = if ($decoded -eq '/') { 'index.html' } else { $decoded.TrimStart('/') }
      $relWin = $rel -replace '/', '\'
      $candidatePath = [System.IO.Path]::GetFullPath((Join-Path $AppRoot $relWin))

      if (-not $candidatePath.StartsWith($AppRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        Send-TextResponse -Res $res -StatusCode 403 -ContentType 'text/plain; charset=utf-8' -Body 'Forbidden'
        continue
      }

      if (Test-Path $candidatePath -PathType Container) {
        $candidatePath = Join-Path $candidatePath 'index.html'
      }

      if (-not (Test-Path $candidatePath -PathType Leaf)) {
        Send-TextResponse -Res $res -StatusCode 404 -ContentType 'text/plain; charset=utf-8' -Body 'Not Found'
        continue
      }

      $ext = [System.IO.Path]::GetExtension($candidatePath).ToLowerInvariant()
      $contentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { 'application/octet-stream' }
      $cacheHeader = if ($ext -eq '.html') { 'no-store' } else { 'public, max-age=300' }

      $fileInfo = New-Object System.IO.FileInfo($candidatePath)
      $res.StatusCode = 200
      $res.ContentType = $contentType
      Add-CommonHeaders -Res $res -CacheControl $cacheHeader
      $res.ContentLength64 = $fileInfo.Length

      if ($method -ne 'HEAD' -and $fileInfo.Length -gt 0) {
        $fs = [System.IO.File]::OpenRead($candidatePath)
        try {
          $fs.CopyTo($res.OutputStream)
        } finally {
          $fs.Close()
        }
      }
      $res.OutputStream.Close()
    } catch {
      try {
        $res.StatusCode = 500
        $res.OutputStream.Close()
      } catch {}
    }
  }
} finally {
  if ($Listener) {
    try { $Listener.Stop() } catch {}
    try { $Listener.Close() } catch {}
  }
}
