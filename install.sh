#!/bin/sh
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")/mods/workstreams" && pwd -P)
app_home=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mods_dir=$app_home/mods
dest=$mods_dir/workstreams

mkdir -p -- "$mods_dir"
if [ -L "$dest" ]; then
  if [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" != "$source_dir" ]; then
    printf 'Refusing to replace a different link: %s\n' "$dest" >&2
    exit 1
  fi
  rm -- "$dest"
elif [ -e "$dest" ]; then
  if [ "$(CDPATH= cd -- "$dest" 2>/dev/null && pwd -P || :)" = "$source_dir" ]; then
    printf 'Already installed: %s\n' "$dest"
    exit 0
  fi
  if [ ! -f "$dest/.workstreams-source" ] || [ "$(cat "$dest/.workstreams-source")" != "$source_dir" ]; then
    printf 'Refusing to replace an existing folder: %s\n' "$dest" >&2
    exit 1
  fi
fi
mkdir -p -- "$dest"
rsync -a --delete --exclude=/.workstreams-source --exclude=/gpui-kit.d.ts --exclude=/herdr.d.ts --exclude=/jsconfig.json "$source_dir/" "$dest/"
printf '%s\n' "$source_dir" > "$dest/.workstreams-source"
printf 'Installed copy: %s (from %s)\n' "$dest" "$source_dir"
