#!/usr/bin/env bash
# ============================================================================
# PulseIM v2.0 生产原子发布脚本（版本目录软链接 + 滚动重启 + 健康检查 + 失败自动回滚）
# 用法：sudo bash /opt/pulseim/deploy.sh <release_version> [gateway_nodes]
# 示例：sudo bash /opt/pulseim/deploy.sh 20261126-9bed846 "1"
#       sudo bash /opt/pulseim/deploy.sh v2.0.0 "1 2"   # 双网关依次滚动重启
# ============================================================================
set -euo pipefail

VERSION="${1:?请指定发布版本号，例如 v4.3.2}"
GATEWAY_INSTANCES="${2:-1}"

if ! [[ "${VERSION}" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "非法的 VERSION 参数: ${VERSION}" >&2
  exit 1
fi
if ! [[ "${GATEWAY_INSTANCES}" =~ ^[0-9]+(\ [0-9]+)*$ ]]; then
  echo "非法的 GATEWAY_INSTANCES 参数（仅允许空格分隔的数字编号）: ${GATEWAY_INSTANCES}" >&2
  exit 1
fi

APP_ROOT="/opt/pulseim"
RELEASE_DIR="${APP_ROOT}/releases/${VERSION}"
CURRENT_LINK="${APP_ROOT}/current"
KEEP_RELEASES=5

if [ ! -d "${RELEASE_DIR}" ]; then
  echo "发布目录不存在: ${RELEASE_DIR}" >&2
  exit 1
fi

for jar in im-server.jar im-gateway.jar im-agent.jar; do
  if [ ! -f "${RELEASE_DIR}/${jar}" ]; then
    echo "缺少发布制品: ${RELEASE_DIR}/${jar}" >&2
    exit 1
  fi
done

if [ -f "${RELEASE_DIR}/SHA256SUMS.txt" ]; then
  echo "==> 校验构建制品 SHA-256"
  (cd "${RELEASE_DIR}" && sha256sum -c SHA256SUMS.txt)
fi

PREVIOUS_TARGET=""
if [ -L "${CURRENT_LINK}" ]; then
  PREVIOUS_TARGET="$(readlink -f "${CURRENT_LINK}")"
fi

wait_health() {
  local service_name="$1"
  local url="$2"
  local max_attempts="${3:-30}"
  echo "==> 等待 ${service_name} 健康检查就绪 (${url})..."
  for ((i=1; i<=max_attempts; i++)); do
    local body=""
    body="$(curl -fsS --max-time 3 "${url}" 2>/dev/null || true)"
    if printf '%s' "${body}" | grep -q '"status":"UP"'; then
      echo "✓ ${service_name} 健康检查通过 (${i}/${max_attempts})"
      return 0
    fi
    sleep 2
  done
  echo "✗ ${service_name} 健康检查超时失败！" >&2
  return 1
}

restart_stack() {
  # 注意：在 if 条件中调用函数时 Bash 会禁用 set -e，每一步必须显式 || return 1
  echo "==> [1/3] 重启核心服务 im-server (Flyway 自动检查迁移)"
  systemctl restart im-server || return 1
  wait_health "im-server" "http://127.0.0.1:8080/actuator/health" 45 || return 1

  echo "==> [2/3] 依次滚动重启 Netty 网关节点: ${GATEWAY_INSTANCES}"
  local idx
  for idx in ${GATEWAY_INSTANCES}; do
    local gw_port="8081"
    if [ "${idx}" = "2" ]; then
      gw_port="8089"
    fi
    if [ -f "/etc/pulseim/gateway-${idx}.env" ]; then
      local cfg_port
      cfg_port=$(grep -E '^GATEWAY_HTTP_PORT=' "/etc/pulseim/gateway-${idx}.env" | cut -d'=' -f2 | tr -d '[:space:]' || true)
      if [ -n "${cfg_port}" ]; then
        gw_port="${cfg_port}"
      fi
    fi
    systemctl restart "im-gateway@${idx}" || return 1
    wait_health "im-gateway@${idx}" "http://127.0.0.1:${gw_port}/actuator/health" 30 || return 1
  done

  echo "==> [3/3] 重启 AI Agent Worker im-agent"
  systemctl restart im-agent || return 1
  wait_health "im-agent" "http://127.0.0.1:8082/actuator/health" 30 || return 1
}

rollback() {
  echo "!!! 发布异常，开始自动回滚至上一版本 !!!" >&2
  if [ -n "${PREVIOUS_TARGET}" ] && [ -d "${PREVIOUS_TARGET}" ]; then
    ln -sfn "${PREVIOUS_TARGET}" "${CURRENT_LINK}"
    chown -h root:pulseim "${CURRENT_LINK}"
    if restart_stack; then
      echo "✓ 已完成自动回滚至: ${PREVIOUS_TARGET}" >&2
    else
      echo "✗ 自动回滚后健康检查仍失败，请立即人工排查（若涉及新 Flyway 迁移请检查兼容配置）！" >&2
    fi
  else
    echo "无历史版本可回滚，请人工排查 journalctl -u im-server -n 100" >&2
  fi
}

echo "==> 切换软链接 ${CURRENT_LINK} -> ${RELEASE_DIR}"
chown -R root:pulseim "${RELEASE_DIR}"
chmod 750 "${RELEASE_DIR}"
chmod 640 "${RELEASE_DIR}"/*.jar 2>/dev/null || true
ln -sfn "${RELEASE_DIR}" "${CURRENT_LINK}"
chown -h root:pulseim "${CURRENT_LINK}"

if ! restart_stack; then
  rollback
  exit 1
fi

echo "==> 清理旧版本目录（保留最近 ${KEEP_RELEASES} 个版本且绝不删除当前运行版本）"
ACTIVE_TARGET="$(readlink -f "${CURRENT_LINK}")"
COUNT=0
while IFS= read -r dir; do
  [ -z "${dir}" ] && continue
  COUNT=$((COUNT + 1))
  if [ "${COUNT}" -gt "${KEEP_RELEASES}" ] && [ "${dir}" != "${ACTIVE_TARGET}" ]; then
    rm -rf -- "${dir}"
  fi
done < <(find "${APP_ROOT}/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)

echo "✓ PulseIM ${VERSION} 发布成功！"
