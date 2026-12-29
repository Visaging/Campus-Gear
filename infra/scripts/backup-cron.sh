#!/usr/bin/env bash
# Daily offsite database backup for self-hosted / Oracle Cloud VM deployments.
#
# Crontab entry (run as the service user):
#   15 3 * * * bash /opt/idk/infra/scripts/backup-cron.sh >> /var/log/idk-backup.log 2>&1
#
# Loads the repo .env (if present), snapshots data/app.db via scripts/backup.js
# (VACUUM INTO, keeps the last 7 locally), then uploads the snapshot offsite when
# SUPABASE_URL + SUPABASE_SERVICE_KEY or BACKUP_UPLOAD_URL is configured.
set -euo pipefail

cd "$(dirname "$0")/../.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

exec node scripts/backup.js
