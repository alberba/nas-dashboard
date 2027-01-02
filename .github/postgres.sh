#!/usr/bin/env bash
# PostgreSQL for the tests, with the binaries of the official image but without
# Docker: pulling and unpacking the image took longer than many tests.
#   postgres.sh fetch DIR   copies the binaries to DIR (Actions caches it)
#   postgres.sh start DIR   starts it on port 5432 with disposable data
set -euo pipefail
dir=$2
case $1 in
  fetch)
    mkdir -p "$dir"
    # Debian, like production. Without llvmjit, which brings all of LLVM; glibc is
    # the one of the machine.
    docker run --rm -i --entrypoint bash postgres:18-bookworm -s <<'IMAGE' | tar -x -C "$dir"
      set -euo pipefail
      cd /
      mkdir -p /tmp/libs
      find usr/lib/postgresql/18 -type f \( -name '*.so' -o -path '*/bin/*' \) ! -name 'llvmjit*' \
        -exec ldd {} + 2>/dev/null | awk '$2 == "=>" && $3 ~ /^\// { print $3 }' | sort -u \
        | grep -vE '/(libc|libm|libdl|librt|libpthread|libresolv|ld-linux[^/]*)\.so' \
        | xargs -I{} cp -L {} /tmp/libs/
      tar -c --exclude='*llvmjit*' --exclude='*/bitcode' usr/lib/postgresql/18 usr/share/postgresql \
        -C /tmp libs
IMAGE
    ;;
  start)
    # Only for these programs: the ones of the machine keep their own libraries.
    pg() { LD_LIBRARY_PATH=$dir/libs "$dir/usr/lib/postgresql/18/bin/$1" "${@:2}"; }
    data=$(mktemp -d /dev/shm/postgres.XXXXXX)
    export TZ=UTC # As in the container.
    # Nothing waits for the disk: the data dies with the machine.
    pg initdb -D "$data" -U hub --auth=trust --encoding=UTF8 --locale=en_US.utf8 --no-sync >/dev/null
    pg pg_ctl -D "$data" -l "$data/log" -w start -o "-p ${PGPORT:-5432} -h 127.0.0.1 -k $data \
      -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=300" \
      >/dev/null || { cat "$data/log" >&2; exit 1; }
    pg createdb -h 127.0.0.1 -p "${PGPORT:-5432}" -U hub hub
    echo "$data"
    ;;
esac
