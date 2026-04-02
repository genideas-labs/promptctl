# promptctl — Prompt Registry & Regression Engine

소스 코드에 하드코딩된 LLM 프롬프트를 추출하여 버전 관리하고,
리그레션 테스트와 튜닝을 가능하게 하는 CLI 도구.

## Problem

AI 프로젝트에서 프롬프트는 소스 코드 곳곳에 하드코딩되어 있다.
프롬프트를 수정하면 어디가 영향받는지 모르고, 품질이 올랐는지 내렸는지 측정할 수 없다.
프롬프트가 코드처럼 버전 관리되고, 테스트되고, 튜닝되어야 한다.

## Core Features

### 1. Scan — 소스 코드에서 프롬프트 추출

```bash
promptctl scan ./my-project       # 프로젝트 스캔
promptctl scan ./my-project --lang python   # 언어 지정
```

- Python: f-string, triple-quote, `system=`, `prompt=` 패턴 감지
- TypeScript/JavaScript: template literal, string constant 패턴 감지
- 발견된 프롬프트마다 고유 ID 부여 (P-001, P-002, ...)
- 출처 기록: 파일 경로, 라인 번호, 함수명
- 변수 슬롯 자동 감지 (`{variable}`, `${variable}`, `{{variable}}`)
- 결과를 `.promptctl/catalog.json`에 저장

### 2. Registry — 프롬프트 카탈로그 관리

```bash
promptctl list                    # 등록된 프롬프트 목록
promptctl show P-003              # 프롬프트 상세 (내용 + 히스토리)
promptctl edit P-003              # 프롬프트 수정 → 새 버전 자동 생성
promptctl diff P-003              # 현재 버전 vs 이전 버전 diff
promptctl tag P-003 "production"  # 태그 관리
```

- 각 프롬프트: ID, name, version, source (file:line), template text, variables
- 버전 히스토리: v1 → v2 → v3 (변경사항 + 변경 이유 기록)
- 태그: production, staging, experimental, deprecated
- `.promptctl/` 디렉토리에 JSON으로 저장 (git으로 버전 관리 가능)

### 3. Test — 프롬프트 리그레션 테스트

```bash
promptctl test P-003              # 단일 프롬프트 테스트
promptctl test --all              # 전체 리그레션
promptctl test --tag production   # production 태그만
```

- 고정 입력(fixture): `.promptctl/fixtures/P-003.json`에 테스트 케이스 정의
- 각 fixture: input variables + expected output snapshot
- 테스트 결과: PASS (snapshot 일치) / DRIFT (변경 감지) / FAIL (에러)
- `--update-snapshot` 플래그로 새 baseline 저장

### 4. Report — 프롬프트 건강 보고서

```bash
promptctl report                  # 전체 현황 보고서
promptctl report --format json    # JSON 출력
```

- 등록된 프롬프트 수, 버전별 분포
- 최근 변경된 프롬프트
- 테스트 커버리지 (fixture 있는 비율)
- 소스 코드와의 동기화 상태 (코드가 변경되었는데 카탈로그는 그대로인 경우 감지)

## Technical Requirements

- TypeScript + Bun runtime
- CLI: commander.js
- 터미널 출력: chalk + cli-table3
- 파일 I/O: Bun native (Bun.file, Bun.write)
- 테스트: vitest
- 패키지 구조: `src/` 디렉토리
- JSON schema for catalog, fixtures

## Commands Summary

```
promptctl scan <path> [--lang <language>]     # 소스에서 프롬프트 추출
promptctl list [--tag <tag>]                  # 카탈로그 목록
promptctl show <id>                           # 프롬프트 상세
promptctl edit <id>                           # 프롬프트 수정 (에디터 오픈)
promptctl diff <id>                           # 버전 diff
promptctl tag <id> <tag>                      # 태그 추가
promptctl test [<id>] [--all] [--tag <tag>]   # 리그레션 테스트
promptctl report [--format json|text]         # 건강 보고서
```

## Storage Structure

```
.promptctl/
├── catalog.json         # 프롬프트 레지스트리 (ID, source, current version)
├── prompts/
│   ├── P-001.json       # 프롬프트 내용 + 버전 히스토리
│   ├── P-002.json
│   └── ...
├── fixtures/
│   ├── P-001.json       # 테스트 입력 + 기대 출력
│   └── ...
└── snapshots/
    ├── P-001.snap.json  # 테스트 출력 스냅샷
    └── ...
```
