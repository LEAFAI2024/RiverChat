#!/bin/bash
set -euo pipefail

if [[ ${1:-} == -x ]]; then
  shift
  set -x
fi

if [[ $# -gt 1 ]]; then
  echo 'Expected at most one image tag.' >&2
  exit 2
fi

# A local image build is an explicit operator action, never a startup side effect.
if [[ ${LIBRECHAT_LOCAL_BUILD_APPROVED:-} != 1 ]]; then
  echo 'Local Docker build requires LIBRECHAT_LOCAL_BUILD_APPROVED=1.' >&2
  exit 2
fi

tag=${1:-${LIBRE_CHAT_DOCKER_TAG:-latest}}
if [[ ! $tag =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
  echo 'Invalid local image tag.' >&2
  exit 2
fi

image=${LIBRECHAT_LOCAL_IMAGE:-librechat:$tag}
if [[ ! $image =~ ^[a-z0-9][a-z0-9_.-]*:[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]]; then
  echo 'Expected a simple local image name and tag.' >&2
  exit 2
fi

if [[ -z ${HOME:-} && -z ${LIBRECHAT_BUILD_LOCK_ROOT:-} ]]; then
  echo 'HOME or LIBRECHAT_BUILD_LOCK_ROOT is required for build admission.' >&2
  exit 2
fi

lock_root=${LIBRECHAT_BUILD_LOCK_ROOT:-$HOME/.cache/librechat}
mkdir -p -- "$lock_root"
lock_dir=$lock_root/local-docker-build.lock
if ! mkdir -- "$lock_dir" 2>/dev/null; then
  echo "Local Docker build lock is occupied or cannot be created: $lock_dir" >&2
  exit 2
fi

cleanup() {
  status=$?
  trap - EXIT
  rm -f -- "$lock_dir/owner"
  if ! rmdir -- "$lock_dir"; then
    echo "Local Docker build lock could not be released: $lock_dir" >&2
    if [[ $status -eq 0 ]]; then status=1; fi
  fi
  exit "$status"
}
trap cleanup EXIT

printf 'pid=%s\nimage=%s\nstarted_utc=%s\n' "$$" "$image" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$lock_dir/owner"
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$dir/../.."

revision=$(git rev-parse --verify 'HEAD^{commit}') || {
  echo 'Could not determine the build source revision.' >&2
  exit 2
}
if [[ ! $revision =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Build source revision must be a full Git commit SHA.' >&2
  exit 2
fi

branch=$(git symbolic-ref --quiet --short HEAD) || {
  echo 'A named Git branch is required for a local image build.' >&2
  exit 2
}
if [[ ! $branch =~ ^[A-Za-z0-9._/-]+$ ]] || ! git check-ref-format --branch "$branch" >/dev/null 2>&1; then
  echo 'Build source branch contains unsupported characters.' >&2
  exit 2
fi

if [[ -n $(git status --porcelain=v1 --untracked-files=all) ]]; then
  echo 'Local Docker build requires a clean tracked and untracked source tree.' >&2
  exit 2
fi

build_date=$(date -u +%Y-%m-%dT%H:%M:%SZ) || {
  echo 'Could not determine the UTC build date.' >&2
  exit 2
}
shutdown_source_sha256=$(git show "$revision:packages/api/src/app/shutdown.ts" | sha256sum)
shutdown_source_sha256=${shutdown_source_sha256%% *}
if [[ ! $shutdown_source_sha256 =~ ^[0-9a-f]{64}$ ]]; then
  echo 'Could not determine the cooperative-shutdown source hash.' >&2
  exit 2
fi

printf 'revision=%s\nbranch=%s\nbuild_date=%s\nshutdown_source_sha256=%s\n' \
  "$revision" "$branch" "$build_date" "$shutdown_source_sha256" >> "$lock_dir/owner"

# Exactly one build call. A failure is surfaced to the operator; there is no retry.
docker build \
  --build-arg "BUILD_COMMIT=$revision" \
  --build-arg "BUILD_BRANCH=$branch" \
  --build-arg "BUILD_DATE=$build_date" \
  --build-arg "BUILD_SHUTDOWN_SOURCE_SHA256=$shutdown_source_sha256" \
  -t "$image" .
