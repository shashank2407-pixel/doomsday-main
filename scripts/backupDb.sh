#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./database/backups}"
USB_DIR="${2:-}"
DB_NAME="${DB_NAME:-operation_doomsday}"
STAMP="$(date +%Y%m%d_%H%M%S)"
OUT_FILE="${BACKUP_DIR}/doomsday_${STAMP}.dump"

mkdir -p "$BACKUP_DIR"
pg_dump -Fc "$DB_NAME" > "$OUT_FILE"
echo "Backup written: $OUT_FILE"

if [ -n "$USB_DIR" ] && [ -d "$USB_DIR" ]; then
  cp "$OUT_FILE" "$USB_DIR/"
  echo "Copied to USB: $USB_DIR/"
fi
