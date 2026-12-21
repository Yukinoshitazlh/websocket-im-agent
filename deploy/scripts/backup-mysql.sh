#!/usr/bin/env bash
# ============================================================================
# PulseIM MySQL 每日自动压缩备份脚本（保留最近 14 天）
# 定时任务示例（root crontab -e）：0 3 * * * /usr/local/sbin/pulseim-backup-mysql.sh >> /var/backups/pulseim/backup.log 2>&1
# ============================================================================
set -euo pipefail
umask 077

ENV_FILE="/etc/pulseim/pulseim.env"
BACKUP_DIR="/var/backups/pulseim"
KEEP_DAYS=14

# 安全解析所需键值，严禁直接 source /etc/pulseim/pulseim.env 执行任意 Shell 代码
read_env_val() {
  local key="$1"
  local default_val="${2:-}"
  if [ -f "${ENV_FILE}" ]; then
    local line
    line="$(grep -E "^${key}=" "${ENV_FILE}" | tail -n 1 || true)"
    if [ -n "${line}" ]; then
      local val="${line#*=}"
      val="${val%$'\r'}"
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      printf '%s' "${val}"
      return 0
    fi
  fi
  printf '%s' "${default_val}"
}

MYSQL_HOST="$(read_env_val MYSQL_HOST 127.0.0.1)"
MYSQL_PORT="$(read_env_val MYSQL_PORT 3306)"
MYSQL_USER="$(read_env_val MYSQL_USER pulseim)"
MYSQL_DATABASE="$(read_env_val MYSQL_DATABASE im_agent_chat)"
MYSQL_PASSWORD="$(read_env_val MYSQL_PASSWORD '')"

if [ -z "${MYSQL_PASSWORD}" ]; then
  echo "错误：MYSQL_PASSWORD 未设置" >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="${BACKUP_DIR}/${MYSQL_DATABASE}-${TIMESTAMP}.sql.gz"
TMP_FILE="${OUT_FILE}.tmp"
DEFAULTS_FILE="$(mktemp)"

cleanup() {
  rm -f -- "${DEFAULTS_FILE}" "${TMP_FILE}"
}
trap cleanup EXIT

chmod 600 "${DEFAULTS_FILE}"
cat > "${DEFAULTS_FILE}" <<EOF
[client]
host=${MYSQL_HOST}
port=${MYSQL_PORT}
user=${MYSQL_USER}
password=${MYSQL_PASSWORD}
EOF

mysqldump \
  --defaults-extra-file="${DEFAULTS_FILE}" \
  --default-character-set=utf8mb4 \
  --single-transaction \
  --quick \
  --hex-blob \
  --routines \
  --triggers \
  "${MYSQL_DATABASE}" | gzip -9 > "${TMP_FILE}"

mv -f -- "${TMP_FILE}" "${OUT_FILE}"
chmod 600 "${OUT_FILE}"
find "${BACKUP_DIR}" -type f -name '*.sql.gz' -mtime +"${KEEP_DAYS}" -delete

echo "[$(date '+%F %T')] MySQL 备份完成: ${OUT_FILE} ($(du -h "${OUT_FILE}" | cut -f1))"
