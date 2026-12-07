#!/usr/bin/env bash
# Back up a stopped gateway and its exact image, or restore into a fresh local volume.
set -euo pipefail
umask 077
die() { echo "$*" >&2; exit 1; }
usage='Usage: data-volume.sh backup STOPPED_CONTAINER NEW_DIRECTORY | restore BACKUP_DIRECTORY NEW_VOLUME'
[[ $# == 3 ]] || die "$usage"
checksum() {
  if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi
}
case "$1" in
  backup)
    container=$2
    dest=$3
    state=$(docker inspect -f '{{.State.Status}}' "$container")
    [[ $state == exited || $state == created ]] || die 'Stop the gateway before backup.'
    volume=$(docker inspect -f '{{range .Mounts}}{{if and (eq .Destination "/app/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$container")
    [[ -n $volume ]] || die 'Expected a named volume mounted at /app/data.'
    writers=$(docker ps -q --filter "volume=$volume")
    [[ -z $writers ]] || die 'A running container still has the source volume mounted.'
    image=$(docker inspect -f '{{.Image}}' "$container")
    docker image inspect "$image" >/dev/null
    mkdir -m 700 -- "$dest" || die 'Choose a new backup directory.'
    # SHA256SUMS is the completion marker. A failed backup can be inspected and discarded.
    cd -- "$dest"
    printf '%s\n' "$image" > image-id
    docker image inspect -f '{{.Os}}/{{.Architecture}}' "$image" > platform
    docker run --rm --network none --user 0 --entrypoint tar \
      --mount "type=volume,source=$volume,target=/snapshot,readonly" "$image" -C /snapshot -czf - . > volume.tar.gz
    docker image save "$image" | gzip -1 > image.tar.gz
    checksum image-id platform image.tar.gz volume.tar.gz > SHA256SUMS.partial
    mv SHA256SUMS.partial SHA256SUMS
    echo "Backup complete ($volume, $(cat platform))."
    ;;
  restore)
    cd -- "$2"
    volume=$3
    [[ $volume =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || die 'Choose a new named volume.'
    checksum -c SHA256SUMS
    image=$(cat image-id)
    [[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || die 'Invalid saved image ID.'
    if ! docker image inspect "$image" >/dev/null 2>&1; then docker image load -i image.tar.gz; fi
    docker image inspect "$image" >/dev/null
    if docker volume inspect "$volume" >/dev/null 2>&1; then die 'Destination volume already exists.'; fi
    owner=$(openssl rand -hex 16)
    docker volume create --label "blurt.restore=$owner" "$volume" >/dev/null
    actual=$(docker volume inspect -f '{{index .Labels "blurt.restore"}}' "$volume")
    [[ $actual == "$owner" ]] || die 'Another process created this volume.'
    if ! docker run --rm -i --network none --user 0 --entrypoint tar \
      --mount "type=volume,source=$volume,target=/restore,volume-nocopy" "$image" -C /restore -xzpf - < volume.tar.gz; then
      docker volume rm "$volume" >/dev/null
      die 'Restore failed.'
    fi
    echo "Restored $volume. Saved image: $image ($(cat platform))."
    ;;
  *) die "$usage";;
esac
