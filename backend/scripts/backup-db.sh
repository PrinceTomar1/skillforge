#!/bin/sh
# Dumps the database named by DATABASE_URL to a compressed file that
# pg_restore can load, e.g. before a risky migration or once a week.
#
#   DATABASE_URL='postgresql://...' ./scripts/backup-db.sh [output-dir]
#
# Restore into an empty database that has the vector extension:
#   psql "$TARGET_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector;'
#   pg_restore --no-owner --no-privileges -d "$TARGET_URL" skillforge-<date>.dump
#
# pg_dump must be at least as new as the server (Neon runs Postgres 17). The
# dump holds users' emails and password hashes: keep it out of git and off
# anything public.
set -eu

if [ -z "${DATABASE_URL:-}" ]; then
  echo "Set DATABASE_URL to the database to back up." >&2
  exit 1
fi

out_dir="${1:-.}"
mkdir -p "$out_dir"
file="$out_dir/skillforge-$(date -u +%Y%m%d-%H%M%S).dump"

pg_dump --format=custom --no-owner --no-privileges --file="$file" "$DATABASE_URL"
echo "Wrote $file ($(du -h "$file" | cut -f1))"
