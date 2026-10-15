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

# Exactly one build call. A failure is surfaced to the operator; there is no retry.
docker build -t "$image" .
