#!/usr/bin/env bash
# New devices waiting for approval, end to end: netui's firewall script on a
# VLAN-filtering bridge in the official OpenWrt rootfs image, probed between
# network namespaces (test/approval/run.sh).
#
#   scripts/test-approval.sh [image]
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
# Pinned like scripts/test-plugins.sh.
IMAGE=${1:-'openwrt/rootfs:x86-64-25.12.6@sha256:14401c04218c2e0da0448f099710ada2460636a92395f353351cc616cf3f67af'}
docker run --rm --privileged -v "$REPO:/src:ro" "$IMAGE" sh /src/test/approval/run.sh
