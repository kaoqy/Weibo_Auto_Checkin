#!/usr/bin/env bash
# install.sh 离线测试：mock curl/docker，验证版本 tag 解析与 compose 同步。
# 用法（需 root，脚本本身要求）：bash tests/test_install_sh.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0; FAIL=0
assert_contains() { # file_or_text needle desc
  if grep -qF -- "$2" <<<"$1" 2>/dev/null || grep -qF -- "$2" "$1" 2>/dev/null; then
    PASS=$((PASS+1)); echo "ok - $3"
  else
    FAIL=$((FAIL+1)); echo "FAIL - $3 (missing: $2)"
  fi
}
assert_not_contains() {
  if grep -qF -- "$2" <<<"$1" 2>/dev/null; then
    FAIL=$((FAIL+1)); echo "FAIL - $3 (unexpected: $2)"
  else
    PASS=$((PASS+1)); echo "ok - $3"
  fi
}

setup_case() {
  CASE_DIR="$(mktemp -d)"
  cp "$ROOT/install.sh" "$CASE_DIR/install.sh"
  mkdir -p "$CASE_DIR/bin"
  cat > "$CASE_DIR/bin/curl" <<'MOCK'
#!/usr/bin/env bash
url="${@: -1}"
case "$url" in
  *api.github.com*)
    [ "${MOCK_GITHUB:-ok}" = ok ] || exit 22
    echo '{"tag_name": "v9.9.9"}' ;;
  *hub.docker.com*)
    [ "${MOCK_HUB:-ok}" = ok ] || exit 22
    echo '{"results":[{"name":"latest"},{"name":"v1.4.0"},{"name":"v1.4.1"},{"name":"v1.3.9"}]}' ;;
  *api/health*)
    echo "{\"version\":\"${MOCK_HEALTH_VER:-9.9.9}\"}" ;;
  *) exit 22 ;;
esac
MOCK
  cat > "$CASE_DIR/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "docker $*" >> "$MOCK_LOG"
exit 0
MOCK
  chmod +x "$CASE_DIR/bin/curl" "$CASE_DIR/bin/docker"
  # 预置旧 compose：旧 image + 用户自定义行（端口/环境变量须保留）
  cat > "$CASE_DIR/compose.prod.yml" <<'YAML'
name: weibo-checkin
services:
  weibo-checkin:
    image: kaoqy666/weibo-checkin:latest
    container_name: weibo-checkin
    ports:
      - "18080:8000"
    environment:
      - TZ=Asia/Shanghai
      - CUSTOM_FLAG=keepme
YAML
  export MOCK_LOG="$CASE_DIR/docker.log"; : > "$MOCK_LOG"
}
run_update() { # extra env assignments as args
  OUT="$(cd "$CASE_DIR" && env PATH="$CASE_DIR/bin:$PATH" WCM_SKIP_MIRROR=1 "$@" \
    bash install.sh update 2>&1)"
}

# 1) 默认：解析 GitHub 最新 Release tag 并固定镜像，compose 同步且保留其他行
setup_case; MOCK_HEALTH_VER=9.9.9 run_update env
assert_contains "$(cat "$MOCK_LOG")" "docker pull kaoqy666/weibo-checkin:v9.9.9" "默认拉取固定 tag"
assert_contains "$(cat "$CASE_DIR/compose.prod.yml")" "image: kaoqy666/weibo-checkin:v9.9.9" "compose image 同步"
assert_contains "$(cat "$CASE_DIR/compose.prod.yml")" '"18080:8000"' "compose 自定义端口保留"
assert_contains "$(cat "$CASE_DIR/compose.prod.yml")" "CUSTOM_FLAG=keepme" "compose 自定义环境保留"
assert_contains "$OUT" "更新完成！当前版本: v9.9.9" "版本一致报成功"

# 2) WCM_IMAGE 显式设置：完全尊重，不解析
setup_case; MOCK_HEALTH_VER=1.2.3 run_update env WCM_IMAGE=example.com/custom:v1.2.3
assert_contains "$(cat "$MOCK_LOG")" "docker pull example.com/custom:v1.2.3" "WCM_IMAGE 被尊重"
assert_contains "$(cat "$CASE_DIR/compose.prod.yml")" "image: example.com/custom:v1.2.3" "compose 同步为指定镜像"

# 3) GitHub API 失败：回退 Docker Hub tags，取最高 vX.Y.Z
setup_case; MOCK_GITHUB=fail MOCK_HEALTH_VER=1.4.1 run_update env
assert_contains "$(cat "$MOCK_LOG")" "docker pull kaoqy666/weibo-checkin:v1.4.1" "回退 Docker Hub 最高版本"

# 4) 两个 API 都失败：回退 latest 并警告
setup_case; MOCK_GITHUB=fail MOCK_HUB=fail MOCK_HEALTH_VER=1.4.0 run_update env
assert_contains "$(cat "$MOCK_LOG")" "docker pull kaoqy666/weibo-checkin:latest" "双失败回退 latest"
assert_contains "$OUT" "回退拉取 latest" "双失败明确警告"

# 5) 更新后版本与目标不一致：警告 + 手动命令，不假报成功
setup_case; MOCK_HEALTH_VER=1.4.0 run_update env
assert_contains "$OUT" "与目标 v9.9.9 不一致" "版本不一致警告"
assert_contains "$OUT" "WCM_IMAGE=kaoqy666/weibo-checkin:v9.9.9 bash install.sh update" "给出手动命令"
assert_not_contains "$OUT" "更新完成" "不假报成功"

echo "---- $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
