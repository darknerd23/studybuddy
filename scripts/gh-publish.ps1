# 把 StudyBuddy 发布到 GitHub Releases（用设备流拿到的 token）
# 依赖：C:\Users\Administrator\Tools\MinGit\cmd\git.exe
param(
  [string]$TokenFile = 'C:\Users\Administrator\Tools\gh-token.txt',
  [string]$RepoName = 'studybuddy',
  [string]$Version = '0.10.2'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$token = (Get-Content $TokenFile -Raw).Trim()
if (-not $token) { throw 'token 为空' }

$gitDir = 'C:\Users\Administrator\Tools\MinGit\cmd'
$git = Join-Path $gitDir 'git.exe'
$root = 'C:\Users\Administrator\Documents\Trae-CN\default\StudyBuddy'
Set-Location $root

$H = @{ Authorization = "Bearer $token"; Accept = 'application/vnd.github+json'; 'User-Agent' = 'studybuddy-publish' }

# 1. 当前账号
$me = Invoke-RestMethod -Uri 'https://api.github.com/user' -Headers $H -TimeoutSec 60
$login = $me.login
Write-Output "登录账号：$login"

# 2. 建仓库（已存在则复用）
$repoFull = "$login/$RepoName"
$exists = $true
try {
  Invoke-RestMethod -Uri "https://api.github.com/repos/$repoFull" -Headers $H -TimeoutSec 60 | Out-Null
} catch {
  $exists = $false
}
if (-not $exists) {
  $body = @{
    name        = $RepoName
    description = 'StudyBuddy 学习助手：全年龄段（小学→研究生）本地学习软件，学—记—练—测闭环'
    private     = $false
    has_issues  = $true
    has_wiki    = $false
  } | ConvertTo-Json
  $repo = Invoke-RestMethod -Uri 'https://api.github.com/user/repos' -Method Post -Headers $H -ContentType 'application/json' -Body $body -TimeoutSec 60
  Write-Output "已创建仓库：$($repo.html_url)"
} else {
  Write-Output "仓库已存在：https://github.com/$repoFull"
}

# 3. 推送源码（token 走 extraheader，不写进 .git/config）
& $git branch -M main
& $git remote remove origin 2>$null
& $git remote add origin "https://github.com/$repoFull.git"
$b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("x-access-token:$token"))
& $git -c "http.extraheader=AUTHORIZATION: basic $b64" push -u origin main --force
if ($LASTEXITCODE -ne 0) { throw "git push 失败" }

# 4. 打标签
& $git tag -f "v$Version"
& $git -c "http.extraheader=AUTHORIZATION: basic $b64" push -f origin "v$Version"
if ($LASTEXITCODE -ne 0) { throw "git push tag 失败" }

# 5. 创建 Release
$notesFile = Join-Path $root 'release\RELEASE_NOTES.md'
$notes = if (Test-Path $notesFile) { Get-Content $notesFile -Raw } else { "StudyBuddy $Version" }
$relBody = @{
  tag_name         = "v$Version"
  target_commitish = 'main'
  name             = "StudyBuddy $Version"
  body             = $notes
  draft            = $false
  prerelease       = $false
} | ConvertTo-Json -Depth 4

$rel = $null
try {
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$repoFull/releases/tags/v$Version" -Headers $H -TimeoutSec 60
  Write-Output "Release 已存在，改用更新：$($rel.html_url)"
} catch {
  $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$repoFull/releases" -Method Post -Headers $H -ContentType 'application/json' -Body $relBody -TimeoutSec 120
  Write-Output "已创建 Release：$($rel.html_url)"
}

# 6. 上传产物
$assets = @(
  'release\StudyBuddy-0.10.2-x64-setup.exe',
  'release\StudyBuddy-0.10.2-portable-x64.zip',
  'release\latest.yml',
  'release\SHA256SUMS.txt'
)
foreach ($a in $assets) {
  if (-not (Test-Path $a)) { Write-Output "跳过（不存在）：$a"; continue }
  $name = Split-Path $a -Leaf
  $bytes = [IO.File]::ReadAllBytes((Resolve-Path $a))
  $up = "https://uploads.github.com/repos/$repoFull/releases/$($rel.id)/assets?name=$([uri]::EscapeDataString($name))"
  try {
    $done = Invoke-RestMethod -Uri $up -Method Post -Headers $H -ContentType 'application/octet-stream' -Body $bytes -TimeoutSec 900
    Write-Output "已上传：$name ($([math]::Round($done.size/1MB,1)) MB)"
  } catch {
    Write-Output "上传失败（可能已存在同名资产）：$name — $($_.Exception.Message)"
  }
}

# 7. 汇总
$final = Invoke-RestMethod -Uri "https://api.github.com/repos/$repoFull/releases/tags/v$Version" -Headers $H -TimeoutSec 60
Write-Output "RELEASE_URL=$($final.html_url)"
$final.assets | ForEach-Object { Write-Output ("  - " + $_.name + "  " + [math]::Round($_.size/1MB,1) + " MB  " + $_.browser_download_url) }
