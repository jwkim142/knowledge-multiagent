# 로컬 실행 스크립트 (시스템 Python 사용)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "의존성 확인/설치..." -ForegroundColor Cyan
python -m pip install --quiet --disable-pip-version-check -r requirements.txt

# 선택: 의미 기반(신경망) 임베딩. 설치돼 있지 않으면 내장 TF-IDF 로 자동 대체.
python -c "import sentence_transformers" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "sentence-transformers 미설치 -> TF-IDF 임베딩 사용 (의미 기반 원하면: pip install sentence-transformers)" -ForegroundColor Yellow
}

$env:PYTHONPATH = $PSScriptRoot
$hostAddr = if ($env:HOST) { $env:HOST } else { "127.0.0.1" }
$port = if ($env:PORT) { $env:PORT } else { "8000" }

Write-Host "http://$hostAddr`:$port" -ForegroundColor Green
python -m uvicorn backend.main:app --host $hostAddr --port $port --reload
